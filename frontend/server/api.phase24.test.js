// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'
import { fromMyReview, fromReview, isoTime } from './shop/laravel'

/*
 * Phase 24 (docs/backend/PHASE24_CONTRACT.md §2): customers edit their
 * reviews. PATCH /api/shop/me/reviews/:id takes JSON (only rating, title and
 * comment, capped like a new review) or a form upload with photos to add
 * (passed through unparsed, 16 MB cap), and answers { review }. Reviews gain
 * `editedAt` in the my-review and the public shapes.
 */

const SITE = 'https://shop.example'
const BOUNDARY = '----BuyNestEdit1234'
const PHOTO_URL = (review, photo) => `/api/shop/me/reviews/${review}/photos/${photo}`

function fakeUpstream(routes) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const parsed = new URL(url)
    calls.push({ url: String(url), path: parsed.pathname, init })
    const route = routes[`${init.method ?? 'GET'} ${parsed.pathname}`] ?? { status: 404, body: { message: 'Not found.' } }
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}

const patch = ({ id = 41, body, contentType = 'application/json', cookie = 'buynest_at=AT', headers = {} } = {}) =>
  handleApiRequest(
    new Request(`${SITE}/api/shop/me/reviews/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': contentType, 'Sec-Fetch-Site': 'same-origin', ...(cookie && { Cookie: cookie }), ...headers },
      body,
    }),
  )

function multipart(parts) {
  const chunks = parts.map(({ name, value, filename, type }) =>
    filename
      ? `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n${value}\r\n`
      : `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  )
  return `${chunks.join('')}--${BOUNDARY}--\r\n`
}

/** The API's my-review item after an edit (with fields the browser must never see). */
const API_REVIEW = {
  id: 41,
  status: 'pending',
  rating: 5,
  title: 'Even better',
  comment: 'The colour is exactly as shown, and it is bright.',
  created_at: '2026-11-28T10:00:00Z',
  edited_at: '2026-11-29T09:30:00Z',
  verified_purchase: true,
  customer_id: 5,
  email: 'ava@example.com',
  product: { id: 12, name: 'Desk Lamp', thumbnail_url: '/media/products/12/abc.webp', available: true, sku: 'LAMP-1' },
  photos: [{ id: 7, url: PHOTO_URL(41, 7), width: 1200, height: 1600, hidden: false, position: 0, path: 'review-photos/41/x.jpg' }],
}
const REVIEW = {
  id: 41,
  status: 'pending',
  rating: 5,
  title: 'Even better',
  comment: 'The colour is exactly as shown, and it is bright.',
  date: '2026-11-28T10:00:00Z',
  editedAt: '2026-11-29T09:30:00Z',
  verifiedPurchase: true,
  product: { id: 12, name: 'Desk Lamp', thumbnail: '/media/products/12/abc.webp', available: true },
  photos: [{ id: 7, url: PHOTO_URL(41, 7), width: 1200, height: 1600, hidden: false }],
}

beforeEach(() => {
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
  vi.stubEnv('BUYNEST_BFF_KEY', 'shared-key')
})
afterEach(() => vi.unstubAllEnvs())

