/*
 * Shared helpers for BuyNest's browser checks.
 * They drive the system Chrome through playwright-core (no browser download).
 *   BASE_URL      the site to test (default: the dev server, http://localhost:5173)
 *   CHROME_PATH   the Chrome/Chromium binary (default: /usr/bin/google-chrome)
 *   E2E_ACCOUNTS  laravel (default: BuyNest's API, seeded with `php artisan db:seed`)
 *                 or dummyjson (DummyJSON's demo users), matching VITE_ACCOUNTS_BACKEND
 *   LARAVEL_URL   the Laravel API, for its local test inbox (default http://127.0.0.1:8000)
 */
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'

const require = createRequire(import.meta.url)
const AXE_PATH = require.resolve('axe-core/axe.min.js')

export const BASE = (process.env.BASE_URL ?? 'http://localhost:5173').replace(/\/$/, '')
export const isProductionBuild = new URL(BASE).port === '4173'

export const LARAVEL = (process.env.E2E_ACCOUNTS ?? 'laravel') === 'laravel'
/*
 * Phase 30 (R56): the one list of outside-service settings. A browser suite that starts its own API
 * (payments, extras, taka, delivery, courier, reports) builds that API's environment with apiEnv(): every
 * key and address below is blanked first (an empty value given at start wins over backend/.env, the same
 * trick as ./dev.sh's HIDE_PROVIDER_KEYS, which holds the Bangladesh part of this list), and then the
 * suite's own local stand-in values go on top. So a key in backend/.env can never reach a real provider.
 */
export const PROVIDER_ENV_NAMES = [
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_API_URL',
  'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_WEBHOOK_ID', 'PAYPAL_API_URL',
  'SSLCOMMERZ_STORE_ID', 'SSLCOMMERZ_STORE_PASSWORD', 'SSLCOMMERZ_API_URL',
  'STEADFAST_API_KEY', 'STEADFAST_SECRET_KEY', 'STEADFAST_WEBHOOK_TOKEN', 'STEADFAST_API_URL',
  'PATHAO_CLIENT_ID', 'PATHAO_CLIENT_SECRET', 'PATHAO_USERNAME', 'PATHAO_PASSWORD', 'PATHAO_STORE_ID', 'PATHAO_WEBHOOK_SECRET', 'PATHAO_API_URL',
  'SMS_SSL_WIRELESS_API_TOKEN', 'SMS_SSL_WIRELESS_SID', 'SMS_SSL_WIRELESS_API_URL',
  'SMS_BULKSMSBD_API_KEY', 'SMS_BULKSMSBD_SENDER_ID', 'SMS_BULKSMSBD_API_URL',
]
export function apiEnv(extra = {}) {
  const env = { ...process.env }
  for (const name of PROVIDER_ENV_NAMES) env[name] = ''
  return { ...env, ...extra }
}

export const LARAVEL_URL = (process.env.LARAVEL_URL ?? 'http://127.0.0.1:8000').replace(/\/$/, '')

/*
 * Accounts. `firstName` is what the storefront greets ("Hi, Ava"), `name` what the admin shows.
 * BuyNest accounts: created by `php artisan db:seed` in backend/ (local development only).
 * DummyJSON: public demo users; emilys and michaelw have the role "admin".
 */
export const SHOPPER = LARAVEL
  ? { email: 'customer@buynest.test', password: 'CustomerPass2026', firstName: 'Ava' }
  : { username: 'emilys', password: 'emilyspass', firstName: 'Emily' }
export const SHOPPER_2 = LARAVEL
  ? { email: 'shopper2@buynest.test', password: 'ShopperPass2026', firstName: 'Ben' }
  : { username: 'michaelw', password: 'michaelwpass', firstName: 'Michael' }
export const ADMIN_USER = LARAVEL
  ? { email: 'admin@buynest.test', password: 'AdminPass2026', name: 'Store Admin' }
  : { username: 'emilys', password: 'emilyspass', name: 'Emily Johnson' }
/** A storefront customer, who must never get into the admin. */
export const NOT_ADMIN = LARAVEL ? SHOPPER : { username: 'averyp', password: 'averyppass', firstName: 'Avery' }
/** The sign-in field: BuyNest accounts use an email, DummyJSON a username. */
export const ID_LABEL = LARAVEL ? 'Email' : 'Username'
const idOf = (account) => account.email ?? account.username

export async function launch() {
  if (LARAVEL) await Promise.all([SHOPPER, SHOPPER_2].map(clearSavedCart))
  return chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
}

/**
 * Empties an account's cart saved on the server (phase 7 restores it at sign-in on any device)
 * and, since phase 11, its wishlist saved on the server (also restored on any device), with
 * sharing off, and since phase 13 its language (back to the store default), so each suite starts
 * from a known cart, wishlist and language however the previous run (or a person) left them.
 */
