// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'
import { clientIp } from './http.js'
import { forgetRenewals } from './session.js'
import { orderPhase20, smsMessage } from './shop/adminPhase20.js'
import { serviceMiddleware } from '../vite.config.js'

// Phase 31 (docs/backend/PHASE31_CONTRACT.md, builder B): R35, R37, R39, R28, R40 and the R47 pass-through.
const SITE = 'https://shop.example'
const ME = { id: 1, name: 'Store Admin', email: 'admin@buynest.test', role: { id: 1, name: 'Owner' }, permissions: ['orders.view'] }

/** Fakes the Laravel API: `routes` maps "METHOD /path" to { status, body, headers } or a function of (call, count). */
function fakeLaravel(routes) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const { pathname, search } = new URL(url)
    const entry = { method: init.method ?? 'GET', path: pathname, search, init, body: init.body }
    calls.push(entry)
    const key = `${entry.method} ${pathname}`
    const seen = calls.filter((item) => `${item.method} ${item.path}` === key).length
    let route = key === 'GET /api/admin/v1/me' ? { body: { data: ME } } : (routes[key] ?? { status: 404, body: { message: 'Not found' } })
    if (typeof route === 'function') route = route(entry, seen)
    if (route.raw) return route.raw
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json', ...route.headers } })
  })
  return calls
}
const call = (path, { method = 'POST', body, cookie, headers = {} } = {}) =>
  handleApiRequest(
    new Request(`${SITE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', ...(cookie && { Cookie: cookie }), ...headers },
      body: body && JSON.stringify(body),
    }),
  )
const admin = (action, options = {}) => call(`/api/admin/${action}`, { method: 'GET', cookie: 'buynest_admin_at=9|ADMIN', ...options })
const apiCalls = (calls) => calls.filter((entry) => entry.path !== '/api/admin/v1/me')

beforeEach(() => {
  forgetRenewals()
  vi.stubEnv('VITE_ACCOUNTS_BACKEND', 'laravel')
  vi.stubEnv('VITE_API_PROVIDER', 'laravel')
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('R35: the admin orders grid and export accept every status and payment filter', () => {
  const PAYMENTS = ['unpaid', 'review', 'paid', 'partially_refunded', 'refunded', 'partially_paid']
  const orders = { body: { data: [], meta: { total: 0 } } }
  const csv = () => ({ raw: new Response('x', { headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="orders.csv"' } }) })

  it.each(PAYMENTS)('grid: paymentStatus=%s reaches the API', async (value) => {
    const calls = fakeLaravel({ 'GET /api/admin/v1/orders': orders })
    await admin(`orders?paymentStatus=${value}`)
    expect(new URLSearchParams(apiCalls(calls)[0].search).get('payment_status')).toBe(value)
  })

  it('grid: status=closed reaches the API, an unknown payment status is dropped', async () => {
    const calls = fakeLaravel({ 'GET /api/admin/v1/orders': orders })
    await admin('orders?status=closed&paymentStatus=bogus')
    const params = new URLSearchParams(apiCalls(calls)[0].search)
    expect(params.get('status')).toBe('closed')
    expect(params.has('payment_status')).toBe(false)
  })

  it.each(PAYMENTS)('export: paymentStatus=%s reaches the API', async (value) => {
    const calls = fakeLaravel({ 'GET /api/admin/v1/orders/export.csv': csv })
    await admin(`orders/export.csv?paymentStatus=${value}`)
    expect(new URLSearchParams(apiCalls(calls)[0].search).get('payment_status')).toBe(value)
  })
})

describe('R37: two tabs renewing at once keep their cookies', () => {
  const TOKENS = { access_token: '3|NEW', refresh_token: '4|NEWR', remember: false }

  it.each([
    ['customer', '/api/auth/refresh', '/api/v1/auth/refresh', 'buynest_rt=2|OLD', 'buynest_at='],
    ['admin', '/api/admin/auth/refresh', '/api/admin/v1/auth/refresh', 'buynest_admin_rt=2|OLD', 'buynest_admin_at='],
  ])('%s: the same refresh token twice, both answers carry cookies and none clears them', async (_who, path, apiPath, cookie, prefix) => {
    fakeLaravel({ [`POST ${apiPath}`]: { body: { data: { tokens: TOKENS } } } })
    for (let tab = 0; tab < 2; tab++) {
      const response = await call(path, { cookie })
      expect(response.status).toBe(200)
      const cookies = response.headers.getSetCookie()
      expect(cookies).toContainEqual(expect.stringMatching(new RegExp(`^${prefix}3%7CNEW`)))
      // (the customer's copies at the old /api/auth path are always expired: not a sign-out)
      expect(cookies.filter((item) => !item.includes('Path=/api/auth')).some((item) => item.includes('Max-Age=0'))).toBe(false)
    }
  })

  it.each([
    ['customer', '/api/auth/refresh', '/api/v1/auth/refresh', 'buynest_rt=2|OLD'],
    ['admin', '/api/admin/auth/refresh', '/api/admin/v1/auth/refresh', 'buynest_admin_rt=2|OLD'],
  ])('%s: a refused renewal of a token this service just swapped does not clear the cookies', async (_who, path, apiPath, cookie) => {
    // First tab succeeds; the second is refused by the API (older API without the grace) but its token was just swapped.
    fakeLaravel({ [`POST ${apiPath}`]: (_entry, seen) => (seen === 1 ? { body: { data: { tokens: TOKENS } } } : { status: 401, body: { message: 'Invalid refresh token' } }) })
    expect((await call(path, { cookie })).status).toBe(200)
    const second = await call(path, { cookie })
    expect(second.status).toBe(401)
    expect(second.headers.getSetCookie()).toEqual([])
  })

  it('a refused token this service did not just swap still ends the session', async () => {
    fakeLaravel({ 'POST /api/v1/auth/refresh': { status: 401, body: { message: 'Invalid refresh token' } } })
    const response = await call('/api/auth/refresh', { cookie: 'buynest_rt=2|NEVERSEEN' })
    expect(response.status).toBe(401)
    expect(response.headers.getSetCookie().every((item) => item.includes('Max-Age=0'))).toBe(true)
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0)
  })
})

describe('R39: an expired session cookie does not stop a guest from pricing the cart', () => {
  const CART = { items: [{ productId: 1, quantity: 1 }] }

  it('a refused token with no refresh cookie: guest prices, and the customer cookies are cleared in that answer', async () => {
    const calls = fakeLaravel({
      'POST /api/v1/cart/validate': (entry) => (entry.init.headers.Authorization ? { status: 401, body: { message: 'Unauthenticated.' } } : { body: { data: { items: [], totals: { subtotal: '0.00', total: '0.00' } } } }),
    })
    const response = await call('/api/shop/cart/validate', { body: CART, cookie: 'buynest_at=1|EXPIRED' })
    expect(response.status).toBe(200)
    expect((await response.json()).pricedFor).toBe('guest')
    expect(calls).toHaveLength(2)
    expect(calls[1].init.headers.Authorization).toBeUndefined()
    const cookies = response.headers.getSetCookie()
    expect(cookies.length).toBeGreaterThan(0)
    expect(cookies.every((item) => item.includes('Max-Age=0'))).toBe(true)
  })

  it('with a refresh cookie the answer keeps the cookies (the browser renews and asks again)', async () => {
    fakeLaravel({ 'POST /api/v1/cart/validate': { status: 401, body: { message: 'Unauthenticated.' } } })
    const response = await call('/api/shop/cart/validate', { body: CART, cookie: 'buynest_at=1|EXPIRED; buynest_rt=2|R' })
    expect(response.status).toBe(401)
    expect(response.headers.getSetCookie()).toEqual([])
  })
})

describe('R47: an oversized cart message reaches the shopper', () => {
  const TOO_LARGE = { message: 'This order is too large: no more than 50 different products.', errors: { cart: ['This order is too large: no more than 50 different products.'] } }

  it.each([
    ['/api/shop/cart/validate', '/api/v1/cart/validate'],
    ['/api/shop/orders', '/api/v1/orders'],
  ])('%s passes the 422 message through', async (path, apiPath) => {
    fakeLaravel({ [`POST ${apiPath}`]: { status: 422, body: TOO_LARGE } })
    const response = await call(path, { body: { items: [{ productId: 1, quantity: 1 }], paymentMethod: 'cod', email: 'a@b.co', phone: '01711111111' } })
    expect(response.status).toBe(422)
    const body = await response.json()
    expect(body.message).toBe(TOO_LARGE.message)
  })
})

describe('R28: a big CSV export streams through', () => {
  it('the first piece reaches the client before the API has finished', async () => {
    let finish
    const source = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('number\nBN-1\n'))
        finish = () => {
          controller.enqueue(new TextEncoder().encode('BN-2\n'))
          controller.close()
        }
      },
    })
    fakeLaravel({
      'GET /api/admin/v1/orders/export.csv': { raw: new Response(source, { status: 200, headers: { 'Content-Type': 'text/csv; charset=UTF-8', 'Content-Disposition': 'attachment; filename="orders-2026-12-05.csv"' } }) },
    })
    const response = await admin('orders/export.csv')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/csv; charset=UTF-8')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="orders-2026-12-05.csv"')
    const reader = response.body.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe('number\nBN-1\n')
    finish()
    let rest = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += new TextDecoder().decode(value)
    }
    expect(rest).toBe('BN-2\n')
  })

  it('an API error still answers as before', async () => {
    fakeLaravel({ 'GET /api/admin/v1/orders/export.csv': { status: 403, body: { message: 'Forbidden' } } })
    const response = await admin('orders/export.csv')
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ message: expect.any(String) })
  })

  it('the payments report CSV starts with exactly one byte-order mark, whether or not the API wrote it', async () => {
    for (const body of ['a,b\n', '\uFEFFa,b\n']) {
      fakeLaravel({ 'GET /api/admin/v1/reports/payments.csv': { raw: new Response(body, { headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="payments.csv"' } }) } })
      const response = await admin('reports/payments.csv')
      expect(response.status).toBe(200)
      expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer())).toBe('\uFEFFa,b\n')
    }
  })
})

describe('R40: behind the demo tunnel the visitor address comes from CF-Connecting-IP', () => {
  const request = (headers) => new Request(`${SITE}/api/x`, { headers })

  it('flag off: CF-Connecting-IP is ignored', () => {
    expect(clientIp(request({ 'x-real-ip': '127.0.0.1', 'cf-connecting-ip': '203.0.113.9' }))).toBe('127.0.0.1')
  })

  it('flag on: CF-Connecting-IP wins', () => {
    vi.stubEnv('BUYNEST_BEHIND_TUNNEL', '1')
    expect(clientIp(request({ 'x-real-ip': '127.0.0.1', 'cf-connecting-ip': '203.0.113.9' }))).toBe('203.0.113.9')
  })

  it('flag on but no header: falls back to the connection address', () => {
    vi.stubEnv('BUYNEST_BEHIND_TUNNEL', '1')
    expect(clientIp(request({ 'x-real-ip': '127.0.0.1' }))).toBe('127.0.0.1')
  })

  const runMiddleware = async (headers) => {
    let seen
    const middleware = serviceMiddleware(async (req) => {
      seen = req.headers.get('x-real-ip')
      return new Response('{}', { status: 200 })
    })
    const res = { statusCode: 0, setHeader() {}, end() {} }
    const req = Object.assign((async function* () {})(), { method: 'GET', url: '/x', headers: { host: 'localhost', ...headers }, socket: { remoteAddress: '127.0.0.1' } })
    await middleware(req, res)
    return seen
  }

  it('the dev/preview server: flag off ignores the header, flag on uses it', async () => {
    expect(await runMiddleware({ 'cf-connecting-ip': '203.0.113.9' })).toBe('127.0.0.1')
    vi.stubEnv('BUYNEST_BEHIND_TUNNEL', '1')
    expect(await runMiddleware({ 'cf-connecting-ip': '203.0.113.9' })).toBe('203.0.113.9')
    expect(await runMiddleware({ 'cf-connecting-ip': 'not an ip' })).toBe('127.0.0.1')
  })
})

// Phase 31 (R68): the API's new SMS statuses pass through (they used to turn into "queued").
describe('R68: sending and skipped texts keep their status', () => {
  it('the SMS log and the order page keep sending / skipped, with the reason', () => {
    expect(smsMessage({ id: 1, status: 'skipped', error: 'Skipped: the order was cancelled.' })).toMatchObject({ status: 'skipped', error: 'Skipped: the order was cancelled.' })
    expect(smsMessage({ id: 2, status: 'sending' }).status).toBe('sending')
    expect(orderPhase20({ sms: [{ id: 3, status: 'skipped', error: 'Skipped: already confirmed.' }] }).sms[0]).toMatchObject({ status: 'skipped', error: 'Skipped: already confirmed.' })
    expect(smsMessage({ id: 4, status: 'odd' }).status).toBe('queued')
  })

  it('the SMS log filter accepts both', async () => {
    for (const status of ['sending', 'skipped']) {
      const calls = fakeLaravel({ 'GET /api/admin/v1/sms/messages': { body: { data: [], meta: { total: 0 } } } })
      await admin(`sms/messages?status=${status}`)
      expect(new URLSearchParams(apiCalls(calls)[0].search).get('status')).toBe(status)
    }
  })
})