describe('PATCH /api/shop/me/reviews/:id (JSON)', () => {
  it('sends only rating, title and comment (trimmed), with the token, and answers { review } through the allow-list', async () => {
    const calls = fakeUpstream({ 'PATCH /api/v1/me/reviews/41': { body: { data: API_REVIEW } } })
    const response = await patch({ body: JSON.stringify({ rating: 5, title: ' Even better ', comment: ' The colour is exactly as shown, and it is bright. ', status: 'approved', customer_id: 9, edited_at: 'x' }) })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ review: REVIEW })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://laravel.test/api/v1/me/reviews/41')
    expect(calls[0].init.method).toBe('PATCH')
    expect(calls[0].init.headers.Authorization).toBe('Bearer AT')
    expect(calls[0].init.headers['X-BuyNest-Bff']).toBe('shared-key')
    expect(JSON.parse(calls[0].init.body)).toEqual({ rating: 5, title: 'Even better', comment: 'The colour is exactly as shown, and it is bright.' })
  })

  it('passes on only the fields that were sent; an empty title becomes null; long text is capped like a new review', async () => {
    const calls = fakeUpstream({ 'PATCH /api/v1/me/reviews/41': { body: { data: API_REVIEW } } })
    await patch({ body: JSON.stringify({ comment: 'Only the text changed here.' }) })
    await patch({ body: JSON.stringify({ title: '   ' }) })
    await patch({ body: JSON.stringify({ rating: '4', title: 'x'.repeat(300), comment: 'y'.repeat(5000) }) })
    await patch({ body: JSON.stringify({ rating: 'five' }) })
    const sent = calls.map((entry) => JSON.parse(entry.init.body))
    expect(sent[0]).toEqual({ comment: 'Only the text changed here.' })
    expect(sent[1]).toEqual({ title: null })
    expect(sent[2]).toEqual({ rating: 4, title: 'x'.repeat(200), comment: 'y'.repeat(4000) })
    expect(sent[3]).toEqual({ rating: null })
  })

  it("an empty edit still asks the API, which answers 422 (passed on as it is)", async () => {
    const calls = fakeUpstream({
      'PATCH /api/v1/me/reviews/41': { status: 422, body: { message: 'Change at least one thing.', errors: { review: ['Change at least one thing.'] }, trace: 'x' } },
    })
    const response = await patch({ body: JSON.stringify({ photos: ['x'] }) })
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ message: 'Change at least one thing.', errors: { review: ['Change at least one thing.'] } })
    expect(JSON.parse(calls[0].init.body)).toEqual({})
  })

  it("someone else's review is the API's 404", async () => {
    fakeUpstream({ 'PATCH /api/v1/me/reviews/41': { status: 404, body: { message: 'Not found.' } } })
    const response = await patch({ body: JSON.stringify({ rating: 5 }) })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ message: 'Not found.' })
  })

  it('field errors go through for the form to show', async () => {
    fakeUpstream({ 'PATCH /api/v1/me/reviews/41': { status: 422, body: { message: 'Write at least 10 characters.', errors: { comment: ['Write at least 10 characters.'] } } } })
    const response = await patch({ body: JSON.stringify({ comment: 'Short' }) })
    expect(response.status).toBe(422)
    expect((await response.json()).errors).toEqual({ comment: ['Write at least 10 characters.'] })
  })

  it('needs the customer session, a whole-number id, and the same site (the API is never called otherwise)', async () => {
    const calls = fakeUpstream({})
    expect((await patch({ body: '{}', cookie: null })).status).toBe(401)
    expect((await patch({ id: 'abc', body: '{}' })).status).toBe(404)
    expect((await patch({ id: '41/photos', body: '{}' })).status).toBe(404)
    expect((await patch({ body: '{}', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
    expect(calls).toHaveLength(0)
  })
})

describe('PATCH /api/shop/me/reviews/:id with photos (multipart pass-through)', () => {
  it('forwards the form upload byte for byte as a PATCH, with its boundary and the token', async () => {
    const calls = fakeUpstream({ 'PATCH /api/v1/me/reviews/41': { body: { data: API_REVIEW } } })
    const body = multipart([
      { name: 'rating', value: '5' },
      { name: 'title', value: 'Even better' },
      { name: 'comment', value: 'The colour is exactly as shown, and it is bright.' },
      { name: 'photos[]', filename: 'b.jpg', type: 'image/jpeg', value: '\xff\xd8\xffJPEG' },
    ])
    const response = await patch({ body, contentType: `multipart/form-data; boundary=${BOUNDARY}` })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ review: REVIEW })
    expect(calls).toHaveLength(1)
    expect(calls[0].init.method).toBe('PATCH')
    expect(calls[0].init.headers['Content-Type']).toBe(`multipart/form-data; boundary=${BOUNDARY}`)
    expect(calls[0].init.headers.Authorization).toBe('Bearer AT')
    expect(new TextDecoder().decode(calls[0].init.body)).toBe(body)
  })

  it('refuses more than 16 MB before reading it, with a photos error (in Bangla for a Bangla shopper)', async () => {
    const calls = fakeUpstream({})
    const response = await patch({ body: 'x', contentType: `multipart/form-data; boundary=${BOUNDARY}`, headers: { 'Content-Length': String(16 * 1024 * 1024 + 1) } })
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      message: 'The photos are too large together (at most 16 MB).',
      errors: { photos: ['The photos are too large together (at most 16 MB).'] },
    })
    const bangla = await patch({ body: 'x', contentType: `multipart/form-data; boundary=${BOUNDARY}`, cookie: 'buynest_at=AT; buynest_lang=bn', headers: { 'Content-Length': String(17 * 1024 * 1024) } })
    expect((await bangla.json()).errors.photos).toEqual(['ছবিগুলো একসঙ্গে অনেক বড় (সর্বোচ্চ ১৬ MB)।'])
    expect(calls).toHaveLength(0)
  })

  it("passes the API's photo errors on (the total-3 rule, photos_disabled)", async () => {
    const errors = { photos: ['A review can have at most 3 photos; this one has 2, so you can add 1 more.'] }
    fakeUpstream({ 'PATCH /api/v1/me/reviews/41': { status: 422, body: { message: errors.photos[0], errors } } })
    let response = await patch({ body: multipart([{ name: 'rating', value: '5' }]), contentType: `multipart/form-data; boundary=${BOUNDARY}` })
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ message: errors.photos[0], errors })

    fakeUpstream({ 'PATCH /api/v1/me/reviews/41': { status: 422, body: { message: "Photos can't be added to reviews.", code: 'photos_disabled', errors: { photos: ["Photos can't be added to reviews."] } } } })
    response = await patch({ body: multipart([{ name: 'rating', value: '5' }]), contentType: `multipart/form-data; boundary=${BOUNDARY}` })
    expect((await response.json()).code).toBe('photos_disabled')
  })

  it('needs the customer session (nothing is read or sent)', async () => {
    const calls = fakeUpstream({})
    const response = await patch({ body: multipart([{ name: 'rating', value: '5' }]), contentType: `multipart/form-data; boundary=${BOUNDARY}`, cookie: null })
    expect(response.status).toBe(401)
    expect(calls).toHaveLength(0)
  })
})

