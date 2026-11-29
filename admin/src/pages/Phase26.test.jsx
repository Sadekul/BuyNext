import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADMIN, mockFetch, withSession } from '../test/mockFetch'
import { renderApp } from '../test/renderApp'

/*
 * Phase 26 (docs/backend/PHASE26_CONTRACT.md): the admin side of the bug
 * fixes. R5: saving a product sends only what changed, so it never puts back
 * a stock number a sale already lowered. R4: Sales staff can add products to
 * a phone order. R11: the Roles and Admin users pages show the API's refusals.
 */

// BuyNest's backend (VITE_API_PROVIDER=laravel with Laravel accounts).
vi.mock('../api/mode', () => ({ LIVE_DATA: true }))

const OWNER = { ...ADMIN, id: 1, name: 'Store Owner', role: { id: 1, name: 'Owner' }, permissions: ['products.view', 'products.edit', 'admins.manage', 'orders.view', 'orders.create'] }
const sentTo = (fetchMock, method, path) => {
  const call = fetchMock.mock.calls.findLast(([url, init]) => init?.method === method && new URL(url).pathname === path)
  return call && JSON.parse(call[1].body)
}
const callsTo = (fetchMock, method, path) => fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)

function start(me, route, routes) {
  withSession()
  const fetchMock = mockFetch({ 'GET /api/admin/me': { body: me }, ...routes })
  renderApp(route)
  return fetchMock
}

describe('R5: saving a product sends only the changed fields', () => {
  const PRODUCT = {
    id: 3, title: 'Mascara', brand: 'Lash', category: 'beauty', price: 9.99, discountPercentage: 0, stock: 10, status: 'active', description: 'Lashes.',
    metaTitle: '', metaDescription: '', type: 'simple', weight: null, imageList: [], options: [], variants: [], live: true,
  }
  const openProduct = () =>
    start(OWNER, '/products/3', {
      'GET /api/admin/categories': { body: [{ id: 1, name: 'Beauty', slug: 'beauty', parentId: null, depth: 0 }] },
      'GET /api/admin/products/3': { body: PRODUCT },
      'PUT /api/admin/products/3': (url, init) => ({ body: { product: { ...PRODUCT, ...JSON.parse(init.body) }, live: true } }),
    })

  it('a changed name goes alone: no stock, so a sale made meanwhile is kept', async () => {
    const fetchMock = openProduct()
    const user = userEvent.setup()
    const name = await screen.findByLabelText('Name')
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    await user.clear(name)
    await user.type(name, 'Mascara Pro')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/Changes saved/)).toBeInTheDocument()
    expect(sentTo(fetchMock, 'PUT', '/api/admin/products/3')).toEqual({ title: 'Mascara Pro' })
  })

  it('a changed stock is sent', async () => {
    const fetchMock = openProduct()
    const user = userEvent.setup()
    const stock = await screen.findByLabelText('Units in stock')
    await user.clear(stock)
    await user.type(stock, '9')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/Changes saved/)).toBeInTheDocument()
    expect(sentTo(fetchMock, 'PUT', '/api/admin/products/3')).toEqual({ stock: 9 })
  })

  it('a second save sends only what changed since the first', async () => {
    const fetchMock = openProduct()
    const user = userEvent.setup()
    const name = await screen.findByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Mascara Pro')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/Changes saved/)).toBeInTheDocument()
    // The saved values are the new starting point: nothing to save until something changes.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled())
    const brand = screen.getByLabelText('Brand')
    await user.clear(brand)
    await user.type(brand, 'Lash Co')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(callsTo(fetchMock, 'PUT', '/api/admin/products/3')).toHaveLength(2))
    expect(sentTo(fetchMock, 'PUT', '/api/admin/products/3')).toEqual({ brand: 'Lash Co' })
  })

  it('a gift card amount change sends the gift card fields together (the API checks them as a group)', async () => {
    const fetchMock = start(OWNER, '/products/3', {
      'GET /api/admin/categories': { body: [{ id: 1, name: 'Beauty', slug: 'beauty', parentId: null, depth: 0 }] },
      'GET /api/admin/products/3': { body: { ...PRODUCT, type: 'gift_card', giftCardAmounts: [25, 50], giftCardMinAmount: null, giftCardMaxAmount: null } },
      'PUT /api/admin/products/3': (url, init) => ({ body: { product: { ...PRODUCT, ...JSON.parse(init.body) }, live: true } }),
    })
    const user = userEvent.setup()
    const amounts = await screen.findByLabelText('Amount choices (USD)')
    await user.type(amounts, ', 100')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sentTo(fetchMock, 'PUT', '/api/admin/products/3')).toBeDefined())
    expect(sentTo(fetchMock, 'PUT', '/api/admin/products/3')).toEqual({ type: 'gift_card', giftCardAmounts: [25, 50, 100], giftCardMinAmount: null, giftCardMaxAmount: null })
  })
})

