import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADMIN, mockFetch, withSession } from '../test/mockFetch'
import { renderApp } from '../test/renderApp'
import { setStoreCurrency } from '../utils/format'
import { heldAdvance, orderActions } from '../utils/orders'

/*
 * Phase 29 (docs/backend/PHASE29_CONTRACT.md, builder B), the admin:
 * R48  "Refund this return" loads the order first, so the dialog names the provider that refunds,
 *      shows the gift card / points split, and the order's own currency;
 * R49  Import: stock in the file changes existing products only with "Also update stock levels";
 *      the check lists the stock changes;
 * R41  Invoice on a cash on delivery order whose advance is held for the risk check records the advance;
 * R64  "Mark as delivered" with the cash collected also needs invoices.create (the API refuses it otherwise).
 */
vi.mock('../api/mode', () => ({ LIVE_DATA: true }))

afterEach(() => setStoreCurrency(null))

const SALES = ['orders.view', 'orders.edit', 'invoices.create', 'shipments.create', 'credit_memos.create', 'returns.view', 'returns.manage']
const OWNER = { ...ADMIN, name: 'Store Owner', role: { id: 1, name: 'Owner' }, permissions: [...SALES, 'products.view', 'products.import'] }
const BDT_STORE = { body: { data: { currency: { code: 'BDT', symbol: '৳', decimals: 2 } } } }

const calledWith = (fetchMock, method, path) => fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)

function start(me, route, routes) {
  withSession()
  const fetchMock = mockFetch({ 'GET /api/admin/me': { body: me }, 'GET /api/catalog/store': BDT_STORE, ...routes })
  renderApp(route)
  return fetchMock
}

// ---- R48 ----

const ADDRESS = { firstName: 'Nadia', lastName: 'Rahman', line1: 'House 4', line2: '', city: 'Dhaka', state: 'Dhaka', postalCode: '1216', country: 'Bangladesh' }
const SSL_ORDER = {
  id: 'BN-100001', number: 'BN-100001', currency: 'BDT', status: 'delivered', paymentStatus: 'paid', paymentMethod: 'sslcommerz',
  shippingMethod: { id: 'standard', label: 'Standard', eta: '' }, email: 'nadia@example.com', shippingAddress: ADDRESS, billingAddress: ADDRESS,
  customer: { id: 7, guest: false, firstName: 'Nadia', lastName: 'Rahman', email: 'nadia@example.com' },
  lines: [{ id: 31, sku: 'BEA-1', title: 'Mascara', thumbnail: null, price: 500, quantity: 2, discountedTotal: 1000 }],
  totals: { itemCount: 2, subtotal: 1000, discount: 0, shipping: 60, tax: 0, total: 1060, paid: 1060, refunded: 0 }, items: 2, placedAt: '2026-12-01T09:00:00Z',
  invoices: [{ number: 'INV-100001', amount: 1060, createdAt: '2026-12-01T09:10:00Z', adminName: null }], creditMemos: [], shipments: [{ number: 'SHP-1' }], history: [],
  payment: { provider: 'sslcommerz', reference: '231201ABC', paidAt: '2026-12-01T09:10:00Z', url: null, canPay: false, methodLabel: 'bKash' },
  giftCardPayment: null, rewardPoints: null, live: true,
}
const RMA = {
  number: 'RMA-100001', orderNumber: 'BN-100001', status: 'received', reason: 'Damaged', comment: null, adminNote: null, resolution: null,
  customer: { id: 7, name: 'Nadia Rahman', email: 'nadia@example.com' }, email: 'nadia@example.com',
  items: [{ id: 11, orderItemId: 31, name: 'Mascara', sku: 'BEA-1', variantLabel: null, quantity: 1, condition: 'good' }],
  itemCount: 1, restocked: true, creditMemoNumber: null, allowedTransitions: ['closed'], canRefund: true, createdAt: '2026-12-02T09:00:00Z', live: true,
}
const LIMITS = { items: [{ orderItemId: 31, name: 'Mascara', sku: 'BEA-1', ordered: 2, refunded: 0, refundable: 2, unitRefund: 500 }], shippingRefundable: 60, maxTotal: 1060 }

