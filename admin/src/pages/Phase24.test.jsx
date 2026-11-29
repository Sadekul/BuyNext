import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADMIN, mockFetch, withSession } from '../test/mockFetch'
import { renderApp } from '../test/renderApp'

/*
 * Phase 24 (docs/backend/PHASE24_CONTRACT.md §3): customers edit their
 * reviews. Catalog → Reviews shows an "Edited" badge on an edited review (the
 * date in its tooltip and in screen-reader text) and the Changes filter
 * "Edited by the customer" (?edited=1 on the page, edited=true to the service).
 */

vi.mock('../api/mode', () => ({ LIVE_DATA: true }))

const OWNER = { ...ADMIN, name: 'Store Owner', role: { id: 1, name: 'Owner' }, permissions: ['products.view', 'reviews.view', 'reviews.moderate'] }

// Midday, so the date is the same in every time zone the tests run in.
const EDITED = {
  id: 41,
  productId: 4,
  productName: 'Saree',
  authorName: 'Nadia R.',
  rating: 5,
  title: 'Even better',
  comment: 'Changed my mind after a wash.',
  status: 'pending',
  verifiedPurchase: true,
  createdAt: '2026-11-28T12:00:00Z',
  editedAt: '2026-11-29T12:00:00Z',
  photos: [],
}
const PLAIN = { id: 42, productId: 4, productName: 'Saree', authorName: 'Ben', rating: 4, title: '', comment: 'Never changed.', status: 'approved', createdAt: '2026-11-28T12:00:00Z', editedAt: null, photos: [] }

function reviewsApi() {
  withSession()
  return mockFetch({
    'GET /api/admin/me': { body: OWNER },
    'GET /api/admin/reviews': (url) => {
      const onlyEdited = new URL(url).searchParams.get('edited') === 'true'
      const reviews = onlyEdited ? [EDITED] : [EDITED, PLAIN]
      return { body: { reviews, total: reviews.length, counts: { pending: 1, approved: 1, rejected: 0 }, live: true } }
    },
    'PATCH /api/admin/reviews/41': () => ({ body: { review: { ...EDITED, status: 'approved' }, live: true } }),
  })
}
const calledWith = (fetchMock, method, path) => fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)
const lastList = (fetchMock) => new URL(calledWith(fetchMock, 'GET', '/api/admin/reviews').at(-1)[0]).searchParams
const rowOf = (text) => screen.getByText(text).closest('tr')

describe('edited reviews on Catalog → Reviews', () => {
  it('shows "Edited" with the date on an edited review only', async () => {
    reviewsApi()
    renderApp('/reviews')
    await screen.findByText('Changed my mind after a wash.')
    const edited = within(rowOf('Changed my mind after a wash.'))
    const badge = edited.getByTitle('Edited by the customer on Nov 29, 2026')
    expect(badge).toHaveTextContent('Edited by the customer on Nov 29, 2026')
    expect(within(badge).getByText('Edited')).toBeVisible()
    expect(within(badge).getByText('Edited by the customer on Nov 29, 2026')).toHaveClass('visually-hidden')
    // The written date is unchanged.
    expect(edited.getByText('Nov 28, 2026')).toBeInTheDocument()

    const plain = within(rowOf('Never changed.'))
    expect(plain.queryByText('Edited')).not.toBeInTheDocument()
    expect(plain.queryByTitle(/Edited by the customer/)).not.toBeInTheDocument()
  })

  it('filters by Changes → "Edited by the customer" and back', async () => {
    const fetchMock = reviewsApi()
    renderApp('/reviews')
    const user = userEvent.setup()
    await screen.findByText('Never changed.')
    expect(lastList(fetchMock).has('edited')).toBe(false)

    const select = screen.getByRole('combobox', { name: 'Changes' })
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Any', 'Edited by the customer'])
    await user.selectOptions(select, 'Edited by the customer')
    await waitFor(() => expect(lastList(fetchMock).get('edited')).toBe('true'))
    await waitFor(() => expect(screen.queryByText('Never changed.')).not.toBeInTheDocument())
    expect(screen.getByText('1 matching reviews')).toBeInTheDocument()
    expect(screen.getByText('Changed my mind after a wash.')).toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Changes' }), 'Any')
    await waitFor(() => expect(lastList(fetchMock).has('edited')).toBe(false))
    expect(await screen.findByText('Never changed.')).toBeInTheDocument()
  })

  it('opens with the filter from the address (?edited=1) and keeps it with other filters', async () => {
    const fetchMock = reviewsApi()
    renderApp('/reviews?edited=1&status=pending')
    await screen.findByText('Changed my mind after a wash.')
    expect(screen.getByRole('combobox', { name: 'Changes' })).toHaveValue('1')
    expect(lastList(fetchMock).get('edited')).toBe('true')
    expect(lastList(fetchMock).get('status')).toBe('pending')
  })

  it('approving an edited review keeps its badge', async () => {
    const fetchMock = reviewsApi()
    renderApp('/reviews')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Approve the review by Nadia R.' }))
    expect(await screen.findByText('The review by Nadia R. was approved.')).toBeInTheDocument()
    expect(JSON.parse(calledWith(fetchMock, 'PATCH', '/api/admin/reviews/41').at(-1)[1].body)).toEqual({ status: 'approved' })
    expect(screen.getByTitle('Edited by the customer on Nov 29, 2026')).toBeInTheDocument()
  })
})
