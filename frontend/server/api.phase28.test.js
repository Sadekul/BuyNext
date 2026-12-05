// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'
import { bffHeaders, clientIp, readCookies } from './http'
import { validateProduct } from './adminApi'
import { validateAdjustment, validateGiftCard } from './adminPhase10Api'

/*
 * Phase 28 (docs/backend/PHASE28_CONTRACT.md, builder B) through the sign-in service:
 * R9   no hard-coded "standard" delivery when pricing a cart (saved carts, an emptied cart);
 * R10  a signed-in customer whose access token expired gets a 401 (the browser renews and asks
 *      again), never guest prices; every priced cart says whom it was priced for (pricedFor);
 * R12  the visitor's address comes from the header of the host the service runs on;
 * R16  Orders → Export CSV passes the Delivery status filter on;
 * R23  a cookie that can't be decoded never breaks the request;
 * R27  gift card amounts up to 1,000,000 (products, issuing, adjusting).
 */

const SITE = 'https://shop.example'

/** Fakes the Laravel API: `routes` maps "METHOD /path" to { status, body } or a function (body) → { status, body }. */
function fakeUpstream(routes) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const { pathname, search } = new URL(url)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path: pathname, search, init, body })
    const key = `${init.method ?? 'GET'} ${pathname}`
    const found = typeof routes[key] === 'function' ? routes[key](body, init) : routes[key]
    const route = found ?? { status: 404, body: { message: 'Not found' } }
    if (route.raw !== undefined) return new Response(route.raw, { status: route.status ?? 200, headers: route.headers })
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}

