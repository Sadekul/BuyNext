import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import CartPage from './CartPage'
import CheckoutPage from './CheckoutPage'
import InvoicePage from './InvoicePage'
import Footer from '../components/layout/Footer'
import { renderWithProviders } from '../test/renderWithProviders'
import { mockFetch } from '../test/mockFetch'
import { STORAGE_KEYS } from '../constants/storageKeys'

/*
 * Phase 28 (docs/backend/PHASE28_CONTRACT.md, builder B), the storefront:
 * R10  a signed-in customer whose access token expired (an hour with the tab open) gets their own
 *      prices: the pricing request renews the session and asks again (authorizedRequest), and
 *      the saved-cart bookkeeping only counts carts priced for the customer (pricedFor);
 * R25  the printed invoice shows the store's own support phone and email (store settings),
 *      never the made-up placeholder.
 */
vi.mock('../constants/shop', () => ({ REAL_SHOP: true }))
vi.mock('../constants/accounts', () => ({ ACCOUNTS_BACKEND: 'laravel', REAL_ACCOUNTS: true, DEMO_ACCOUNT: null }))

const SLOW = { timeout: 5000 }
const NADIA = { id: 5, firstName: 'Nadia', lastName: 'Rahman', email: 'nadia@example.com', role: 'customer' }
const ITEM = { productId: 1, title: 'Mascara', brand: 'Essence', category: 'beauty', thumbnail: 't.webp', price: 10, discountPercentage: 0, stock: 99, minimumOrderQuantity: 1, availabilityStatus: 'In Stock', quantity: 3 }
const CATALOG = { 'GET /products': { body: { products: [{ ...ITEM, id: 1 }], total: 1, skip: 0, limit: 1 } } }
const STORE = {
  data: {
    store_name: 'BuyNest',
    support_email: 'help@buynest.com.bd',
    support_phone: '+880 1711-000000',
    shipping_methods: [{ id: 'standard', label: 'Standard', eta: '3–5 business days', price: '5.00' }],
    allowed_countries: ['United States'],
    payment_methods: ['cod'],
    guest_checkout: true,
    tax_enabled: false,
  },
}
const priced = (pricedFor, salePrice) => ({
  lines: [{ productId: 1, sku: 'BEA-1', title: 'Mascara', thumbnail: 't.webp', price: 10, discountPercentage: 0, salePrice, quantity: 3, lineTotal: salePrice * 3, stock: 99, minimumOrderQuantity: 1, available: true }],
  problems: [],
  coupon: null,
  couponError: null,
  shippingOptions: [{ id: 'standard', label: 'Standard', eta: '3–5 business days', price: 5 }],
  totals: { itemCount: 3, subtotal: salePrice * 3, discount: 0, shipping: 5, tax: 0, total: salePrice * 3 + 5 },
  pricedFor,
})
// The customer's group price ($8) vs a guest's ($9, a catalog price rule; the browser's own estimate is $10).
const CUSTOMER_CART = priced('customer', 8)
const GUEST_CART = priced('guest', 9)

const calls = (fetchMock, method, path) => fetchMock.mock.calls.filter(([url, init]) => new URL(url).pathname === path && (init?.method ?? 'GET').toUpperCase() === method)
const accountCartKey = `${STORAGE_KEYS.cart}.user-5`
const baselineKey = `${STORAGE_KEYS.cartSync}.user-5`
const readStore = (key) => JSON.parse(window.localStorage.getItem(key) ?? 'null')

/** Nadia is signed in (the hint cookie and her cached profile); her saved cart was already restored this session. */
function signedIn() {
  document.cookie = 'buynest_session=session; Path=/'
  window.localStorage.setItem(STORAGE_KEYS.profile, JSON.stringify({ user: { id: 5, firstName: 'Nadia' }, remember: false }))
  window.localStorage.setItem(accountCartKey, JSON.stringify({ items: [ITEM], couponCode: null }))
  window.sessionStorage.setItem('buynest.cartRestored.5', '1')
}

/** The access token has expired: the first pricing request is refused (401), the refresh token still works. */
function expiredAccessToken(extra = {}) {
  let renewed = false
  return mockFetch({
    ...CATALOG,
    'GET /api/catalog/store': { body: STORE },
    'GET /api/auth/me': { body: NADIA },
    'POST /api/auth/refresh': () => {
      renewed = true
      return { body: { ok: true } }
    },
    'POST /api/shop/cart/validate': () => (renewed ? { body: CUSTOMER_CART } : { status: 401, body: { message: 'Your session has expired.' } }),
    ...extra,
  })
}