export async function clearSavedCart(account) {
  const call = async (path, init = {}) => {
    const response = await fetch(`${LARAVEL_URL}${path}`, {
      ...init,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
    })
    // Sign-in limit for this email reached (see storefrontSignIn): wait as long as the API asks, once.
    if (response.status === 429 && !init.retried) {
      const seconds = Number(response.headers.get('retry-after')) || 60
      console.log(`(sign-in limit for ${account.email} reached: waiting ${seconds} s, as the API asks)`)
      await new Promise((resolve) => setTimeout(resolve, (seconds + 1) * 1000))
      return call(path, { ...init, retried: true })
    }
    if (!response.ok) throw new Error(`clearSavedCart: ${path} answered ${response.status}`)
    return response.status === 204 ? null : response.json()
  }
  const login = await call('/api/v1/auth/login', { method: 'POST', body: JSON.stringify({ email: account.email, password: account.password }) })
  const auth = { Authorization: `Bearer ${login.data.tokens.access_token}` }
  await call('/api/v1/cart/validate', { method: 'POST', headers: auth, body: JSON.stringify({ items: [] }) })
  // Phase 11: the wishlist lives on the server too. (Older API without the route: nothing to clear.)
  const listed = await fetch(`${LARAVEL_URL}/api/v1/me/wishlist`, { headers: { Accept: 'application/json', ...auth } })
  if (listed.status === 404) return
  if (!listed.ok) throw new Error(`clearSavedCart: /api/v1/me/wishlist answered ${listed.status}`)
  const { data = [], meta = {} } = await listed.json()
  for (const item of data) await call(`/api/v1/me/wishlist/${item.id}`, { method: 'DELETE', headers: auth })
  if (meta.shared) await call('/api/v1/me/wishlist/share', { method: 'DELETE', headers: auth })
  // Phase 13: the account's language follows it to every browser, so someone browsing in Bangla
  // with a demo account would switch every suite's English pages to Bangla. Back to the default.
  await call('/api/v1/me', { method: 'PATCH', headers: auth, body: JSON.stringify({ locale: null }) })
}

/** PASS/FAIL lines, printed at the end; any FAIL makes the process exit with 1. */
export function reporter(name) {
  const lines = []
  return {
    log(ok, message) {
      lines.push(`${ok ? 'PASS' : 'FAIL'}  ${message}`)
    },
    done() {
      const failed = lines.filter((line) => line.startsWith('FAIL')).length
      console.log(`\n# ${name}\n${lines.join('\n')}\n${lines.length - failed} passed, ${failed} failed`)
      if (failed > 0) process.exitCode = 1
    },
  }
}

/** Collects uncaught errors and console errors (expected HTTP failures excluded). */
export function watchErrors(page, errors) {
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource|status of 40[0-9]/.test(message.text())) {
      errors.push(message.text().slice(0, 200))
    }
  })
  return page
}

/** Resolves true when the locator becomes visible in time, false otherwise (never throws). */
export const visible = (locator, timeout = 15000) => locator.first().waitFor({ timeout }).then(() => true, () => false)

/** axe-core accessibility audit; returns violation summaries like "color-contrast(4)". Needs bypassCSP. */
export async function axeViolations(page) {
  await page.addScriptTag({ path: AXE_PATH })
  return page.evaluate(async () => {
    // Let running fades and slides finish first (up to 2 s; endless ones such as spinners are skipped): mid-fade
    // text is half transparent, so axe reported low contrast on the language buttons right after a click (sms suite).
    const finite = document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
    await Promise.race([Promise.all(finite.map((animation) => animation.finished.catch(() => {}))), new Promise((resolve) => setTimeout(resolve, 2000))])
    const result = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] })
    return result.violations.map((violation) => `${violation.id}(${violation.nodes.length})`)
  })
}

/** Signs in on the storefront's /login page; `remember` sets "Keep me signed in". */
export async function storefrontSignIn(page, account, { remember = true } = {}) {
  // The API allows 10 sign-ins per email address a minute (BUYNEST_AUTH_PER_EMAIL_PER_MINUTE). Suites that sign the
  // same demo account in many times (sessions) wait out that minute when told "too many" (429), then try again.
  for (let attempt = 1; ; attempt++) {
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' })
    await page.getByLabel(ID_LABEL).fill(idOf(account))
    await page.getByLabel('Password', { exact: true }).fill(account.password)
    const box = page.getByLabel('Keep me signed in')
    if ((await box.isChecked()) !== remember) await box.click()
    const answer = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST', { timeout: 15000 }).catch(() => null)
    await page.getByRole('button', { name: /^sign in$/i }).click()
    if ((await answer)?.status() !== 429 || attempt === 3) break
    console.log('(sign-in limit for this email reached: waiting a minute, as the API asks)')
    await page.waitForTimeout(61_000)
  }
  // Usually /account, or the page the shopper was sent to sign in from (e.g. /checkout).
  await page.waitForURL((url) => url.pathname !== '/login', { timeout: 15000 })
}

