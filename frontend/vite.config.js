import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { handleApiRequest } from './server/api.js'
import { behindTunnel, isIp } from './server/http.js'
import { handleMediaRequest } from './server/mediaApi.js'
import { handleSeoRequest } from './server/seoApi.js'
import { DEMO_HOSTS, demoGateMiddleware } from './server/demoGate.js'

/*
 * The shop owner's dashboard (../admin, a separate React app) at /admin/:
 * - `npm run dev` also starts the admin dev server (port 5175) and forwards
 *   /admin/ to it, so http://localhost:5173/admin/ works with one command.
 * - `npm run build` builds it into dist/admin; `npm run preview` serves it.
 */
const ADMIN_DIR = fileURLToPath(new URL('../admin/', import.meta.url))
const ADMIN_PORT = 5175

const isPortInUse = (port) =>
  new Promise((resolve) => {
    const socket = connect(port, 'localhost')
    socket.once('connect', () => {
      socket.end()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

// "/admin" → "/admin/" (the app's base path).
function redirectAdminRoot(req, res, next) {
  if (req.url !== '/admin') return next()
  res.statusCode = 302
  res.setHeader('Location', '/admin/')
  res.end()
}

function adminApp() {
  return {
    name: 'buynest-admin-app',
    async configureServer(server) {
      server.middlewares.use(redirectAdminRoot)
      const viteBin = `${ADMIN_DIR}node_modules/vite/bin/vite.js`
      if (process.env.VITEST || !existsSync(viteBin)) return // tests, or admin deps not installed
      // Already running (e.g. this dev server restarted after a config change): reuse it.
      if (await isPortInUse(ADMIN_PORT)) return
      const child = spawn(process.execPath, [viteBin], { cwd: ADMIN_DIR, stdio: ['ignore', 'inherit', 'inherit'] })
      process.once('exit', () => child.kill())
    },
    configurePreviewServer(server) {
      server.middlewares.use(redirectAdminRoot)
      // Admin pages are client-side routes: serve the admin app's index.html for them.
      server.middlewares.use((req, res, next) => {
        const path = req.url.split('?')[0]
        if (path.startsWith('/admin/') && !path.slice(path.lastIndexOf('/')).includes('.')) req.url = '/admin/index.html'
        next()
      })
    },
  }
}

const CLIENT_IP_HEADERS = ['x-real-ip', 'x-forwarded-for', 'x-nf-client-connection-ip']

/*
 * Settings the server-side services read from process.env (never sent to the
 * browser, except the two VITE_ names, which only name the data sources):
 *   VITE_ACCOUNTS_BACKEND  laravel | dummyjson (default)
 *   VITE_API_PROVIDER      laravel | dummyjson (default): with both on laravel,
 *                          the admin's products and orders are real too
 *   BUYNEST_LARAVEL_URL    the Laravel API, default http://127.0.0.1:8000
 *   BUYNEST_BFF_KEY        = the backend's BFF_SHARED_KEY (passes on visitor IPs)
 * Values already in the environment win over .env files.
 */
function loadServerEnv(mode) {
  const env = loadEnv(mode, import.meta.dirname, ['VITE_ACCOUNTS_BACKEND', 'VITE_API_PROVIDER', 'BUYNEST_'])
  for (const [name, value] of Object.entries(env)) process.env[name] ??= value
}

/*
 * Serves BuyNest's server-side services (server/api.js: sign-in at
 * /api/auth/*, admin at /api/admin/*; server/mediaApi.js: uploaded product
 * photos at /media/*; server/seoApi.js: /sitemap.xml and /robots.txt) in `npm run dev` and `npm run preview`,
 * the way the Vercel/Netlify functions do in production. Converts Node's request/response to the Web standard
 * Request/Response the service is written against.
 */
const MAX_DEV_BODY_BYTES = 61 * 1024 * 1024

export const serviceMiddleware = (handler) => async (req, res) => {
  // Phase 30 (R36): one bad request must not stop the server: any error becomes a JSON 500.
  try {
    await serveRequest(handler, req, res)
  } catch (error) {
    // The visitor gets a plain message; the details go to this server's own console only.
    console.error(`[store server] ${req.method} ${req.url?.split('?')[0]} failed:`, error)
    if (!res.headersSent) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json')
    }
    res.end(JSON.stringify({ message: 'The server hit a problem. Please try again.' }))
  }
}

async function serveRequest(handler, req, res) {
  // Same cap as the largest production route (product photo uploads, 60 MB),
  // so a huge request can't fill the dev server's memory.
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_DEV_BODY_BYTES) {
      res.statusCode = 413
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ message: 'That upload is too large.' }))
      req.destroy()
      return
    }
    chunks.push(chunk)
  }
  const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
  // The visitor's address comes from the connection, never from headers the
  // browser sent (they could fake it to dodge the API's rate limits).
  const headers = Object.entries(req.headers)
    .filter(([name]) => !CLIENT_IP_HEADERS.includes(name))
    .flatMap(([name, value]) => (Array.isArray(value) ? value.map((item) => [name, item]) : [[name, value]]))
  // Phase 31 (R40): behind the demo tunnel (demo.sh sets BUYNEST_BEHIND_TUNNEL) the connection is always
  // cloudflared on this computer; Cloudflare puts the real visitor in cf-connecting-ip. Only then is it trusted.
  const visitor = behindTunnel() ? req.headers['cf-connecting-ip']?.split(',')[0].trim() : undefined
  const address = visitor && isIp(visitor) ? visitor : req.socket.remoteAddress?.replace(/^::ffff:/, '')
  if (address) headers.push(['x-real-ip', address])
  const request = new Request(`http://${req.headers.host}${req.originalUrl ?? req.url}`, {
    method: req.method,
    headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
  })
  const response = await handler(request)
  res.statusCode = response.status
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') res.setHeader(name, value)
  })
  const cookies = response.headers.getSetCookie()
  if (cookies.length > 0) res.setHeader('Set-Cookie', cookies)
  res.end(Buffer.from(await response.arrayBuffer()))
}