describe('R10: an expired access token never turns the customer into a guest', () => {
  it('the cart page renews the session and shows the customer’s prices', async () => {
    signedIn()
    const fetchMock = expiredAccessToken()
    renderWithProviders(<CartPage />)
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/shop/cart/validate')).toHaveLength(2), SLOW)
    expect(calls(fetchMock, 'POST', '/api/auth/refresh')).toHaveLength(1)
    // $8 × 3 + $5 delivery: the group price, not a guest's $32.00.
    expect((await screen.findAllByText('$29.00', {}, SLOW)).length).toBeGreaterThan(0)
    expect(screen.queryByText('$32.00')).not.toBeInTheDocument()
    // Priced (and saved) for the customer: the bookkeeping records it.
    await waitFor(() => expect(readStore(baselineKey)).toEqual({ 1: 3 }), SLOW)
  })

  it('checkout prices with the renewed session too, so Place order shows the customer’s total', async () => {
    signedIn()
    const fetchMock = expiredAccessToken({
      'GET /api/shop/me/addresses': { body: { addresses: [] } },
      'GET /api/shop/me/rewards': { body: { balance: 0 } },
    })
    renderWithProviders(<CheckoutPage />, { route: '/checkout', path: '/checkout' })
    expect(await screen.findByRole('button', { name: 'Place order · $29.00' }, SLOW)).toBeInTheDocument()
    expect(calls(fetchMock, 'POST', '/api/auth/refresh')).toHaveLength(1)
  })

  it('a cart priced as a guest while signed in is not recorded as saved on the server', async () => {
    signedIn()
    window.localStorage.setItem(baselineKey, JSON.stringify({ 1: 1 }))
    mockFetch({ ...CATALOG, 'GET /api/catalog/store': { body: STORE }, 'GET /api/auth/me': { body: NADIA }, 'POST /api/shop/cart/validate': { body: GUEST_CART } })
    renderWithProviders(<CartPage />)
    expect((await screen.findAllByText('$32.00', {}, SLOW)).length).toBeGreaterThan(0)
    expect(readStore(baselineKey)).toEqual({ 1: 1 })
  })

  it('a guest is priced once, as a guest, without any renewal', async () => {
    window.localStorage.setItem(STORAGE_KEYS.cart, JSON.stringify({ items: [ITEM], couponCode: null }))
    const fetchMock = mockFetch({ ...CATALOG, 'GET /api/catalog/store': { body: STORE }, 'POST /api/shop/cart/validate': { body: GUEST_CART } })
    renderWithProviders(<CartPage />)
    expect((await screen.findAllByText('$32.00', {}, SLOW)).length).toBeGreaterThan(0)
    expect(calls(fetchMock, 'POST', '/api/shop/cart/validate')).toHaveLength(1)
    expect(calls(fetchMock, 'POST', '/api/auth/refresh')).toHaveLength(0)
  })
})

describe('R25: the store’s own contact details', () => {
  const ADDRESS = { firstName: 'Nadia', lastName: 'Rahman', line1: 'House 4', line2: '', city: 'Dhaka', state: 'Dhaka', postalCode: '1216', country: 'United States' }
  const INVOICE = {
    number: 'INV-100001', orderNumber: 'BN-100001', amount: 29, createdAt: '2026-11-29T10:00:00Z', billingAddress: ADDRESS,
    items: [{ productId: 1, sku: 'BEA-1', title: 'Mascara', thumbnail: 't.webp', price: 10, discountPercentage: 0, salePrice: 8, quantity: 3, lineTotal: 24 }],
    totals: { itemCount: 3, subtotal: 24, discount: 0, shipping: 5, tax: 0, total: 29 },
  }
  const invoicePage = () => renderWithProviders(<InvoicePage />, { route: '/account/orders/BN-100001/invoices/INV-100001', path: '/account/orders/:orderId/invoices/:invoiceNumber' })

  it('the printed invoice shows the support phone and email from the store settings', async () => {
    signedIn()
    mockFetch({ ...CATALOG, 'GET /api/catalog/store': { body: STORE }, 'GET /api/auth/me': { body: NADIA }, 'GET /api/shop/orders/BN-100001/invoices/INV-100001': { body: INVOICE } })
    invoicePage()
    expect(await screen.findByText('+880 1711-000000', { exact: false }, SLOW)).toBeInTheDocument()
    expect(screen.getAllByText(/help@buynest\.com\.bd/).length).toBeGreaterThan(0)
    expect(screen.queryByText(/555/)).not.toBeInTheDocument()
    expect(screen.queryByText(/buynest\.example\.com/)).not.toBeInTheDocument()
  })

  it('a store without a support phone prints none (never the placeholder)', async () => {
    signedIn()
    mockFetch({
      ...CATALOG,
      'GET /api/catalog/store': { body: { data: { ...STORE.data, support_phone: null } } },
      'GET /api/auth/me': { body: NADIA },
      'GET /api/shop/orders/BN-100001/invoices/INV-100001': { body: INVOICE },
    })
    invoicePage()
    expect(await screen.findByRole('heading', { name: 'Invoice INV-100001' }, SLOW)).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByText(/help@buynest\.com\.bd/).length).toBeGreaterThan(0), SLOW)
    expect(screen.queryByText(/555/)).not.toBeInTheDocument()
  })

  it('the footer leaves out a phone the store does not have', async () => {
    mockFetch({ 'GET /api/catalog/store': { body: { data: { ...STORE.data, support_phone: null } } } })
    renderWithProviders(<Footer />)
    expect(await screen.findByRole('link', { name: 'help@buynest.com.bd' }, SLOW)).toBeInTheDocument()
    expect(screen.queryByText(/555/)).not.toBeInTheDocument()
  })
})
