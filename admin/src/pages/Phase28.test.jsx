import { describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADMIN, mockFetch, withSession } from '../test/mockFetch'
import { renderApp } from '../test/renderApp'
import { ordersCsvUrl } from '../api/admin'
import { adjustmentErrors, giftCardErrors } from '../utils/giftCards'
import { allowedNav } from '../utils/permissions'
import { EMPTY_PRODUCT, parseAmounts, productSchema } from '../utils/productSchema'

/*
 * Phase 28 (docs/backend/PHASE28_CONTRACT.md, builder B), the admin:
 * R16  Orders → Export CSV keeps the Delivery status filter;
 * R18  a staff session that can't be renewed goes to the sign-in page, then back to the same page;
 * R19  "Delivery zones" is in the menu for view-only staff (settings.view; the page has a read-only mode);
 * R27  gift card amounts up to 1,000,000 (product amounts and range, issuing, adjusting).
 */
vi.mock('../api/mode', () => ({ LIVE_DATA: true }))

const calledWith = (fetchMock, method, path) =>
  fetchMock.mock.calls
    .filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url instanceof URL ? url.href : url).pathname === path)
    .map(([url]) => new URL(url instanceof URL ? url.href : url))

const ROWS = [
  { id: 'BN-100002', number: 'BN-100002', customer: 'Rafi Ahmed', guest: true, total: 500, status: 'shipped', paymentStatus: 'unpaid', placedAt: '2026-11-25T09:00:00Z', source: 'storefront', deliveryStatus: 'in_transit', deliveryStatusLabel: 'In transit' },
]
const GRID = {
  'GET /api/admin/orders': { body: { orders: ROWS, total: 1 } },
  'GET /api/admin/delivery-zones': { body: { zones: [] } },
  'GET /api/admin/preferences/orders_grid': { body: { columns: ['order', 'customer', 'status', 'delivery'] } },
  'GET /api/admin/couriers': { body: { couriers: [], settings: {} } },
}