const call = (area, path, { method = 'GET', body, cookie, headers = {} } = {}) =>
  handleApiRequest(
    new Request(`${SITE}/api/${area}/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', ...(cookie && { Cookie: cookie }), ...headers },
      body: body && JSON.stringify(body),
    }),
  )
const shop = (path, options) => call('shop', path, options)

beforeEach(() => {
  vi.stubEnv('VITE_ACCOUNTS_BACKEND', 'laravel')
  vi.stubEnv('VITE_API_PROVIDER', 'laravel')
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const TOTALS = { item_count: 2, subtotal: '40.00', discount: '0.00', shipping: '0.00', tax: '0.00', total: '40.00' }
const LINE = { product_id: 5, name: 'Tee', price: '20.00', discount_percent: 0, sale_price: '20.00', quantity: 2, line_total: '40.00', available: true, stock_quantity: 9, min_order_quantity: 1 }
const PRICED = { data: { lines: [LINE], totals: TOTALS, problems: [], shipping_options: [{ id: 'express', label: 'Express', price: '5.00' }] } }

/** The API with "Standard" delivery switched off: shipping_method "standard" is refused, like Laravel's Rule::in. */
const standardOff = (body) =>
  body?.shipping_method === 'standard' ? { status: 422, body: { message: 'Choose a shipping method.', errors: { shipping_method: ['Choose a shipping method.'] } } } : { body: PRICED }

describe('R9: no hard-coded "standard" delivery', () => {
  it('loads the saved cart when Standard delivery is switched off', async () => {
    const calls = fakeUpstream({
      'GET /api/v1/me/cart': { body: { data: { items: [{ product_id: 5, variant_id: null, quantity: 2 }], item_count: 2, updated_at: null } } },
      'POST /api/v1/cart/validate': standardOff,
    })
    const response = await shop('me/cart', { cookie: 'buynest_at=AT' })
    expect(response.status).toBe(200)
    expect((await response.json()).items).toMatchObject([{ productId: 5, quantity: 2 }])
    expect(calls[1].body).not.toHaveProperty('shipping_method')
  })

  it('merges into the saved cart when Standard delivery is switched off', async () => {
    const calls = fakeUpstream({
      'POST /api/v1/me/cart/merge': { body: { data: { items: [{ product_id: 5, quantity: 2 }], item_count: 2, updated_at: null } } },
      'POST /api/v1/cart/validate': standardOff,
    })
    const response = await shop('me/cart/merge', { method: 'POST', cookie: 'buynest_at=AT', body: { items: [{ productId: 5, quantity: 2 }] } })
    expect(response.status).toBe(200)
    expect(calls[1].body).not.toHaveProperty('shipping_method')
  })

  it('clears an emptied cart on the server (no method chosen: the API picks its own default)', async () => {
    const calls = fakeUpstream({ 'POST /api/v1/cart/validate': standardOff })
    const response = await shop('cart/validate', { method: 'POST', cookie: 'buynest_at=AT', body: { items: [], couponCode: null } })
    expect(response.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0].init.headers.Authorization).toBe('Bearer AT')
    expect(calls[0].body).toEqual({ items: [], coupon_code: null })
  })

  it('still sends a chosen method, and null for a cart of gift cards only', async () => {
    const calls = fakeUpstream({ 'POST /api/v1/cart/validate': { body: PRICED } })
    await shop('cart/validate', { method: 'POST', body: { items: [], shippingMethod: 'express' } })
    await shop('cart/validate', { method: 'POST', body: { items: [], shippingMethod: null } })
    await shop('cart/validate', { method: 'POST', body: { items: [], shippingMethod: 42 } })
    expect(calls[0].body.shipping_method).toBe('express')
    expect(calls[1].body.shipping_method).toBeNull()
    expect(calls[2].body).not.toHaveProperty('shipping_method')
  })
})

describe('R10: an expired session is never priced as a guest', () => {
  it('answers 401 (no guest retry) when the customer token is refused', async () => {
    const calls = fakeUpstream({
      'POST /api/v1/cart/validate': (body, init) => (init.headers.Authorization ? { status: 401, body: { message: 'Unauthenticated.' } } : { body: PRICED }),
    })
    const response = await shop('cart/validate', { method: 'POST', cookie: 'buynest_at=EXPIRED; buynest_rt=RT', body: { items: [{ productId: 5, quantity: 2 }], rewardPoints: 100 } })
    expect(response.status).toBe(401)
    expect(calls).toHaveLength(1)
  })

  it('says whom the cart was priced for', async () => {
    fakeUpstream({ 'POST /api/v1/cart/validate': { body: PRICED } })
    const customer = await (await shop('cart/validate', { method: 'POST', cookie: 'buynest_at=AT', body: { items: [{ productId: 5, quantity: 2 }] } })).json()
    expect(customer.pricedFor).toBe('customer')
    expect(customer.totals.total).toBe(40)
    const guest = await (await shop('cart/validate', { method: 'POST', body: { items: [{ productId: 5, quantity: 2 }] } })).json()
    expect(guest.pricedFor).toBe('guest')
  })

  it('a real guest is still priced as a guest (no token, no 401)', async () => {
    const calls = fakeUpstream({ 'POST /api/v1/cart/validate': { body: PRICED } })
    const response = await shop('cart/validate', { method: 'POST', body: { items: [{ productId: 5, quantity: 2 }], rewardPoints: 100 } })
    expect(response.status).toBe(200)
    expect(calls[0].init.headers.Authorization).toBeUndefined()
    expect(calls[0].body).not.toHaveProperty('reward_points')
  })
})

describe('R12: the visitor address comes from the host that runs the service', () => {
  const request = (headers) => new Request(`${SITE}/api/shop/cart/validate`, { headers })
  const FORGED = { 'x-nf-client-connection-ip': '6.6.6.6' }

  it('on Vercel: x-real-ip, then the first x-forwarded-for entry; a forged Netlify header is ignored', () => {
    vi.stubEnv('VERCEL', '1')
    expect(clientIp(request({ ...FORGED, 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' }))).toBe('203.0.113.7')
    expect(clientIp(request({ ...FORGED, 'x-forwarded-for': '198.51.100.1, 10.0.0.1' }))).toBe('198.51.100.1')
    expect(clientIp(request(FORGED))).toBeNull()
  })

  it('on Netlify: only x-nf-client-connection-ip', () => {
    vi.stubEnv('NETLIFY', 'true')
    expect(clientIp(request({ 'x-nf-client-connection-ip': '203.0.113.9', 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '6.6.6.7' }))).toBe('203.0.113.9')
    expect(clientIp(request({ 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '6.6.6.7' }))).toBeNull()
  })

  it('elsewhere (the dev and preview servers): the socket address they put in x-real-ip, nothing else', () => {
    vi.stubEnv('VERCEL', '')
    vi.stubEnv('NETLIFY', '')
    expect(clientIp(request({ ...FORGED, 'x-forwarded-for': '6.6.6.7', 'x-real-ip': '127.0.0.1' }))).toBe('127.0.0.1')
    expect(clientIp(request({ ...FORGED, 'x-forwarded-for': '6.6.6.7' }))).toBeNull()
    expect(clientIp(undefined)).toBeNull()
  })

  it('the API is told the right address (X-Client-IP)', () => {
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('BUYNEST_BFF_KEY', 'k')
    expect(bffHeaders(request({ ...FORGED, 'x-real-ip': '203.0.113.7' }))).toEqual({ 'X-BuyNest-Bff': 'k', 'X-Client-IP': '203.0.113.7' })
  })
})

describe('R16: Orders → Export CSV keeps the Delivery status filter', () => {
  const ME = { id: 5, name: 'Sue', email: 'sue@buynest.test', role: { id: 3, name: 'Owner' }, permissions: ['orders.view'] }
  const admin = (path) => call('admin', path, { cookie: 'buynest_admin_at=9|ADMIN' })

  it('passes delivery=… on as delivery_status (known statuses only)', async () => {
    const calls = fakeUpstream({
      'GET /api/admin/v1/me': { body: { data: ME } },
      'GET /api/admin/v1/orders/export.csv': { raw: '﻿number\nBN-1\n', headers: { 'Content-Type': 'text/csv; charset=utf-8' } },
    })
    const response = await admin('orders/export.csv?status=shipped&delivery=in_transit')
    expect(response.status).toBe(200)
    const sent = new URLSearchParams(calls.find((entry) => entry.path === '/api/admin/v1/orders/export.csv').search)
    expect(sent.get('delivery_status')).toBe('in_transit')
    expect(sent.get('status')).toBe('shipped')

    await admin('orders/export.csv?delivery=nonsense')
    const junk = new URLSearchParams(calls.findLast((entry) => entry.path === '/api/admin/v1/orders/export.csv').search)
    expect(junk.has('delivery_status')).toBe(false)
  })
})

describe('R23: a malformed cookie', () => {
  it('is kept as it came, and the other cookies still work', () => {
    const cookies = readCookies(new Request(SITE, { headers: { cookie: 'other=50%; buynest_lang=bn; ok=a%20b' } }))
    expect(cookies).toEqual({ other: '50%', buynest_lang: 'bn', ok: 'a b' })
  })

  it('never breaks a store request', async () => {
    const calls = fakeUpstream({ 'POST /api/v1/cart/validate': { body: PRICED } })
    const response = await shop('cart/validate', { method: 'POST', body: { items: [] }, cookie: 'other=50%; buynest_lang=bn' })
    expect(response.status).toBe(200)
    expect(calls[0].init.headers['Accept-Language']).toBe('bn')
  })
})

describe('R27: gift card amounts up to 1,000,000', () => {
  it('a gift card product takes an 11,000 amount and a 55,000 maximum, not 1,000,000.01', () => {
    expect(validateProduct({ type: 'gift_card', giftCardAmounts: [500, 11_000], giftCardMinAmount: 500, giftCardMaxAmount: 55_000 }, { partial: true })).toEqual({
      values: { type: 'gift_card', giftCardAmounts: [500, 11_000], giftCardMinAmount: 500, giftCardMaxAmount: 55_000 },
    })
    expect(validateProduct({ giftCardAmounts: [1_000_000], giftCardMaxAmount: 1_000_000 }, { partial: true }).values).toBeDefined()
    const over = validateProduct({ giftCardAmounts: [1_000_000.01], giftCardMinAmount: 1_000_000.01, giftCardMaxAmount: 1_000_001 }, { partial: true })
    expect(Object.keys(over.errors).sort()).toEqual(['giftCardAmounts', 'giftCardMaxAmount', 'giftCardMinAmount'])
    expect(over.errors.giftCardAmounts[0]).toContain('1,000,000')
  })

  it('staff can issue a 15,000 card and adjust by −12,000, not past 1,000,000', () => {
    expect(validateGiftCard({ amount: 15_000, sendEmail: false }).values).toMatchObject({ amount: 15_000 })
    expect(validateGiftCard({ amount: 1_000_000, sendEmail: false }).values).toMatchObject({ amount: 1_000_000 })
    expect(validateGiftCard({ amount: 1_000_000.01, sendEmail: false }).errors.amount[0]).toContain('1,000,000.00')
    expect(validateAdjustment({ amount: -12_000, note: 'Refund of order' }).values).toEqual({ amount: -12_000, note: 'Refund of order' })
    expect(validateAdjustment({ amount: 1_000_000, note: 'Top up' }).values).toBeDefined()
    expect(validateAdjustment({ amount: -1_000_000.01, note: 'Too much' }).errors.amount).toBeDefined()
    expect(validateAdjustment({ amount: 0, note: 'Nothing' }).errors.amount).toBeDefined()
  })
})