describe('R48: Refund this return uses the whole order', () => {
  it('an SSLCommerz order: the dialog says SSLCommerz refunds it, not "return the money yourself"', async () => {
    const fetchMock = start(OWNER, '/returns/RMA-100001', {
      'GET /api/admin/returns/RMA-100001': { body: RMA },
      'GET /api/admin/orders/BN-100001': { body: SSL_ORDER },
      'GET /api/admin/orders/BN-100001/refundable': { body: LIMITS },
      'POST /api/admin/orders/BN-100001/credit-memos': { status: 201, body: { creditMemo: { number: 'CM-100009', total: 500, restocked: false, returnNumber: 'RMA-100001', refundStatus: 'success' } } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Refund this return' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Refund return RMA-100001' }))
    expect(await dialog.findByText(/goes back through SSLCommerz/)).toBeInTheDocument()
    expect(dialog.queryByText(/return the money yourself/)).not.toBeInTheDocument()
    await user.click(await dialog.findByRole('button', { name: 'Refund ৳500.00' }))
    expect(await screen.findByText(/SSLCommerz is returning the money to the customer/)).toBeInTheDocument()
    expect(screen.queryByText(/Return the money by the original payment method/)).not.toBeInTheDocument()
    expect(calledWith(fetchMock, 'GET', '/api/admin/orders/BN-100001').length).toBeGreaterThan(0)
  })

  it('shows the gift card and points split', async () => {
    start(OWNER, '/returns/RMA-100001', {
      'GET /api/admin/returns/RMA-100001': { body: RMA },
      'GET /api/admin/orders/BN-100001': { body: { ...SSL_ORDER, giftCardPayment: { last4: 'ABCD', amount: 200 }, rewardPoints: { spent: 1000, amount: 100, earned: 0 } } },
      'GET /api/admin/orders/BN-100001/refundable': { body: { ...LIMITS, giftCardRefundable: 200, rewardPointsRefundable: 100 } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Refund this return' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Refund return RMA-100001' }))
    expect(await dialog.findByText('How the refund is split')).toBeInTheDocument()
    expect(dialog.getByText(/Back to the gift card ending ABCD/)).toBeInTheDocument()
    expect(dialog.getByText(/Back as reward points/)).toBeInTheDocument()
    expect(dialog.getByText('Through SSLCommerz')).toBeInTheDocument()
  })

  it('an old dollar order is shown in dollars in a taka store', async () => {
    start(OWNER, '/returns/RMA-100001', {
      'GET /api/admin/returns/RMA-100001': { body: RMA },
      'GET /api/admin/orders/BN-100001': { body: { ...SSL_ORDER, currency: 'USD', paymentMethod: 'card', payment: { provider: 'stripe', reference: 'pi_1', paidAt: '2026-11-01T09:00:00Z' } } },
      'GET /api/admin/orders/BN-100001/refundable': { body: { ...LIMITS, items: [{ ...LIMITS.items[0], unitRefund: 8.94 }], maxTotal: 17.88 } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Refund this return' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Refund return RMA-100001' }))
    expect(await dialog.findByRole('button', { name: 'Refund $8.94' })).toBeInTheDocument()
    expect(dialog.getByText(/through Stripe/)).toBeInTheDocument()
  })

  it('waits for the order, and shows an error with a retry (never a dialog with half an order)', async () => {
    let fail = true
    let release
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const fetchMock = mockFetch({
      'GET /api/admin/me': { body: OWNER },
      'GET /api/catalog/store': BDT_STORE,
      'GET /api/admin/returns/RMA-100001': { body: RMA },
      'GET /api/admin/orders/BN-100001': () => (fail ? { status: 500, body: { message: 'The order could not be loaded.' } } : { body: SSL_ORDER }),
      'GET /api/admin/orders/BN-100001/refundable': { body: LIMITS },
    })
    // Slow first answer: the button waits.
    const plain = fetchMock.getMockImplementation()
    fetchMock.mockImplementation(async (input, init) => {
      if (new URL(input).pathname === '/api/admin/orders/BN-100001') await pending
      return plain(input, init)
    })
    withSession()
    renderApp('/returns/RMA-100001')
    const user = userEvent.setup()
    const waiting = await screen.findByRole('button', { name: 'Loading the order…' })
    expect(waiting).toBeDisabled()
    release()
    expect(await screen.findByText(/The order could not be loaded/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refund this return' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await user.click(await screen.findByRole('button', { name: 'Refund this return' }))
    expect(await screen.findByRole('dialog', { name: 'Refund return RMA-100001' })).toBeInTheDocument()
  })

  it('staff who can only view the return never load the order', async () => {
    const fetchMock = start({ ...OWNER, permissions: ['returns.view', 'orders.view'] }, '/returns/RMA-100001', { 'GET /api/admin/returns/RMA-100001': { body: RMA } })
    expect(await screen.findByRole('heading', { name: 'Return RMA-100001' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Refund this return|Loading the order/ })).not.toBeInTheDocument()
    expect(calledWith(fetchMock, 'GET', '/api/admin/orders/BN-100001')).toHaveLength(0)
  })
})

// ---- R49 ----

describe('R49: importing keeps today’s stock unless asked', () => {
  const file = () => new File(['sku,name,stock_quantity\nBEA-1,Mascara,20\n'], 'products.csv', { type: 'text/csv' })
  const REPORT = (updateStock, dryRun = true) => ({
    dryRun, rows: 1, created: 0, updated: updateStock ? 1 : 0, unchanged: updateStock ? 0 : 1, errors: [], warnings: [], updateStock,
    stockChanges: [{ row: 2, sku: 'BEA-1', name: 'Mascara', from: 15, to: 20 }],
  })

  it('the box is off by default; the check lists the stock changes and says they are ignored', async () => {
    const fetchMock = start(OWNER, '/import-export', {
      'GET /api/admin/categories': { body: [] },
      'POST /api/admin/products/import': (url) => ({ body: REPORT(url.searchParams.get('updateStock') === 'true') }),
    })
    const user = userEvent.setup()
    const box = await screen.findByRole('checkbox', { name: 'Also update stock levels' })
    expect(box).not.toBeChecked()
    await user.upload(screen.getByLabelText('CSV file'), file())
    await user.click(screen.getByRole('button', { name: /Check file/ }))
    const table = within(await screen.findByRole('table', { name: /Stock changes/ }))
    expect(table.getByRole('row', { name: '2 BEA-1 Mascara 15 20' })).toBeInTheDocument()
    expect(screen.getByText(/Stock in the file is ignored unless you tick “Also update stock levels”/)).toBeInTheDocument()
    const [url] = calledWith(fetchMock, 'POST', '/api/admin/products/import')[0]
    expect(new URL(url).searchParams.get('updateStock')).toBe('false')
    // Nothing else changes: nothing to import.
    expect(screen.queryByRole('button', { name: /Import now/ })).not.toBeInTheDocument()
  })

  it('ticking the box asks for a new check, then imports with the stock', async () => {
    const fetchMock = start(OWNER, '/import-export', {
      'GET /api/admin/categories': { body: [] },
      'POST /api/admin/products/import': (url) => ({ body: REPORT(url.searchParams.get('updateStock') === 'true', url.searchParams.get('dryRun') !== 'false') }),
    })
    const user = userEvent.setup()
    await user.upload(await screen.findByLabelText('CSV file'), file())
    await user.click(screen.getByRole('button', { name: /Check file/ }))
    await screen.findByRole('table', { name: /Stock changes/ })
    await user.click(screen.getByRole('checkbox', { name: 'Also update stock levels' }))
    // The earlier check was without the stock: it is gone.
    expect(screen.queryByRole('table', { name: /Stock changes/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Check file/ }))
    expect(await screen.findByText(/The stock levels below will be set from the file/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Import now/ }))
    expect(await screen.findByText(/Import finished\./)).toBeInTheDocument()
    const sent = calledWith(fetchMock, 'POST', '/api/admin/products/import').map(([url]) => Object.fromEntries(new URL(url).searchParams))
    expect(sent).toEqual([
      { dryRun: 'true', updateStock: 'false' },
      { dryRun: 'true', updateStock: 'true' },
      { dryRun: 'false', updateStock: 'true' },
    ])
  })

  it('an older answer without stock changes shows no stock table', async () => {
    start(OWNER, '/import-export', {
      'GET /api/admin/categories': { body: [] },
      'POST /api/admin/products/import': { body: { dryRun: true, rows: 1, created: 1, updated: 0, unchanged: 0, errors: [] } },
    })
    const user = userEvent.setup()
    await user.upload(await screen.findByLabelText('CSV file'), file())
    await user.click(screen.getByRole('button', { name: /Check file/ }))
    expect(await screen.findByText(/1 to create/)).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /Stock changes/ })).not.toBeInTheDocument()
  })
})