describe('R16: Orders → Export CSV', () => {
  it('the download address carries the delivery status', () => {
    expect(ordersCsvUrl({ status: 'shipped', delivery: 'in_transit' })).toBe('/api/admin/orders/export.csv?status=shipped&delivery=in_transit')
  })

  it('exports with the grid’s Delivery status filter', async () => {
    withSession()
    mockFetch({ 'GET /api/admin/me': { body: ADMIN }, ...GRID })
    renderApp('/orders?delivery=in_transit')
    await screen.findByRole('link', { name: 'BN-100002' })
    const href = new URL(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href'), 'https://admin.example')
    expect(href.pathname).toBe('/api/admin/orders/export.csv')
    expect(href.searchParams.get('delivery')).toBe('in_transit')
  })
})

describe('R18: an expired staff session goes back to sign-in', () => {
  it('opens the sign-in page when renewing fails, then returns to the same page', async () => {
    withSession()
    let signedIn = false
    const fetchMock = mockFetch({
      'GET /api/admin/me': { body: ADMIN },
      ...GRID,
      // The session ended (e.g. a week later): every request 401s and renewing is refused.
      'GET /api/admin/orders': () => (signedIn ? { body: { orders: ROWS, total: 1 } } : { status: 401, body: { message: 'Your session has expired.' } }),
      'POST /api/admin/auth/refresh': { status: 401, body: { message: 'Your session has expired.' } },
      'POST /api/admin/auth/login': () => {
        signedIn = true
        return { body: ADMIN }
      },
    })
    const user = userEvent.setup()
    renderApp('/orders?delivery=in_transit')

    expect(await screen.findByRole('heading', { name: 'BuyNest Admin' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(calledWith(fetchMock, 'POST', '/api/admin/auth/refresh').length).toBeGreaterThan(0)

    await user.type(screen.getByLabelText('Username'), 'emilys')
    await user.type(screen.getByLabelText('Password'), 'emilyspass')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    // Back on the orders grid, with its filter.
    expect(await screen.findByRole('link', { name: 'BN-100002' })).toBeInTheDocument()
    expect(calledWith(fetchMock, 'GET', '/api/admin/orders').at(-1).searchParams.get('delivery')).toBe('in_transit')
  })

  it('a renewal that fails for another reason (server down) keeps the session', async () => {
    withSession()
    mockFetch({
      'GET /api/admin/me': { body: ADMIN },
      ...GRID,
      'GET /api/admin/orders': { status: 401, body: { message: 'Your session has expired.' } },
      'POST /api/admin/auth/refresh': { status: 503, body: { message: 'Down for maintenance.' } },
    })
    renderApp('/orders')
    expect(await screen.findByText('Your session has expired.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument()
  })
})

describe('R19: Delivery zones for view-only staff', () => {
  const labels = (nav) => nav.flatMap((entry) => (entry.heading ? entry.items : [entry])).map((item) => item.label)

  it('is in the menu with settings.view', () => {
    const viewOnly = (key) => ['dashboard.view', 'settings.view'].includes(key)
    expect(labels(allowedNav(viewOnly))).toContain('Delivery zones')
    expect(labels(allowedNav((key) => key === 'dashboard.view'))).not.toContain('Delivery zones')
  })

  it('a view-only admin sees the menu entry and opens the page', async () => {
    withSession()
    mockFetch({
      'GET /api/admin/me': { body: { ...ADMIN, permissions: ['settings.view'] } },
      'GET /api/admin/delivery-zones': { body: { zones: [] } },
    })
    renderApp('/settings/delivery-zones')
    const nav = await screen.findByRole('navigation', { name: /admin/i })
    expect(within(nav).getByRole('link', { name: 'Delivery zones' })).toHaveAttribute('href', '/settings/delivery-zones')
    expect(await screen.findByRole('heading', { name: 'Delivery zones', level: 1 })).toBeInTheDocument()
  })
})

describe('R27: gift card amounts up to 1,000,000', () => {
  const giftCardProduct = (changes) =>
    productSchema.safeParse({ ...EMPTY_PRODUCT, title: 'Gift card', category: 'gift-cards', price: 0, type: 'gift_card', ...changes })

  it('a gift card product takes a ৳11,000 amount and a ৳55,000 maximum', () => {
    expect(parseAmounts('500, 11000')).toEqual([500, 11_000])
    expect(giftCardProduct({ giftCardAmounts: '500, 11000', giftCardMinAmount: '500', giftCardMaxAmount: '55000' }).success).toBe(true)
    expect(giftCardProduct({ giftCardAmounts: '1000000', giftCardMinAmount: '1', giftCardMaxAmount: '1000000' }).success).toBe(true)
  })

  it('refuses more than 1,000,000, and says so', () => {
    expect(parseAmounts('1000000.01')).toBeNull()
    const result = giftCardProduct({ giftCardAmounts: '1000000.01', giftCardMinAmount: '1000000.01', giftCardMaxAmount: '1000001' })
    expect(result.success).toBe(false)
    const messages = Object.fromEntries(result.error.issues.map((issue) => [issue.path[0], issue.message]))
    expect(messages.giftCardAmounts).toBe('List amounts from 1 to 1,000,000 separated by commas, like 25, 50, 100.')
    expect(messages.giftCardMinAmount).toBe('Enter an amount from 1 to 1,000,000, with at most 2 decimals.')
    expect(messages.giftCardMaxAmount).toBe('Enter an amount from 1 to 1,000,000, with at most 2 decimals.')
  })

  it('staff can issue a ৳15,000 card and adjust a balance by −12,000', () => {
    const card = (amount) => ({ amount, recipientName: '', recipientEmail: '', message: '', expiresAt: '' })
    expect(giftCardErrors(card('15000'), { sendEmail: false })).toEqual({})
    expect(giftCardErrors(card('1000000'), { sendEmail: false })).toEqual({})
    expect(giftCardErrors(card('1000000.01'), { sendEmail: false }).amount).toEqual(['Enter an amount from 1.00 to 1,000,000.00, with at most 2 decimals.'])
    expect(adjustmentErrors({ amount: '-12000', note: 'Returned order' }, 15_000, 'BDT')).toEqual({})
    expect(adjustmentErrors({ amount: '20000', note: 'Top up' }, 0, 'BDT')).toEqual({})
    expect(adjustmentErrors({ amount: '1000000.01', note: 'Too much' }, 0, 'BDT').amount).toBeDefined()
  })
})