describe('R5: a variant row sends only its changed fields', () => {
  const PRODUCT = {
    id: 4, title: 'T-shirt', category: 'beauty', brand: '', price: 20, discountPercentage: 0, stock: 0, status: 'active', description: '', imageList: [],
    options: [{ id: 1, name: 'Size', position: 0, values: [{ id: 11, value: 'S', position: 0 }] }],
    variants: [{ id: 21, sku: 'TS-s', optionValueIds: [11], price: null, stock: 8, isActive: true }],
    hasVariants: true, live: true,
  }

  it('a changed price goes without the stock; the next save sends only the next change', async () => {
    const fetchMock = start(OWNER, '/products/4', {
      'GET /api/admin/categories': { body: [{ id: 1, name: 'Beauty', slug: 'beauty', parentId: null, depth: 0 }] },
      'GET /api/admin/products/4': { body: PRODUCT },
      'PATCH /api/admin/products/4/variants/21': { body: { options: PRODUCT.options, variants: PRODUCT.variants, live: true } },
    })
    const user = userEvent.setup()
    const section = within(await screen.findByRole('region', { name: 'Options and variants' }))
    const row = within(section.getByRole('row', { name: /Size: S/ }))
    await user.type(row.getByLabelText('Price for Size: S'), '12')
    await user.click(row.getByRole('button', { name: 'Save Size: S' }))
    await waitFor(() => expect(sentTo(fetchMock, 'PATCH', '/api/admin/products/4/variants/21')).toEqual({ price: 12 }))
    expect(await row.findByText('Saved')).toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Save Size: S' })).toBeDisabled()

    const stock = row.getByLabelText('Units in stock for Size: S')
    await user.clear(stock)
    await user.type(stock, '5')
    await user.click(row.getByRole('button', { name: 'Save Size: S' }))
    await waitFor(() => expect(callsTo(fetchMock, 'PATCH', '/api/admin/products/4/variants/21')).toHaveLength(2))
    expect(sentTo(fetchMock, 'PATCH', '/api/admin/products/4/variants/21')).toEqual({ stock: 5 })
  })
})

