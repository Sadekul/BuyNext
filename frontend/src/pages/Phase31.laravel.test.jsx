import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useQueryClient } from '@tanstack/react-query'
import CheckoutPage from './CheckoutPage'
import TrackOrderPage from './TrackOrderPage'
import { useAuth } from '../hooks/useAuth'
import { renderWithProviders } from '../test/renderWithProviders'
import { mockFetch } from '../test/mockFetch'
import { switchToBangla } from '../test/i18n'
import { STORAGE_KEYS } from '../constants/storageKeys'

/*
 * Phase 31 (docs/backend/PHASE31_CONTRACT.md, builder B), the storefront pages:
 * R31 signing in or out drops every cached cart price check;
 * R33 checkout never shows the made-up support email (a link to the Contact page instead);
 * R34 Track order: a new search clears the order a guest cancelled before.
 */
vi.mock('../constants/shop', () => ({ REAL_SHOP: true }))
vi.mock('../constants/accounts', () => ({ ACCOUNTS_BACKEND: 'laravel', REAL_ACCOUNTS: true, DEMO_ACCOUNT: null }))

const ITEM = { productId: 1, title: 'Mascara', brand: 'Essence', category: 'beauty', thumbnail: 't.webp', price: 10, discountPercentage: 0, stock: 99, minimumOrderQuantity: 1, availabilityStatus: 'In Stock', quantity: 1 }
const CATALOG = { 'GET /products': { body: { products: [{ ...ITEM, id: 1 }], total: 1, skip: 0, limit: 1 } } }
const store = (extra = {}) => ({
  data: {
    store_name: 'BuyNest',
    shipping_methods: [{ id: 'standard', label: 'Standard', eta: '3–5 business days', price: '5.00' }],
    allowed_countries: ['United States'],
    payment_methods: ['cod'],
    guest_checkout: true,
    ...extra,
  },
})
const seedCart = () => window.localStorage.setItem(STORAGE_KEYS.cart, JSON.stringify({ items: [ITEM], couponCode: null }))

describe('R33: checkout never shows a made-up support email', () => {
  it('a store without a support email: wording without an address, and a link to the Contact page', async () => {
    seedCart()
    mockFetch({ ...CATALOG, 'GET /api/catalog/store': { body: store({ payment_methods: [] }) } })
    renderWithProviders(<CheckoutPage />, { route: '/checkout', path: '/checkout' })
    expect(await screen.findByText('Checkout is unavailable right now')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/buynest\.example|@/)
    expect(screen.getByRole('link', { name: 'Contact page' })).toHaveAttribute('href', '/pages/contact')
  })

  it('a store with its own support email still shows it', async () => {
    seedCart()
    mockFetch({ ...CATALOG, 'GET /api/catalog/store': { body: store({ payment_methods: [], support_email: 'help@buynest.com.bd' }) } })
    renderWithProviders(<CheckoutPage />, { route: '/checkout', path: '/checkout' })
    expect(await screen.findByText(/help@buynest\.com\.bd/)).toBeInTheDocument()
  })

  it('is in Bangla too', async () => {
    seedCart()
    mockFetch({ ...CATALOG, 'GET /api/catalog/store': { body: store({ payment_methods: [] }) } })
    renderWithProviders(<CheckoutPage />, { route: '/checkout', path: '/checkout' })
    await switchToBangla()
    expect(await screen.findByRole('link', { name: 'যোগাযোগ পাতা' })).toBeInTheDocument()
  })
})

