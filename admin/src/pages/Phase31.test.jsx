import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADMIN, mockFetch, withSession } from '../test/mockFetch'
import { renderApp } from '../test/renderApp'

/*
 * Phase 31 (docs/backend/PHASE31_CONTRACT.md, builder C), the admin:
 * R50  the products bulk bar needs products.edit (the route does); Delete inside it also needs products.delete;
 * R52  Create order sends no shipping method until staff choose one, and switches to the first method the
 *      quote offers when the current one isn't offered (for example "Standard" switched off).
 */
vi.mock('../api/mode', () => ({ LIVE_DATA: true }))

const sentBodies = (fetchMock, method, path) =>
  fetchMock.mock.calls.filter(([url, init]) => init?.method === method && new URL(url).pathname === path).map(([, init]) => JSON.parse(init.body))

function start(me, route, routes) {
  withSession()
  const fetchMock = mockFetch({ 'GET /api/admin/me': { body: me }, ...routes })
  renderApp(route)
  return fetchMock
}

describe('R50: the products bulk bar', () => {
  const PRODUCTS = { products: [{ id: 1, title: 'Mascara', category: 'beauty', price: 9.99, stock: 99, status: 'active' }], total: 1, live: true }
  const as = (permissions) => ({ ...ADMIN, name: 'Custom', role: { id: 9, name: 'Custom' }, permissions })

  it('a role with Delete products but not Add and edit products gets no checkboxes and no bulk bar', async () => {
    start(as(['products.view', 'products.delete']), '/products', { 'GET /api/admin/products': { body: PRODUCTS } })
    await screen.findByText('Mascara')
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('a role with edit but not delete sees the bar without Delete; with both, Delete is offered', async () => {
    const user = userEvent.setup()
    start(as(['products.view', 'products.edit']), '/products', { 'GET /api/admin/products': { body: PRODUCTS } })
    await user.click(await screen.findByRole('checkbox', { name: 'Select Mascara' }))
    expect(within(screen.getByLabelText('Action')).queryByRole('option', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('with both permissions Delete is offered', async () => {
    const user = userEvent.setup()
    start(as(['products.view', 'products.edit', 'products.delete']), '/products', { 'GET /api/admin/products': { body: PRODUCTS } })
    await user.click(await screen.findByRole('checkbox', { name: 'Select Mascara' }))
    expect(within(screen.getByLabelText('Action')).getByRole('option', { name: 'Delete' })).toBeInTheDocument()
  })
})

describe('R52: Create order and a switched-off Standard delivery', () => {
  const OWNER = { ...ADMIN, name: 'Store Owner', role: { id: 1, name: 'Owner' }, permissions: ['orders.view', 'orders.edit', 'orders.create', 'products.view', 'customers.view'] }
  const quoteBody = (shippingOptions) => ({
    lines: [{ productId: 81, variantId: null, title: 'Lenovo Yoga 920', price: 100, salePrice: 100, quantity: 1, lineTotal: 100 }],
    problems: [], coupon: null, couponError: null, shippingOptions,
    totals: { itemCount: 1, subtotal: 100, discount: 0, shipping: 12.99, tax: 0, total: 112.99 },
    paymentMethods: ['card', 'cod', 'cash'], live: true,
  })
  const CUSTOMER = {
    id: 5, firstName: 'Nadia', lastName: 'Rahman', email: 'nadia@example.com', phone: '', group: null, groupId: null, status: 'active', isActive: true,
    addresses: [{ id: 4, firstName: 'Nadia', lastName: 'Rahman', company: '', phone: '', line1: '1 Main St', line2: '', city: 'Austin', state: 'TX', postalCode: '78701', country: 'United States', isDefaultShipping: true, isDefaultBilling: true }],
    recentOrders: [], notes: [], live: true,
  }

  it('sends no method at first, then picks the first one the quote offers', async () => {
    const fetchMock = start(OWNER, '/orders/new?customer=5', {
      'GET /api/admin/settings': { body: { checkout: { allowedCountries: ['United States'], enabledPaymentMethods: ['card'] } } },
      'GET /api/admin/customers/5': { body: CUSTOMER },
      'GET /api/admin/products': { body: { products: [{ id: 81, title: 'Lenovo Yoga 920', price: 100, stock: 40, thumbnail: null, hasVariants: false, minimumOrderQuantity: 1 }], total: 1 } },
      'POST /api/admin/orders/quote': (url, init) => {
        const body = JSON.parse(init.body)
        // Standard is switched off: a request that names it is refused, one that names nothing gets the offered methods.
        if (body.shippingMethod === 'standard') return { status: 422, body: { message: 'The selected shipping method is invalid.', errors: { shippingMethod: ['The selected shipping method is invalid.'] } } }
        return { body: quoteBody([{ id: 'express', label: 'Express', eta: '1–2 days', price: 12.99 }, { id: 'nextDay', label: 'Next day', eta: '1 day', price: 25 }]) }
      },
    })
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Find a product'), 'lenovo')
    await user.click(screen.getAllByRole('button', { name: 'Search' })[0])
    await user.click(within(await screen.findByRole('list', { name: 'Matching products' })).getByRole('button', { name: 'Add Lenovo Yoga 920' }))
    // The quote was asked without a shipping method, and the first offered one is chosen.
    await waitFor(() => expect(screen.getByRole('radio', { name: /Express/ })).toBeChecked(), { timeout: 3000 })
    expect(screen.getByRole('radio', { name: /Next day/ })).not.toBeChecked()
    await waitFor(() => expect(sentBodies(fetchMock, 'POST', '/api/admin/orders/quote').length).toBeGreaterThan(0))
    expect(sentBodies(fetchMock, 'POST', '/api/admin/orders/quote')[0]).not.toHaveProperty('shippingMethod')
    expect(sentBodies(fetchMock, 'POST', '/api/admin/orders/quote').some((body) => body.shippingMethod === 'standard')).toBe(false)
  })

  it('switches when the chosen method stops being offered', async () => {
    start(OWNER, '/orders/new?customer=5', {
      'GET /api/admin/settings': { body: { checkout: { allowedCountries: ['United States'], enabledPaymentMethods: ['card'] } } },
      'GET /api/admin/customers/5': { body: CUSTOMER },
      'GET /api/admin/products': { body: { products: [{ id: 81, title: 'Lenovo Yoga 920', price: 100, stock: 40, thumbnail: null, hasVariants: false, minimumOrderQuantity: 1 }], total: 1 } },
      'POST /api/admin/orders/quote': (url, init) => {
        const body = JSON.parse(init.body)
        const offered = body.shippingMethod === 'nextDay' ? [{ id: 'express', label: 'Express', eta: '', price: 12.99 }] : [{ id: 'standard', label: 'Standard', eta: '', price: 0 }, { id: 'nextDay', label: 'Next day', eta: '', price: 25 }]
        return { body: quoteBody(offered) }
      },
    })
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Find a product'), 'lenovo')
    await user.click(screen.getAllByRole('button', { name: 'Search' })[0])
    await user.click(within(await screen.findByRole('list', { name: 'Matching products' })).getByRole('button', { name: 'Add Lenovo Yoga 920' }))
    await user.click(await screen.findByRole('radio', { name: /Next day/ }, { timeout: 3000 }))
    // The quote for "nextDay" offers only Express: the form follows.
    await waitFor(() => expect(screen.getByRole('radio', { name: /Express/ })).toBeChecked(), { timeout: 3000 })
  })
})