function apiServices() {
  const middleware = serviceMiddleware
  // No return value: Vite would call a returned function as a post-middleware hook.
  const mount = (server) => {
    server.middlewares.use('/api', middleware(handleApiRequest))
    server.middlewares.use('/media', middleware(handleMediaRequest))
    // Files for search engines (server/seoApi.js), like the Vercel/Netlify functions.
    server.middlewares.use('/sitemap.xml', middleware(handleSeoRequest))
    server.middlewares.use('/robots.txt', middleware(handleSeoRequest))
  }
  return { name: 'buynest-api-services', configureServer: mount, configurePreviewServer: mount }
}

/*
 * Content-Security-Policy for production builds, added to index.html as a
 * <meta> tag. It tells the browser which origins may serve scripts, styles,
 * images, fonts, and API responses, so injected markup can't load or run
 * anything else. The API origin comes from VITE_API_BASE_URL, so switching to
 * Laravel needs no change here. Build-only: the dev server relies on inline
 * scripts and a WebSocket for hot reload.
 * (frame-ancestors can't be set in a <meta> tag; X-Frame-Options in
 * vercel.json / public/_headers blocks framing instead.)
 *
 * Phase 10: VITE_ANALYTICS=ga4 builds a store that MAY load Google Analytics
 * 4 (only after the visitor accepts the cookie banner, and only when the
 * admin set a measurement id): the policy then also allows Google's tag
 * script and the endpoints it sends to. Without it the policy is unchanged,
 * and the store never shows the banner (src/utils/analytics.js).
 * PayPal needs nothing here: the shopper is sent to PayPal's site (a redirect),
 * no PayPal script runs on this page.
 */
export const GA4_CSP = {
  script: ['https://www.googletagmanager.com'],
  connect: ['https://*.google-analytics.com', 'https://*.analytics.google.com', 'https://www.googletagmanager.com'],
  img: ['https://*.google-analytics.com', 'https://www.googletagmanager.com'],
}

export function buildContentSecurityPolicy({ apiOrigin = '', analytics = '' } = {}) {
  const ga4 = analytics === 'ga4'
  const extra = (list) => (ga4 ? list.join(' ') : '')
  return [
    "default-src 'self'",
    `script-src 'self' ${extra(GA4_CSP.script)}`,
    "style-src 'self'",
    "font-src 'self'",
    // Product photos: the catalog imported into Laravel keeps DummyJSON's CDN addresses;
    // photos uploaded in the admin come from this site's own /media/* (server/mediaApi.js), covered by 'self'.
    `img-src 'self' data: https://cdn.dummyjson.com ${apiOrigin} ${extra(GA4_CSP.img)}`,
    `connect-src 'self' ${apiOrigin} ${extra(GA4_CSP.connect)}`, // 'self' covers the services at /api (sign-in, catalog, shop)
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ]
    .map((directive) => directive.replace(/\s+/g, ' ').trim())
    .join('; ')
}

function contentSecurityPolicy(mode) {
  const env = loadEnv(mode, import.meta.dirname, 'VITE_')
  const policy = buildContentSecurityPolicy({
    apiOrigin: env.VITE_API_BASE_URL ? new URL(env.VITE_API_BASE_URL).origin : '',
    analytics: env.VITE_ANALYTICS,
  })

  return {
    name: 'buynest-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
    ],
  }
}

/*
 * Online demo (docs/DEMO.md): with BUYNEST_DEMO_PASSWORD set, `npm run preview` asks every visitor for
 * that password (server/demoGate.js) and accepts the Cloudflare quick tunnel's host names. Mounted first,
 * so the gate also covers the sign-in service, the admin and media. Never active in `npm run dev`.
 */
function demoGate() {
  return {
    name: 'buynest-demo-gate',
    configurePreviewServer(server) {
      server.middlewares.use(demoGateMiddleware(process.env.BUYNEST_DEMO_PASSWORD))
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  if (!process.env.VITEST) loadServerEnv(mode)
  return {
    plugins: [demoGate(), react(), apiServices(), adminApp(), contentSecurityPolicy(mode)],
    server: {
      // The admin dev server (see adminApp above); ws: hot reload for admin pages.
      proxy: { '/admin/': { target: `http://localhost:${ADMIN_PORT}`, ws: true } },
    },
    // Preview serves the built admin from dist/admin instead (not the dev proxy).
    preview: { proxy: {}, ...(process.env.BUYNEST_DEMO_PASSWORD && { allowedHosts: DEMO_HOSTS }) },
    // Vitest reuses this config, so tests compile JSX exactly like the app.
    test: {
      environment: 'jsdom', // a simulated browser DOM
      setupFiles: ['./src/test/setup.js'],
      // Many page tests type whole forms (checkout, addresses) key by key; with ~50 files running in
      // parallel that can pass the 5 s default on a busy machine, so they get 15 s.
      testTimeout: 15_000,
      css: false,
      // A fake API URL: no test can reach the real (changing) DummyJSON API.
      // Unit tests run against the DummyJSON demo accounts whatever .env.local says;
      // BuyNest-account screens are tested by mocking constants/accounts.js.
      env: { VITE_API_BASE_URL: 'https://api.test', VITE_API_PROVIDER: 'dummyjson', VITE_ACCOUNTS_BACKEND: 'dummyjson' },
      restoreMocks: true,
    },
  }
})