describe('R34: Track order after a cancel', () => {
  const ADDRESS = { firstName: 'G', lastName: 'U', line1: '1 Road', line2: '', city: 'Town', state: 'ST', postalCode: '1', country: 'US' }
  const ORDER = {
    number: 'BN-100045', status: 'processing', paymentStatus: 'unpaid', paymentMethod: 'cod', shippingMethod: { id: 'standard', label: 'Standard', eta: '3–5 business days' },
    email: 'guest@example.com', phone: '+1 555 0100', couponCode: null, items: [], totals: { itemCount: 0, subtotal: 10, discount: 0, shipping: 0, tax: 0, total: 10 },
    shippingAddress: ADDRESS, billingAddress: ADDRESS, placedAt: '2026-11-17T09:00:00Z', history: [], shipments: [], invoices: [], creditMemos: [], canCancel: true,
  }

  it('a failed second search shows only the error, not the cancelled order', async () => {
    let lookups = 0
    mockFetch({
      'POST /api/shop/orders/lookup': () => (++lookups === 1 ? { body: ORDER } : { status: 404, body: { message: 'We could not find that order.' } }),
      'POST /api/shop/orders/BN-100045/cancel': { body: { ...ORDER, status: 'cancelled', canCancel: false } },
    })
    const user = userEvent.setup()
    renderWithProviders(<TrackOrderPage />)
    await user.type(screen.getByLabelText('Order number'), 'BN-100045')
    await user.type(screen.getByLabelText('Email'), 'guest@example.com')
    await user.click(screen.getByRole('button', { name: 'Find my order' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }))
    await user.click(screen.getByRole('button', { name: 'Yes, cancel it' }))
    expect((await screen.findAllByText(/was cancelled/)).length).toBeGreaterThan(0)

    await user.clear(screen.getByLabelText('Order number'))
    await user.type(screen.getByLabelText('Order number'), 'BN-100999')
    await user.click(screen.getByRole('button', { name: 'Find my order' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not find that order.')
    expect(screen.queryByRole('heading', { name: 'Order BN-100045' })).not.toBeInTheDocument()
  })
})

describe('R31: signing in or out drops every cached cart price check', () => {
  function Probe() {
    const { status, logout, login } = useAuth()
    const queryClient = useQueryClient()
    return (
      <>
        <p>status: {status}</p>
        <button type="button" onClick={() => queryClient.setQueryData(['cart-pricing', ['1x1'], 'guest'], { pricedFor: 'guest' })}>
          Seed
        </button>
        <button type="button" onClick={logout}>
          Sign out
        </button>
        <button type="button" onClick={() => login({ email: 'e@example.com', password: 'x' })}>
          Sign in
        </button>
        <p>entries: {queryClient.getQueryCache().findAll({ queryKey: ['cart-pricing'] }).length}</p>
      </>
    )
  }

  it('sign-out removes the cart-pricing entries', async () => {
    document.cookie = 'buynest_session=session; Path=/'
    window.localStorage.setItem(STORAGE_KEYS.profile, JSON.stringify({ user: { id: 1, firstName: 'Emily' }, remember: false }))
    mockFetch({ 'GET /api/auth/me': { body: { id: 1, firstName: 'Emily' } }, 'POST /api/auth/logout': { body: { ok: true } } })
    const user = userEvent.setup()
    const { queryClient } = renderWithProviders(<Probe />)
    await screen.findByText('status: authenticated')
    queryClient.setQueryData(['cart-pricing', ['1x1'], 'user:1'], { pricedFor: 'customer' })
    expect(queryClient.getQueryCache().findAll({ queryKey: ['cart-pricing'] })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByText('status: anonymous')
    await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: ['cart-pricing'] })).toHaveLength(0))
  })

  it('signing in removes the guest\'s cart-pricing entries', async () => {
    mockFetch({ 'POST /api/auth/login': { body: { id: 1, firstName: 'Emily' } } })
    const user = userEvent.setup()
    const { queryClient } = renderWithProviders(<Probe />)
    await screen.findByText('status: anonymous')
    queryClient.setQueryData(['cart-pricing', ['1x1'], 'guest'], { pricedFor: 'guest' })
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('status: authenticated')
    expect(queryClient.getQueryCache().findAll({ queryKey: ['cart-pricing'] })).toHaveLength(0)
  })
})

// Found by the phase 31 browser run: the currency picker put the stand-in settings' dollars back over the
// remembered currency while the store settings were still loading, so the first paint was in $ again.
describe('R30: the currency picker keeps the remembered currency until the settings arrive', () => {
  it('a taka store stays in taka while the settings load, then the settings win', async () => {
    const { default: CurrencyPicker } = await import('../components/layout/CurrencyPicker')
    const { getStoreCurrency, resetDisplayCurrencyForTests, setStoreCurrency } = await import('../utils/displayCurrency')
    setStoreCurrency({ code: 'BDT', symbol: '৳', decimals: 2 }) // as remembered from the last visit
    mockFetch({ ...CATALOG, 'GET /api/catalog/store': { delay: 300, body: store({ currency: { code: 'USD', symbol: '$', decimals: 2 } }) } })
    renderWithProviders(<CurrencyPicker />)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(getStoreCurrency().code).toBe('BDT')
    await waitFor(() => expect(getStoreCurrency().code).toBe('USD'))
    resetDisplayCurrencyForTests()
  })
})