describe('R4: Sales staff create a phone order with products', () => {
  // Exactly the seeded Sales staff role (backend/app/Support/Permissions.php).
  const SALES_STAFF = {
    ...ADMIN, id: 7, name: 'Sam Sales', role: { id: 2, name: 'Sales staff' },
    permissions: ['orders.view', 'orders.edit', 'invoices.create', 'shipments.create', 'credit_memos.create', 'customers.view', 'orders.create', 'returns.view', 'returns.manage', 'customers.create'],
  }
  const TEE = { id: 82, title: 'Cotton tee', price: 15, stock: 12, thumbnail: null, hasVariants: true, minimumOrderQuantity: 1 }
  const LAMP = { id: 81, title: 'Desk lamp', price: 30, stock: 4, thumbnail: null, hasVariants: false, minimumOrderQuantity: 1 }

  it('searches products, picks a variant and adds both to the order; no product editing is offered', async () => {
    const fetchMock = start(SALES_STAFF, '/orders/new', {
      'GET /api/admin/products': { body: { products: [LAMP, TEE], total: 2, live: true } },
      'GET /api/admin/products/82': {
        body: { ...TEE, options: [{ id: 1, name: 'Size', values: [{ id: 11, value: 'M' }] }], variants: [{ id: 31, sku: 'TEE-M', optionValueIds: [11], label: 'Size: M', price: null, stock: 6, isActive: true }], live: true },
      },
    })
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Find a product'), 'co')
    await user.click(screen.getAllByRole('button', { name: 'Search' }).at(-1))
    const results = within(await screen.findByRole('list', { name: 'Matching products' }))
    await user.click(results.getByRole('button', { name: 'Add Desk lamp' }))
    await user.click(results.getByRole('button', { name: 'Choose options Cotton tee' }))
    await user.selectOptions(await results.findByLabelText('Options for Cotton tee'), '31')
    await user.click(results.getByRole('button', { name: 'Add to order' }))

    const lines = within(screen.getByRole('table', { name: 'Products in this order' }))
    expect(lines.getByText('Desk lamp')).toBeInTheDocument()
    expect(lines.getByText('Cotton tee')).toBeInTheDocument()
    expect(String(callsTo(fetchMock, 'GET', '/api/admin/products')[0][0])).toContain('q=co')
    expect(callsTo(fetchMock, 'GET', '/api/admin/products/82')).toHaveLength(1)
    // Products stay out of the menu (no products.view), and settings aren't asked for (no settings.view).
    expect(within(screen.getByRole('navigation', { name: 'Admin' })).queryByRole('link', { name: 'Products' })).not.toBeInTheDocument()
    expect(callsTo(fetchMock, 'GET', '/api/admin/settings')).toHaveLength(0)
  })
})