/** Signs in on the admin's own sign-in page (/admin/login). */
export async function adminSignIn(page, account, { remember = false } = {}) {
  if (!new URL(page.url()).pathname.startsWith('/admin/login')) await page.goto(`${BASE}/admin/login`, { waitUntil: 'networkidle' })
  await page.getByLabel(ID_LABEL).fill(idOf(account))
  await page.getByLabel('Password').fill(account.password)
  if (remember) await page.getByLabel(/Keep me signed in/).check()
  await page.getByRole('button', { name: 'Sign in' }).click()
}

/** The 6-digit code in the newest email to `email`, from the Laravel test inbox (local development only). */
export async function latestCode(email, { after = 0 } = {}) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(`${LARAVEL_URL}/dev/mailbox/latest?to=${encodeURIComponent(email.toLowerCase())}`)
    if (response.ok) {
      const { data } = await response.json()
      const code = data.text.match(/Your code:\s*(\d{6})/)?.[1]
      if (code && data.id > after) return { code, id: data.id, subject: data.subject }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`No code emailed to ${email}`)
}

export async function storefrontSignOut(page) {
  await page.goto(`${BASE}/account`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL(`${BASE}/`)
}

/** Header counters: { wishlist, cart } (-1 when the badge isn't found). */
export const headerCounts = (page) =>
  page.evaluate(() => {
    const count = (label) =>
      Number(document.querySelector(`.site-header [aria-label^="${label},"]`)?.getAttribute('aria-label').match(/(\d+) items/)?.[1] ?? -1)
    return { wishlist: count('Wishlist'), cart: count('Cart') }
  })

/** Pixels the page scrolls sideways (0 = fits the viewport). */
export const sidewaysOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

/** The outermost elements that stick out past the right edge, e.g. "div.promo-bar (right 560px)", to explain an overflow. */
export const overflowCulprits = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
      .filter((element) => element.parentElement.getBoundingClientRect().right <= window.innerWidth + 1)
      .slice(0, 3)
      .map((element) => `${element.tagName.toLowerCase()}${element.className && typeof element.className === 'string' ? `.${element.className.trim().split(/\s+/).join('.')}` : ''} "${(element.textContent ?? '').trim().slice(0, 40)}" (right ${Math.round(element.getBoundingClientRect().right)}px)`)
      .join('; '),
  )

/**
 * Fills the checkout address fields that are still empty, like a shopper would.
 * DummyJSON demo users come with a saved address; a new BuyNest account has none yet.
 */
export async function fillEmptyAddress(page) {
  const address = { line1: '12 Market Street', city: 'Springfield', state: 'Oregon', postalCode: '29112' }
  for (const [field, value] of Object.entries(address)) {
    const input = page.locator(`[name="shipping.${field}"]`)
    if ((await input.count()) > 0 && !(await input.inputValue())) await input.fill(value)
  }
}