describe('editedAt in the review shapes', () => {
  it('my review: the ISO date, or null (never edited, or not a date)', () => {
    expect(fromMyReview(API_REVIEW).editedAt).toBe('2026-11-29T09:30:00Z')
    expect(fromMyReview({ ...API_REVIEW, edited_at: null }).editedAt).toBeNull()
    expect(fromMyReview({ ...API_REVIEW, edited_at: undefined }).editedAt).toBeNull()
    expect(fromMyReview({ ...API_REVIEW, edited_at: 'yesterday<script>' }).editedAt).toBeNull()
    expect(fromMyReview({ ...API_REVIEW, edited_at: 1764408600 }).editedAt).toBeNull()
  })

  it('the public review (fromReview) gains editedAt and nothing else', () => {
    const review = fromReview({ id: 9, rating: 5, comment: 'Lovely colour.', author_name: 'Ava C.', created_at: '2026-11-28T10:00:00Z', edited_at: '2026-11-29T09:30:00Z', email: 'ava@example.com' })
    expect(review.editedAt).toBe('2026-11-29T09:30:00Z')
    expect(Object.keys(review).sort()).toEqual(['comment', 'date', 'editedAt', 'id', 'photos', 'rating', 'reviewerName', 'status', 'title', 'verifiedPurchase'])
    expect(fromReview({ id: 9 }).editedAt).toBeNull()
  })

  it('isoTime accepts only short, readable date strings', () => {
    expect(isoTime('2026-11-29T09:30:00.000000Z')).toBe('2026-11-29T09:30:00.000000Z')
    expect(isoTime('x'.repeat(50))).toBeNull()
    expect(isoTime({})).toBeNull()
  })
})
