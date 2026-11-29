import { describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADMIN, mockFetch, withSession } from '../test/mockFetch'
import { renderApp } from '../test/renderApp'
import { onlyAdvancePaid, orderActions } from '../utils/orders'

/*
 * Phase 27 (docs/backend/PHASE27_CONTRACT.md), R6: a cash on delivery order
 * whose advance was paid online, then refunded, can be cancelled (the gift
 * card and points it used come back). The order page follows the API's
 * canCancel; before the refund it says to refund the advance first.
 */
vi.mock('../api/mode', () => ({ LIVE_DATA: true }))

const sentTo = (fetchMock, method, path) => {
  const call = fetchMock.mock.calls.findLast(([url, init]) => (init?.method ?? 'GET') === method && new URL(url instanceof URL ? url.href : url).pathname === path)
  return call && (typeof call[1].body === 'string' ? JSON.parse(call[1].body) : call[1].body)
}

const ADDRESS = { firstName: 'Nadia', lastName: 'Rahman', line1: 'House 4', line2: '', city: 'Dhaka', state: 'Dhaka', postalCode: '1216', country: 'Bangladesh' }
const ADVANCE_PAID = {
  id: 'BN-100001', number: 'BN-100001', currency: 'BDT', status: 'processing', paymentStatus: 'partially_paid', paymentMethod: 'cod',
  shippingMethod: { id: 'standard', label: 'Standard', eta: '' }, email: 'nadia@example.com', phone: '+8801712345678',
  shippingAddress: ADDRESS, billingAddress: ADDRESS, couponCode: null,
  customer: { id: 7, guest: false, firstName: 'Nadia', lastName: 'Rahman', email: 'nadia@example.com' },
  lines: [{ id: 1, sku: 'LAMP-1', title: 'Desk Lamp', thumbnail: null, price: 1000, quantity: 1, discountedTotal: 1000 }],
  totals: { itemCount: 1, subtotal: 1000, discount: 0, shipping: 100, tax: 0, total: 1120, paid: 120, refunded: 0 }, items: 1, placedAt: '2026-11-29T09:00:00Z',
  invoices: [{ number: 'INV-100001', amount: 120, createdAt: '2026-11-29T09:10:00Z', adminName: null }], creditMemos: [], shipments: [],
  history: [], payment: { provider: 'sslcommerz', paidAt: '2026-11-29T09:10:00Z', url: null, canPay: false },
  giftCardPayment: { last4: 'ABCD', amount: 500 }, codFee: 20, advanceAmount: 120, advancePaid: 120, codDue: 400, codCollection: null,
  canCancel: false, live: true,
}
const REFUNDED = {
  ...ADVANCE_PAID, paymentStatus: 'refunded', canCancel: true, totals: { ...ADVANCE_PAID.totals, refunded: 120 },
  creditMemos: [{ number: 'CM-100001', total: 120, createdAt: '2026-11-29T11:00:00Z', items: [] }],
}

describe('R6: the Cancel order rule', () => {
  it('follows the API when it says, else the old rule', () => {
    expect(orderActions(ADVANCE_PAID).cancel).toBe(false)
    expect(orderActions(REFUNDED).cancel).toBe(true)
    // A shipped order whose refused parcel came back.
    expect(orderActions({ ...REFUNDED, status: 'shipped', shipments: [{ number: 'SHP-1' }] }).cancel).toBe(true)
    // An older API without canCancel: processing and not invoiced.
    const { canCancel, ...old } = ADVANCE_PAID
    expect(canCancel).toBe(false)
    expect(orderActions(old).cancel).toBe(false)
    expect(orderActions({ ...old, invoices: [], paymentStatus: 'unpaid' }).cancel).toBe(true)
    expect(onlyAdvancePaid(ADVANCE_PAID)).toBe(true)
    expect(onlyAdvancePaid({ ...ADVANCE_PAID, codCollection: { amount: 400 } })).toBe(false)
    expect(onlyAdvancePaid({ ...ADVANCE_PAID, paymentMethod: 'sslcommerz' })).toBe(false)
  })

  it('says to refund the advance first, then offers Cancel order once it is refunded', async () => {
    withSession()
    let order = ADVANCE_PAID
    const fetchMock = mockFetch({
      'GET /api/admin/me': { body: ADMIN },
      'GET /api/catalog/store': { body: { data: {} } },
      'GET /api/admin/orders/BN-100001': () => ({ body: order }),
      'PATCH /api/admin/orders/BN-100001': { body: { ...REFUNDED, status: 'cancelled', canCancel: false } },
    })
    const user = userEvent.setup()
    const { unmount } = renderApp('/orders/BN-100001')
    expect(await screen.findByText('Refund the advance first, then cancel the order.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel order' })).not.toBeInTheDocument()
    unmount()

    order = REFUNDED
    renderApp('/orders/BN-100001')
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Cancel order BN-100001?' }))
    await user.click(dialog.getByRole('button', { name: 'Cancel order' }))
    expect(await screen.findByText(/cancelled/i, { selector: '[role="status"], .notice, p' })).toBeInTheDocument()
    expect(sentTo(fetchMock, 'PATCH', '/api/admin/orders/BN-100001')).toMatchObject({ status: 'cancelled' })
  })
})
