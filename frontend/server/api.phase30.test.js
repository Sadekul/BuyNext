// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'
import { requestLanguage } from './i18n'
import { serviceMiddleware } from '../vite.config.js'

// Phase 30 (docs/backend/PHASE30_CONTRACT.md, builder B): R62 (the sign-up password goes with the code),
// R36 (a broken language cookie and a throwing handler), R38 (signing out with an expired access token).
const SITE = 'https://shop.example'

/** Fakes the Laravel API: `routes` maps "METHOD /path" to { status, body } or a function of the call count. */
function fakeLaravel(routes) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const { pathname } = new URL(url)
    calls.push({ path: pathname, init })
    const key = `${init.method ?? 'GET'} ${pathname}`
    const seen = calls.filter((call) => `${call.init.method ?? 'GET'} ${call.path}` === key).length
    let route = routes[key] ?? { status: 404, body: { message: 'Not found' } }
    if (typeof route === 'function') route = route(seen)
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}
const call = (path, { method = 'POST', body, cookie } = {}) =>
  handleApiRequest(
    new Request(`${SITE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', ...(cookie && { Cookie: cookie }) },
      body: body && JSON.stringify(body),
    }),
  )
const sent = (entry) => JSON.parse(entry.init.body)

beforeEach(() => {
  vi.stubEnv('VITE_ACCOUNTS_BACKEND', 'laravel')
  vi.stubEnv('VITE_API_PROVIDER', 'laravel')
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('R62: the sign-up password goes with the code', () => {
  const TOKENS = { access_token: '1|A', refresh_token: '2|R' }
  const CUSTOMER = { id: 5, first_name: 'N', last_name: 'R', email: 'n@example.com', email_verified: true }

  it('passes the password on to the API and never logs it', async () => {
    const calls = fakeLaravel({ 'POST /api/v1/auth/verify-email': { body: { data: { customer: CUSTOMER, tokens: TOKENS } } } })
    const logged = []
    for (const level of ['log', 'info', 'warn', 'error']) vi.spyOn(console, level).mockImplementation((...args) => logged.push(args.join(' ')))
    const response = await call('/api/auth/verify-email', { body: { email: 'n@example.com', code: '123456', password: 'Secret123!' } })
    expect(response.status).toBe(200)
    expect(sent(calls[0])).toMatchObject({ email: 'n@example.com', code: '123456', password: 'Secret123!' })
    expect(logged.join(' ')).not.toContain('Secret123!')
    expect(await response.text()).not.toContain('Secret123!')
  })

  it('sends no password key when the page had none', async () => {
    const calls = fakeLaravel({ 'POST /api/v1/auth/verify-email': { body: { data: { customer: CUSTOMER, tokens: TOKENS } } } })
    await call('/api/auth/verify-email', { body: { email: 'n@example.com', code: '123456' } })
    expect(sent(calls[0]).password).toBeUndefined()
  })

  it('passes a 422 on the password field to the page', async () => {
    fakeLaravel({ 'POST /api/v1/auth/verify-email': { status: 422, body: { message: 'x', errors: { password: ['Enter the password you chose when signing up.'] } } } })
    const response = await call('/api/auth/verify-email', { body: { email: 'n@example.com', code: '123456' } })
    expect(response.status).toBe(422)
    expect((await response.json()).errors.password).toEqual(['Enter the password you chose when signing up.'])
  })
})

describe('R36: a broken buynest_lang cookie', () => {
  it('requestLanguage returns null for an undecodable value instead of throwing', () => {
    expect(requestLanguage(new Request(SITE, { headers: { cookie: 'buynest_lang=%' } }))).toBeNull()
    expect(requestLanguage(new Request(SITE, { headers: { cookie: 'buynest_lang=bn' } }))).toBe('bn')
  })

  it('a shop request with the broken cookie gets a normal answer in the default language', async () => {
    const calls = fakeLaravel({ 'POST /api/v1/auth/login': { status: 422, body: { message: 'Bad', errors: {} } } })
    const response = await call('/api/auth/login', { body: { email: 'a@b.co', password: 'x' }, cookie: 'buynest_lang=%' })
    expect(response.status).toBe(422)
    expect(calls[0].init.headers['Accept-Language']).toBeUndefined()
  })

  it('the dev/preview middleware answers a JSON 500 when the handler throws, and the next request works', async () => {
    let first = true
    const middleware = serviceMiddleware(async () => {
      if (first) {
        first = false
        throw new Error('boom')
      }
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const run = async () => {
      const res = { statusCode: 0, headers: {}, setHeader(name, value) { this.headers[name] = value }, end(data) { this.body = String(data ?? '') } }
      const req = Object.assign((async function* () {})(), { method: 'GET', url: '/x', headers: { host: 'localhost' }, socket: {} })
      await middleware(req, res)
      return res
    }
    const failed = await run()
    expect(failed.statusCode).toBe(500)
    expect(JSON.parse(failed.body).message).toBeTruthy()
    expect(failed.headers['content-type']).toMatch(/json/)
    const next = await run()
    expect(next.statusCode).toBe(200)
  })
})

describe('R38: signing out with an expired access token', () => {
  const NEW_TOKENS = { access_token: '9|NEW', refresh_token: '8|NEWR' }
  const cleared = (response) => response.headers.getSetCookie().every((cookie) => cookie.includes('Max-Age=0'))

  for (const [name, path, apiPrefix, service, cookie] of [
    ['customer', '/api/auth/logout', '/api/v1', 'customer', 'buynest_at=1|OLD; buynest_rt=2|REFRESH'],
    ['admin', '/api/admin/auth/logout', '/api/admin/v1', 'admin', 'buynest_admin_at=1|OLD; buynest_admin_rt=2|REFRESH'],
  ]) {
    it(`${name}: a 401 on logout renews once and logs out with the new access token`, async () => {
      const calls = fakeLaravel({
        [`POST ${apiPrefix}/auth/logout`]: (seen) => (seen === 1 ? { status: 401, body: { message: 'Unauthenticated.' } } : { body: { message: 'Signed out.' } }),
        [`POST ${apiPrefix}/auth/refresh`]: { body: { data: { tokens: NEW_TOKENS } } },
      })
      const response = await call(path, { cookie })
      expect(response.status).toBe(200)
      expect(calls.map((entry) => entry.path)).toEqual([`${apiPrefix}/auth/logout`, `${apiPrefix}/auth/refresh`, `${apiPrefix}/auth/logout`])
      expect(sent(calls[1])).toEqual({ refresh_token: '2|REFRESH' })
      expect(calls[2].init.headers.Authorization).toBe('Bearer 9|NEW')
      expect(cleared(response)).toBe(true)
      expect(service).toBeTruthy()
    })

    it(`${name}: a 401 without a refresh cookie only clears the cookies; a failed renewal still clears them`, async () => {
      const noRefresh = fakeLaravel({ [`POST ${apiPrefix}/auth/logout`]: { status: 401, body: {} } })
      const first = await call(path, { cookie: cookie.split(';')[0] })
      expect(noRefresh).toHaveLength(1)
      expect(cleared(first)).toBe(true)

      const calls = fakeLaravel({
        [`POST ${apiPrefix}/auth/logout`]: { status: 401, body: {} },
        [`POST ${apiPrefix}/auth/refresh`]: { status: 401, body: {} },
      })
      const second = await call(path, { cookie })
      expect(calls).toHaveLength(2) // renews once, no second logout
      expect(cleared(second)).toBe(true)
    })

    it(`${name}: a normal logout does not renew`, async () => {
      const calls = fakeLaravel({ [`POST ${apiPrefix}/auth/logout`]: { body: {} } })
      await call(path, { cookie })
      expect(calls).toHaveLength(1)
    })
  }
})