// ---- R41 ----

const HELD_ADVANCE = {
  ...SSL_ORDER, status: 'pending_payment', paymentStatus: 'review', paymentMethod: 'cod', shipments: [], invoices: [],
  lines: [{ id: 31, sku: 'BEA-1', title: 'Mascara', thumbnail: null, price: 5000, quantity: 1, discountedTotal: 5000 }],
  totals: { itemCount: 1, subtotal: 5000, discount: 0, shipping: 120, tax: 0, total: 5120, paid: 0, refunded: 0 },
  payment: { provider: 'sslcommerz', reference: null, paidAt: null, url: null, canPay: false },
  codFee: 0, advanceAmount: 120, advancePaid: 0, codDue: 5000, codCollection: null,
}

describe('R41: approving a held advance records the advance', () => {
  it('knows a held advance', () => {
    expect(heldAdvance(HELD_ADVANCE)).toBe(120)
    expect(heldAdvance({ ...HELD_ADVANCE, advancePaid: 120 })).toBeNull()
    expect(heldAdvance({ ...HELD_ADVANCE, paymentStatus: 'unpaid' })).toBeNull()
    expect(heldAdvance({ ...HELD_ADVANCE, paymentMethod: 'sslcommerz' })).toBeNull()
    expect(heldAdvance({ ...HELD_ADVANCE, advanceAmount: 0 })).toBeNull()
  })

  it('the Invoice dialog shows the advance, not the order total', async () => {
    start(OWNER, '/orders/BN-100001', {
      'GET /api/admin/orders/BN-100001': { body: HELD_ADVANCE },
      'GET /api/admin/couriers': { body: { couriers: [], settings: {} } },
      'POST /api/admin/orders/BN-100001/invoices': { status: 201, body: { invoice: { number: 'INV-100002', amount: 120 } } },
    })
    const user = userEvent.setup()
    expect(await screen.findByText(/Invoice records the advance of ৳120.00/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Invoice' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Invoice order BN-100001' }))
    expect(dialog.getByText(/Records the advance of ৳120.00/)).toBeInTheDocument()
    expect(dialog.getByText(/৳5,000.00 is still collected on delivery/)).toBeInTheDocument()
    expect(dialog.queryByText(/৳5,120.00/)).not.toBeInTheDocument()
    expect(dialog.queryByText(/the order total/)).not.toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Create invoice' }))
    expect(await screen.findByText(/advance of ৳120.00 recorded/)).toBeInTheDocument()
  })

  it('a held full online payment still records the order total', async () => {
    start(OWNER, '/orders/BN-100001', {
      'GET /api/admin/orders/BN-100001': { body: { ...HELD_ADVANCE, paymentMethod: 'sslcommerz', advanceAmount: 0, codDue: 0 } },
      'GET /api/admin/couriers': { body: { couriers: [], settings: {} } },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Invoice' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Invoice order BN-100001' }))
    expect(dialog.getByText(/Records a payment of ৳5,120.00, the order total/)).toBeInTheDocument()
  })
})

