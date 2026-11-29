// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'

/*
 * Phase 26 (docs/backend/PHASE26_CONTRACT.md) through the admin service:
 * R5: a product or variant update passes on only the fields the admin sent
 * (nothing filled in with defaults, so an unchanged stock is never written
 * back); R11: the API's refusals on roles and admin users reach the admin
 * with their message and field (role_id → roleId).
 */

const SITE = 'https://shop.example'
const ME = { id: 5, name: 'Sue Support', email: 'sue@buynest.test', role: { id: 3, name: 'Support lead' }, permissions: ['products.view', 'products.edit', 'admins.manage'] }

function fakeLaravel(routes) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const { pathname } = new URL(url)
    const entry = { method: init.method ?? 'GET', path: pathname, body: init.body }
    calls.push(entry)
    const key = `${entry.method} ${pathname}`
    const found = key === 'GET /api/admin/v1/me' ? { body: { data: ME } } : routes[key]
    const route = typeof found === 'function' ? found(entry) : (found ?? { status: 404, body: { message: 'Not found' } })
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}

function admin(action, { method = 'GET', body } = {}) {
  return handleApiRequest(
    new Request(`${SITE}/api/admin/${action}`, {
      method,
      headers: { 'Sec-Fetch-Site': 'same-origin', Cookie: 'buynest_admin_at=9|ADMIN', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  )
}
const sent = (entry) => JSON.parse(entry.body)
const toApi = (calls) => calls.filter((entry) => entry.path !== '/api/admin/v1/me')

beforeEach(() => {
  vi.stubEnv('VITE_ACCOUNTS_BACKEND', 'laravel')
  vi.stubEnv('VITE_API_PROVIDER', 'laravel')
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const PRODUCT = { id: 3, name: 'Mascara Pro', sku: 'BEA-3', price: '9.99', stock_quantity: 9, status: 'active', images: [], options: [], variants: [] }
const VARIANT_PRODUCT = {
  id: 4,
  images: [],
  options: [{ id: 1, name: 'Size', position: 0, values: [{ id: 11, value: 'S', position: 0 }] }],
  variants: [{ id: 21, sku: 'TS-S', option_value_ids: [11], label: 'Size: S', price: '12.00', stock_quantity: 7, is_active: true, is_current: true }],
}

describe('R5: partial product and variant updates', () => {
  it('a product update sends only the changed field (no stock filled in)', async () => {
    const calls = fakeLaravel({ 'PATCH /api/admin/v1/products/3': { body: { data: PRODUCT } } })
    const response = await admin('products/3', { method: 'PUT', body: { title: 'Mascara Pro' } })
    expect(response.status).toBe(200)
    expect(sent(toApi(calls).at(-1))).toEqual({ name: 'Mascara Pro' })

    await admin('products/3', { method: 'PUT', body: { stock: 9 } })
    expect(sent(toApi(calls).at(-1))).toEqual({ stock_quantity: 9 })
  })

  it('a variant update sends only the changed field', async () => {
    const calls = fakeLaravel({ 'PATCH /api/admin/v1/products/4/variants/21': { body: { data: VARIANT_PRODUCT } } })
    const response = await admin('products/4/variants/21', { method: 'PATCH', body: { price: 12 } })
    expect(response.status).toBe(200)
    expect(sent(toApi(calls).at(-1))).toEqual({ price: '12.00' })
  })
})

describe("R11: the API's refusals on roles and admins", () => {
  const OWN_ROLE = "You can't change the permissions of your own role. Ask an Owner."
  const NOT_YOURS = 'You can only give permissions you have yourself: Delete products.'
  const ROLE_NOT_YOURS = 'You can only give a role whose permissions you have yourself.'

  it('editing your own role: the 403 message reaches the admin', async () => {
    fakeLaravel({ 'PATCH /api/admin/v1/roles/3': { status: 403, body: { message: OWN_ROLE } } })
    const response = await admin('roles/3', { method: 'PATCH', body: { name: 'Support lead', description: null, permissions: ['orders.view'] } })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ message: OWN_ROLE })
  })

  it('a permission you lack: the 422 stays on permissions', async () => {
    fakeLaravel({ 'POST /api/admin/v1/roles': { status: 422, body: { message: NOT_YOURS, errors: { permissions: [NOT_YOURS] } } } })
    const response = await admin('roles', { method: 'POST', body: { name: 'Catalog helper', description: null, permissions: ['products.delete'] } })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ errors: { permissions: [NOT_YOURS] } })
  })

  it('a role you may not give: role_id becomes roleId (add and edit)', async () => {
    fakeLaravel({
      'POST /api/admin/v1/admins': { status: 422, body: { message: ROLE_NOT_YOURS, errors: { role_id: [ROLE_NOT_YOURS] } } },
      'PATCH /api/admin/v1/admins/9': { status: 422, body: { message: ROLE_NOT_YOURS, errors: { role_id: [ROLE_NOT_YOURS] } } },
    })
    const created = await admin('admins', { method: 'POST', body: { name: 'Cat', email: 'cat@buynest.test', roleId: 4, isActive: true, password: 'LongerPass2026' } })
    expect(created.status).toBe(422)
    expect(await created.json()).toMatchObject({ errors: { roleId: [ROLE_NOT_YOURS] } })
    const edited = await admin('admins/9', { method: 'PATCH', body: { name: 'Nia', email: 'nia@buynest.test', roleId: 4, isActive: true } })
    expect(edited.status).toBe(422)
    expect(await edited.json()).toMatchObject({ errors: { roleId: [ROLE_NOT_YOURS] } })
  })

  it('a new password for a stronger admin: the 422 on admin passes through', async () => {
    const STRONGER = 'You can only reset the password of an admin whose permissions you have yourself.'
    fakeLaravel({ 'POST /api/admin/v1/admins/9/reset-password': { status: 422, body: { message: STRONGER, errors: { admin: [STRONGER] } } } })
    const response = await admin('admins/9/reset-password', { method: 'POST', body: { password: 'LongerPass2026' } })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ errors: { admin: [STRONGER] } })
  })
})