describe("R11: the API's refusals on roles and admin users", () => {
  const SUPPORT = { ...ADMIN, id: 5, name: 'Sue Support', role: { id: 3, name: 'Support lead' }, permissions: ['admins.manage', 'orders.view'] }
  const ROLES = {
    roles: [
      { id: 1, name: 'Owner', description: 'Everything', permissions: ['admins.manage', 'orders.view', 'products.delete'], isSystem: true, adminCount: 1 },
      { id: 3, name: 'Support lead', description: '', permissions: ['admins.manage', 'orders.view'], isSystem: false, adminCount: 1 },
      { id: 4, name: 'Catalog', description: '', permissions: ['products.delete'], isSystem: false, adminCount: 0 },
    ],
  }
  const PERMISSIONS = {
    groups: [
      { label: 'Sales', permissions: [{ key: 'orders.view', label: 'View orders' }] },
      { label: 'Catalog', permissions: [{ key: 'products.delete', label: 'Delete products' }] },
      { label: 'System', permissions: [{ key: 'admins.manage', label: 'Manage admin users and roles' }] },
    ],
  }
  const OWN_ROLE = "You can't change the permissions of your own role. Ask an Owner."
  const NOT_YOURS = 'You can only give permissions you have yourself: Delete products.'
  const ROLE_NOT_YOURS = 'You can only give a role whose permissions you have yourself.'

  it('editing your own role shows the 403 message in the dialog', async () => {
    start(SUPPORT, '/roles', {
      'GET /api/admin/roles': { body: ROLES },
      'GET /api/admin/permissions': { body: PERMISSIONS },
      'PATCH /api/admin/roles/3': { status: 403, body: { message: OWN_ROLE } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit Support lead' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Support lead' }))
    await user.click(dialog.getByRole('checkbox', { name: 'View orders' }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(OWN_ROLE)
    expect(screen.getByRole('dialog', { name: 'Edit Support lead' })).toBeInTheDocument()
  })

  it('a permission you lack: the 422 message is announced beside the permissions', async () => {
    start(SUPPORT, '/roles', {
      'GET /api/admin/roles': { body: ROLES },
      'GET /api/admin/permissions': { body: PERMISSIONS },
      'POST /api/admin/roles': { status: 422, body: { message: NOT_YOURS, errors: { permissions: [NOT_YOURS] } } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Add role/ }))
    const dialog = within(screen.getByRole('dialog', { name: 'Add a role' }))
    await user.type(dialog.getByLabelText('Name'), 'Catalog helper')
    await user.click(dialog.getByRole('checkbox', { name: 'Delete products' }))
    await user.click(dialog.getByRole('button', { name: 'Add role' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(NOT_YOURS)
    // Shown once (beside the checkboxes), not again as the form's message.
    expect(dialog.getAllByText(NOT_YOURS)).toHaveLength(1)
  })

  it('a role with permissions you lack: the 422 message shows on the Role field (add and edit)', async () => {
    const fetchMock = start(SUPPORT, '/admins', {
      'GET /api/admin/admins': {
        body: {
          admins: [
            { id: 5, name: 'Sue Support', email: 'sue@buynest.test', role: { id: 3, name: 'Support lead' }, roleId: 3, isActive: true },
            { id: 9, name: 'Nia', email: 'nia@buynest.test', role: { id: 3, name: 'Support lead' }, roleId: 3, isActive: true },
          ],
          total: 2,
        },
      },
      'GET /api/admin/roles': { body: ROLES },
      'POST /api/admin/admins': { status: 422, body: { message: ROLE_NOT_YOURS, errors: { roleId: [ROLE_NOT_YOURS] } } },
      'PATCH /api/admin/admins/9': { status: 422, body: { message: ROLE_NOT_YOURS, errors: { roleId: [ROLE_NOT_YOURS] } } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Add admin/ }))
    const add = within(screen.getByRole('dialog', { name: 'Add an admin' }))
    await user.type(add.getByLabelText('Name'), 'Cat')
    await user.type(add.getByLabelText('Email'), 'cat@buynest.test')
    await user.selectOptions(add.getByLabelText('Role'), 'Catalog')
    await user.type(add.getByLabelText('Password'), 'LongerPass2026')
    await user.click(add.getByRole('button', { name: 'Add admin' }))
    await waitFor(() => expect(add.getByLabelText('Role')).toHaveAccessibleDescription(new RegExp(ROLE_NOT_YOURS)))
    expect(sentTo(fetchMock, 'POST', '/api/admin/admins')).toMatchObject({ roleId: 4 })
    await user.click(add.getByRole('button', { name: 'Cancel' }))

    await user.click(screen.getByRole('button', { name: 'Edit Nia' }))
    const edit = within(screen.getByRole('dialog', { name: 'Edit Nia' }))
    await user.selectOptions(edit.getByLabelText('Role'), 'Catalog')
    await user.click(edit.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(edit.getByLabelText('Role')).toHaveAccessibleDescription(new RegExp(ROLE_NOT_YOURS)))
  })

  it("a new password for a stronger admin: the API's 422 (on admin) is shown in the dialog", async () => {
    const STRONGER = 'You can only reset the password of an admin whose permissions you have yourself.'
    start(SUPPORT, '/admins', {
      'GET /api/admin/admins': { body: { admins: [{ id: 9, name: 'Cat', email: 'cat@buynest.test', role: { id: 4, name: 'Catalog' }, roleId: 4, isActive: true }], total: 1 } },
      'GET /api/admin/roles': { body: ROLES },
      'POST /api/admin/admins/9/reset-password': { status: 422, body: { message: STRONGER, errors: { admin: [STRONGER] } } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Set a new password for Cat' }))
    const dialog = within(screen.getByRole('dialog', { name: 'New password for Cat' }))
    await user.type(dialog.getByLabelText('New password'), 'LongerPass2026')
    await user.type(dialog.getByLabelText('Repeat the password'), 'LongerPass2026')
    await user.click(dialog.getByRole('button', { name: 'Set password' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(STRONGER)
  })
})