/** One admin API call with the shared retry for the per-minute limit (429). */
async function adminCall(path, { method = 'GET', token, body } = {}) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${LARAVEL_URL}${path}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    })
    // Busy test runs can hit the API's per-minute limit: wait as asked, then retry.
    if (response.status === 429 && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, (Number(response.headers.get('retry-after')) || 5) * 1000))
      continue
    }
    if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}`)
    return response.json()
  }
}

/**
 * Phase 30 (R56): a suite that places orders must never send a real text. Switches Settings → SMS to the
 * "test mode (log only)" provider when another one is chosen, and returns the function that puts the chosen
 * provider back (call it at the end, like the stock restore). A run that is stopped halfway leaves test mode
 * chosen, which is the safe state; the next run simply starts from it. (A real provider can only be chosen
 * again while its keys are loaded: in the usual dev store they are hidden, so putting it back then is refused
 * and a line says so; choose it again in Settings → SMS from ./sandbox.sh.)
 */
export async function forceSmsTestMode() {
  if (!LARAVEL) return async () => {}
  const token = (await adminCall('/api/admin/v1/auth/login', { method: 'POST', body: { email: ADMIN_USER.email, password: ADMIN_USER.password } })).data.tokens.access_token
  const chosen = (await adminCall('/api/admin/v1/sms', { token })).data?.settings?.sms_provider
  if (!chosen || chosen === 'log') return async () => {}
  await adminCall('/api/admin/v1/sms/settings', { method: 'PUT', token, body: { sms_provider: 'log' } })
  return async () => {
    try {
      await adminCall('/api/admin/v1/sms/settings', { method: 'PUT', token, body: { sms_provider: chosen } })
    } catch (error) {
      console.log(`(SMS provider "${chosen}" could not be chosen again (${error.message}): it stays on test mode)`)
    }
  }
}

/**
 * Real-shop test runs place real orders, which use up stock (a product with a
 * minimum order of 48 loses 48 units per run). Records every product's stock
 * and returns a function that puts back whatever changed. BuyNest API only.
 */
export async function preserveStock() {
  if (!LARAVEL) return async () => 0
  // Phase 30 (R56): every suite that counts its test orders' stock also forces SMS to test mode (put back below).
  const restoreSms = await forceSmsTestMode()
  const call = adminCall
  const token = (await call('/api/admin/v1/auth/login', { method: 'POST', body: { email: ADMIN_USER.email, password: ADMIN_USER.password } })).data.tokens.access_token
  const stockLevels = async () => {
    const levels = new Map()
    for (let page = 1; ; page++) {
      const { data, meta } = await call(`/api/admin/v1/products?per_page=100&page=${page}`, { token })
      for (const product of data) levels.set(product.id, product.stock_quantity)
      if (page >= meta.last_page) return levels
    }
  }
  const before = await stockLevels()
  return async () => {
    await restoreSms()
    let restored = 0
    for (const [id, stock] of await stockLevels()) {
      if (before.has(id) && before.get(id) !== stock) {
        await call(`/api/admin/v1/products/${id}`, { method: 'PATCH', token, body: { stock_quantity: before.get(id) } })
        restored++
      }
    }
    return restored
  }
}

/**
 * Phase 28: watches the store's "Place order" request (POST /api/shop/orders) on a page, so a suite whose
 * order isn't placed can say why: no request sent, still waiting, or the answer (status and the start of
 * its body). Call before clicking Place order; `describe()` afterwards; `stop()` to remove the listeners.
 */
export function watchPlaceOrder(page) {
  const seen = []
  const isPlaceOrder = (request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/shop/orders'
  const onRequest = (request) => {
    if (isPlaceOrder(request)) seen.push({ request, sentAt: Date.now(), answer: null })
  }
  const onResponse = async (response) => {
    const entry = seen.find((item) => item.request === response.request())
    if (!entry) return
    const body = await response.text().catch(() => '')
    entry.answer = `${response.status()} after ${((Date.now() - entry.sentAt) / 1000).toFixed(1)} s: ${body.slice(0, 200)}`
  }
  const onFailed = (request) => {
    const entry = seen.find((item) => item.request === request)
    if (entry) entry.answer = `failed after ${((Date.now() - entry.sentAt) / 1000).toFixed(1)} s: ${request.failure()?.errorText ?? 'unknown'}`
  }
  page.on('request', onRequest)
  page.on('response', onResponse)
  page.on('requestfailed', onFailed)
  return {
    count: () => seen.length,
    describe: () =>
      seen.length === 0
        ? 'no Place order request was sent'
        : seen.map((item, index) => `request ${index + 1}: ${item.answer ?? `no answer yet after ${((Date.now() - item.sentAt) / 1000).toFixed(1)} s`}`).join('; '),
    stop: () => {
      page.off('request', onRequest)
      page.off('response', onResponse)
      page.off('requestfailed', onFailed)
    },
  }
}

/**
 * Phase 29: clicks Place order (`button`, watched by `watch` from watchPlaceOrder). Twice in full runs (phase 28, phase 29)
 * the click sent nothing and showed nothing: the order summary grows as the checkout re-prices after "Cash on delivery"
 * is chosen, so the button can move under the pointer. A shopper would click again; so does this, once, and only when no
 * Place order request was sent in 5 s (so it can never place two orders). It prints a NOTE with the button and the
 * fields marked invalid, so a repeat shows whether it really was a lost click.
 */
export async function clickPlaceOrder(page, button, watch) {
  await button.click()
  for (let waited = 0; waited < 5000 && watch.count() === 0; waited += 250) await page.waitForTimeout(250)
  if (watch.count() > 0 || !/\/checkout/.test(page.url())) return false
  const state = await page
    .evaluate(() => {
      const place = [...document.querySelectorAll('button')].find((b) => /Place order|Checking prices/.test(b.textContent))
      const invalid = [...document.querySelectorAll('[aria-invalid="true"]')].map((element) => element.name || element.id)
      return `button "${place?.textContent.trim() ?? 'none'}"${place?.disabled ? ' (disabled)' : ''}; invalid fields: ${JSON.stringify(invalid)}`
    })
    .catch(() => 'unknown')
  console.log(`NOTE  Place order sent nothing in 5 s (${state}): clicking once more`)
  if (watch.count() === 0) await button.click({ timeout: 20000 }).catch(() => {})
  return true
}
