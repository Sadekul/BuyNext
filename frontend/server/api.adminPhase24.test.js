// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'
import { adminReview } from './shop/adminCatalog.js'

/*
 * Phase 24 admin routes (docs/backend/PHASE24_CONTRACT.md §3): a review's
 * `edited_at` (when its author last edited it) reaches the admin as
 * `editedAt`, in the list and in every answer that carries a review, and the
 * list filter `edited` goes to the API as `edited=1`. Laravel is faked with
 * the snake_case shapes of §1. A field missing from an allow-list was lost
 * before (phase 17), so each one has a test.
 */

const SITE = 'https://shop.example'
const ME = { id: 1, name: 'Store Owner', email: 'admin@buynest.test', role: { id: 1, name: 'Owner' }, permissions: ['reviews.view', 'reviews.moderate'] }

function fakeLaravel(routes) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const { pathname, search } = new URL(url)
    const entry = { method: init.method ?? 'GET', path: pathname, search, headers: init.headers ?? {}, body: init.body }
    calls.push(entry)
    const key = `${entry.method} ${pathname}`
    const found = key === 'GET /api/admin/v1/me' ? { body: { data: ME } } : routes[key]
    const route = typeof found === 'function' ? found(entry) : (found ?? { status: 404, body: { message: 'Not found' } })
    return new Response(route.status === 204 ? null : JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}

function admin(action, { method = 'GET', body, cookie = 'buynest_admin_at=9|ADMIN' } = {}) {
  return handleApiRequest(
    new Request(`${SITE}/api/admin/${action}`, {
      method,
      headers: { 'Sec-Fetch-Site': 'same-origin', ...(cookie && { Cookie: cookie }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  )
}
const toApi = (calls) => calls.filter((entry) => entry.path !== '/api/admin/v1/me')
const query = (entry) => Object.fromEntries(new URLSearchParams(entry.search))

beforeEach(() => {
  vi.stubEnv('VITE_ACCOUNTS_BACKEND', 'laravel')
  vi.stubEnv('VITE_API_PROVIDER', 'laravel')
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const EDITED = '2026-11-29T09:15:00+00:00'
const REVIEW = {
  id: 41,
  product: { id: 4, name: 'Saree', sku: 'SAR-1' },
  author_name: 'Nadia R.',
  rating: 5,
  title: 'Even better',
  comment: 'Changed my mind after a wash.',
  status: 'pending',
  verified_purchase: true,
  created_at: '2026-11-28T10:00:00+00:00',
  updated_at: EDITED,
  edited_at: EDITED,
  photos: [],
}

describe('editedAt in the review list', () => {
  it('passes edited_at through as editedAt, and null when never edited or missing', async () => {
    fakeLaravel({
      'GET /api/admin/v1/reviews': { body: { data: [REVIEW, { ...REVIEW, id: 42, edited_at: null }, { ...REVIEW, id: 43, edited_at: undefined }], meta: { total: 3 } } },
    })
    const list = await (await admin('reviews')).json()
    expect(list.reviews.map((review) => [review.id, review.editedAt])).toEqual([
      [41, EDITED],
      [42, null],
      [43, null],
    ])
    expect(list.reviews[0]).not.toHaveProperty('edited_at')
  })

  it('keeps only a non-empty string', () => {
    for (const value of [123, true, {}, [], '']) expect(adminReview({ id: 1, edited_at: value }).editedAt).toBeNull()
    expect(adminReview({ id: 1, edited_at: EDITED }).editedAt).toBe(EDITED)
  })
})

describe('the "edited" filter', () => {
  it('sends edited=1 for true or 1, and nothing otherwise', async () => {
    const calls = fakeLaravel({ 'GET /api/admin/v1/reviews': { body: { data: [REVIEW], meta: { total: 1 } } } })
    await admin('reviews?edited=true&status=pending')
    expect(query(toApi(calls).at(-1))).toEqual({ page: '1', per_page: '20', status: 'pending', edited: '1' })
    await admin('reviews?edited=1&hasPhotos=1')
    expect(query(toApi(calls).at(-1))).toEqual({ page: '1', per_page: '20', has_photos: '1', edited: '1' })
    for (const value of ['0', 'false', 'yes', '', '1; DROP']) {
      await admin(`reviews?edited=${encodeURIComponent(value)}`)
      expect(query(toApi(calls).at(-1))).toEqual({ page: '1', per_page: '20' })
    }
  })
})

describe('editedAt in the answers that carry one review', () => {
  it('approving keeps editedAt', async () => {
    fakeLaravel({ 'PATCH /api/admin/v1/reviews/41': { body: { data: { ...REVIEW, status: 'approved' } } } })
    const answer = await admin('reviews/41', { method: 'PATCH', body: { status: 'approved' } })
    expect(answer.status).toBe(200)
    const { review } = await answer.json()
    expect(review).toMatchObject({ id: 41, status: 'approved', editedAt: EDITED })
  })

  it('hiding a photo keeps editedAt', async () => {
    const photo = { id: 9, hidden: true, width: 10, height: 10, size_bytes: 100, position: 0 }
    fakeLaravel({ 'PATCH /api/admin/v1/reviews/41/photos/9': { body: { data: { ...REVIEW, photos: [photo] } } } })
    const { review } = await (await admin('reviews/41/photos/9', { method: 'PATCH', body: { hidden: true } })).json()
    expect(review.editedAt).toBe(EDITED)
    expect(review.photos).toHaveLength(1)
  })
})

describe('demo mode', () => {
  it('answers 404 for the review list with the demo catalog, without calling anything', async () => {
    vi.stubEnv('VITE_API_PROVIDER', 'dummyjson')
    const calls = fakeLaravel({})
    expect((await admin('reviews?edited=1')).status).toBe(404)
    expect(toApi(calls)).toEqual([])
  })
})