// ---- R64 ----

describe('R64: recording cash needs Create invoices', () => {
  const SHIPPED_COD = { ...HELD_ADVANCE, status: 'shipped', paymentStatus: 'partially_paid', advancePaid: 120, shipments: [{ number: 'SHP-1' }], invoices: [{ number: 'INV-1', amount: 120 }] }

  it('hides "Mark as delivered" on a COD order with cash to collect from a role without invoices.create', async () => {
    expect(orderActions(SHIPPED_COD).deliver).toBe(true)
    start({ ...OWNER, permissions: ['orders.view', 'orders.edit'] }, '/orders/BN-100001', { 'GET /api/admin/orders/BN-100001': { body: SHIPPED_COD } })
    expect(await screen.findByRole('heading', { name: 'Order BN-100001' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as delivered' })).not.toBeInTheDocument()
  })

  it('still offers it with invoices.create', async () => {
    start({ ...OWNER, permissions: ['orders.view', 'orders.edit', 'invoices.create'] }, '/orders/BN-100001', { 'GET /api/admin/orders/BN-100001': { body: SHIPPED_COD } })
    expect(await screen.findByRole('button', { name: 'Mark as delivered' })).toBeInTheDocument()
  })

  it('a paid order (nothing to collect) can still be marked delivered with orders.edit alone', async () => {
    start({ ...OWNER, permissions: ['orders.view', 'orders.edit'] }, '/orders/BN-100001', {
      'GET /api/admin/orders/BN-100001': { body: { ...SSL_ORDER, status: 'shipped' } },
    })
    expect(await screen.findByRole('button', { name: 'Mark as delivered' })).toBeInTheDocument()
  })
})
