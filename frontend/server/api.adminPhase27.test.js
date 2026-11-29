// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'

/*
 * Phase 27 (docs/backend/PHASE27_CONTRACT.md) through the admin service:
 * R6: the order answer's can_cancel (a cash on delivery order whose advance
 * was refunded can be cancelled) reaches the admin as canCancel; an answer
 * without it keeps the admin's own rule (no key).
 */

const SITE = 'https://shop.example'
const ME = { id: 5, name: 'Sue Support', email: 'sue@buynest.test', role: { id: 3, name: 'Owner' }, permissions: ['orders.view', 'orders.edit'] }

function fakeLaravel(routes) {
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const { pathname } = new URL(url)
    const key = `${init.method ?? 'GET'} ${pathname}`
    const found = key === 'GET /api/admin/v1/me' ? { body: { data: ME } } : routes[key]
    const route = found ?? { status: 404, body: { message: 'Not found' } }
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
}

function admin(action) {
  return handleApiRequest(new Request(`${SITE}/api/admin/${action}`, { headers: { 'Sec-Fetch-Site': 'same-origin', Cookie: 'buynest_admin_at=9|ADMIN' } }))
}

beforeEach(() => {
  vi.stubEnv('VITE_ACCOUNTS_BACKEND', 'laravel')
  vi.stubEnv('VITE_API_PROVIDER', 'laravel')
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const ORDER = {
  number: 'BN-100007', status: 'processing', payment_status: 'refunded', payment_method: 'cod', currency: 'BDT',
  totals: { subtotal: '1000.00', total: '1120.00' }, items: [], history: [], invoices: [{ number: 'IN-1', amount: '120.00' }], credit_memos: [], shipments: [],
}

describe('R6: canCancel on the order page', () => {
  it('passes the API answer on', async () => {
    fakeLaravel({ 'GET /api/admin/v1/orders/BN-100007': { body: { data: { ...ORDER, can_cancel: true } } } })
    const response = await admin('orders/BN-100007')
    expect(response.status).toBe(200)
    expect((await response.json()).canCancel).toBe(true)

    fakeLaravel({ 'GET /api/admin/v1/orders/BN-100007': { body: { data: { ...ORDER, can_cancel: false } } } })
    expect((await (await admin('orders/BN-100007')).json()).canCancel).toBe(false)
  })

  it('leaves it out when an older API sends none (or junk)', async () => {
    fakeLaravel({ 'GET /api/admin/v1/orders/BN-100007': { body: { data: { ...ORDER, can_cancel: 'yes' } } } })
    const order = await (await admin('orders/BN-100007')).json()
    expect(order).not.toHaveProperty('canCancel')
    expect(order.status).toBe('processing')
  })
})
