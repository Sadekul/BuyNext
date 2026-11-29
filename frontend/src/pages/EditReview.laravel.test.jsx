import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import MyReviewsPage from './MyReviewsPage'
import AccountLayout from '../layouts/AccountLayout'
import ProductReviews from '../components/product/ProductReviews'
import { renderWithProviders } from '../test/renderWithProviders'
import { mockFetch } from '../test/mockFetch'
import { switchToBangla } from '../test/i18n'
import { productKeys } from '../queries/productQueries'
import { normalizeReview } from '../services/adapters/laravelAdapter'
import { normalizeStoreSettings } from '../services/adapters/contentAdapter'
import { editWillWait } from '../utils/reviewRules'
import enAccount from '../locales/en/account.json'
import bnAccount from '../locales/bn/account.json'
import enCatalog from '../locales/en/catalog.json'
import bnCatalog from '../locales/bn/catalog.json'

/*
 * Phase 24 (docs/backend/PHASE24_CONTRACT.md §2): customers edit their
 * reviews on Account → My reviews. The form opens prefilled in place of the
 * card's text; Cancel / Escape (with the discard question when something
 * changed); the honest "will be checked" note; JSON without photos, a form
 * upload with them (only as many as the review has room for); server errors
 * on their fields; the success message, the new card and the focus; and
 * "Edited {date}" on My reviews and on the product page.
 */
vi.mock('../services/providers/index', async () => ({ apiProvider: (await import('../services/providers/laravelProvider')).laravelProvider }))
vi.mock('../constants/shop', () => ({ REAL_SHOP: true }))
vi.mock('../constants/accounts', () => ({ ACCOUNTS_BACKEND: 'laravel', REAL_ACCOUNTS: true, DEMO_ACCOUNT: null }))

const signIn = () => {
  document.cookie = 'buynest_session=session; Path=/'
  window.localStorage.setItem('buynest.session.v2', JSON.stringify({ user: { id: 5, firstName: 'Ava' }, remember: false }))
}
const AVA = { id: 5, firstName: 'Ava', lastName: 'Chowdhury', email: 'customer@example.com', phone: '+8801712345678', role: 'customer', emailVerified: true }
const STORE = ({ approval, photos } = {}) => ({
  body: {
    data: {
      store_name: 'BuyNest',
      ...(approval !== undefined && { reviews_require_approval: approval }),
      ...(photos && { review_photos: { enabled: true, max: 3, max_megabytes: 5 } }),
    },
  },
})

const photoUrl = (review, photo) => `/api/shop/me/reviews/${review}/photos/${photo}`
const LAMP = {
  id: 41,
  status: 'approved',
  rating: 4,
  title: 'True colour',
  comment: 'The colour is exactly as shown.',
  date: '2026-11-28T10:00:00Z',
  editedAt: null,
  verifiedPurchase: true,
  product: { id: 12, name: 'Desk Lamp', thumbnail: null, available: true },
  photos: [
    { id: 7, url: photoUrl(41, 7), width: 1200, height: 1600, hidden: false },
    { id: 8, url: photoUrl(41, 8), width: 800, height: 600, hidden: true },
  ],
}
const MUG = { ...LAMP, id: 39, status: 'rejected', rating: 1, title: null, comment: 'Not what I expected at all.', product: { id: 14, name: 'Travel Mug', thumbnail: null, available: true }, photos: [] }
const EDITED_AT = '2026-11-29T09:30:00Z'

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]
const photo = (name) => new File([new Uint8Array(JPEG)], name, { type: 'image/jpeg' })

/** The shop service: my reviews, and a PATCH that answers like the API (or `patch` decides). */
function fakeShop({ reviews = [LAMP, MUG], store = STORE(), patch, approval = true } = {}) {
  const state = { reviews: reviews.map((review) => ({ ...review })) }
  return mockFetch({
    'GET /api/auth/me': { body: AVA },
    'GET /api/shop/me/cart': { body: { items: [], itemCount: 0, updatedAt: null } },
    'GET /api/shop/me/wishlist': { body: { items: [], shared: false } },
    'GET /api/catalog/store': store,
    'GET /api/shop/me/reviews': () => ({ body: { reviews: state.reviews, page: 1, pages: 1, total: state.reviews.length } }),
    ...Object.fromEntries(
      reviews.map((review) => [
        `PATCH /api/shop/me/reviews/${review.id}`,
        (url, init) => {
          if (patch) return patch(url, init, review)
          const isForm = init.body instanceof FormData
          const sent = isForm ? { rating: Number(init.body.get('rating')), title: init.body.get('title') || null, comment: init.body.get('comment') } : JSON.parse(init.body)
          const added = isForm ? init.body.getAll('photos[]').length : 0
          const updated = {
            ...review,
            ...sent,
            status: approval || added > 0 || review.status === 'rejected' ? 'pending' : 'approved',
            editedAt: EDITED_AT,
            photos: [...review.photos, ...Array.from({ length: added }, (_, index) => ({ id: 90 + index, url: photoUrl(review.id, 90 + index), width: 10, height: 10, hidden: false }))],
          }
          state.reviews = state.reviews.map((entry) => (entry.id === review.id ? updated : entry))
          return { body: { review: updated } }
        },
      ]),
    ),
  })
}

const renderPage = () =>
  renderWithProviders(
    <Routes>
      <Route path="/account" element={<AccountLayout />}>
        <Route path="reviews" element={<MyReviewsPage />} />
      </Route>
    </Routes>,
    { route: '/account/reviews' },
  )
const patches = (fetchMock, id = 41) => fetchMock.mock.calls.filter(([url, init]) => new URL(url).pathname === `/api/shop/me/reviews/${id}` && init?.method === 'PATCH')
const card = (name) => screen.getByRole('article', { name })
const PENDING_NOTE = 'Your edited review will be checked before it shows in the store again.'

async function openEdit(user, product = 'Desk Lamp') {
  await user.click(await screen.findByRole('button', { name: `Edit your review of ${product}` }))
  return screen.getByRole('form', { name: `Edit your review of ${product}` })
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  delete URL.createObjectURL
  delete URL.revokeObjectURL
})

describe('Edit review (My reviews)', () => {
  it('opens prefilled in place of the text, with the focus on the stars; Cancel without a change closes it at once', async () => {
    signIn()
    const fetchMock = fakeShop()
    const user = userEvent.setup()
    renderPage()
    const edit = await screen.findByRole('button', { name: 'Edit your review of Desk Lamp' })
    expect(edit).toHaveTextContent('Edit review')

    const form = await openEdit(user)
    const lamp = card('Desk Lamp')
    expect(within(form).getByRole('radio', { name: '4 stars' })).toBeChecked()
    expect(within(form).getByRole('radio', { name: '4 stars' })).toHaveFocus()
    expect(within(form).getByRole('textbox', { name: 'Title (optional)' })).toHaveValue('True colour')
    expect(within(form).getByRole('textbox', { name: 'Your review' })).toHaveValue('The colour is exactly as shown.')
    expect(within(form).getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
    expect(within(form).queryByLabelText('Add photos (optional)')).toBeNull() // photos are off
    expect(lamp.querySelector('.my-reviews__comment')).toBeNull()
    expect(within(lamp).queryByRole('button', { name: 'Edit your review of Desk Lamp' })).toBeNull()
    expect(within(form).queryByText(PENDING_NOTE)).toBeNull() // nothing changed yet

    await user.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit your review of Desk Lamp' })).toHaveFocus())
    expect(within(card('Desk Lamp')).getByText('The colour is exactly as shown.')).toBeInTheDocument()
    expect(patches(fetchMock)).toHaveLength(0)
  })

  it('Escape with a change asks "Discard your changes?": "Keep editing" keeps the text, "Discard" throws it away', async () => {
    signIn()
    const fetchMock = fakeShop()
    const user = userEvent.setup()
    renderPage()
    let form = await openEdit(user)
    const text = within(form).getByRole('textbox', { name: 'Your review' })
    await user.clear(text)
    await user.type(text, 'A draft I am still writing.')
    await user.keyboard('{Escape}')

    let dialog = screen.getByRole('dialog', { name: 'Discard your changes?' })
    expect(dialog).toHaveTextContent("Your changes to your review of Desk Lamp haven't been saved.")
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(text).toHaveValue('A draft I am still writing.')
    await waitFor(() => expect(text).toHaveFocus())

    // Cancel with the change: the same question; "Discard" closes the form, and the old text is back.
    await user.click(within(form).getByRole('button', { name: 'Cancel' }))
    dialog = screen.getByRole('dialog', { name: 'Discard your changes?' })
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }))
    expect(screen.queryByRole('form')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit your review of Desk Lamp' })).toHaveFocus())
    expect(within(card('Desk Lamp')).getByText('The colour is exactly as shown.')).toBeInTheDocument()

    // Opened again: today's values, not the discarded draft. Escape without a change closes it.
    form = await openEdit(user)
    expect(within(form).getByRole('textbox', { name: 'Your review' })).toHaveValue('The colour is exactly as shown.')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(patches(fetchMock)).toHaveLength(0)
  })

  it('saves as JSON; the note, the message, the new card with "Edited", the focus, and the product refreshed', async () => {
    signIn()
    const fetchMock = fakeShop() // the store doesn't say: reviews wait for approval (its default)
    const user = userEvent.setup()
    const { queryClient } = renderPage()
    queryClient.setQueryData(productKeys.detail(12), { id: 12, title: 'Desk Lamp' })
    const form = await openEdit(user)
    expect(within(card('Desk Lamp')).queryByText(/^Edited/)).toBeNull()

    await user.click(within(form).getByText('5 stars').closest('label'))
    const note = within(form).getByText(PENDING_NOTE)
    expect(within(form).getByRole('button', { name: 'Save changes' })).toHaveAccessibleDescription(PENDING_NOTE)
    expect(note).toBeInTheDocument()
    const title = within(form).getByRole('textbox', { name: 'Title (optional)' })
    await user.clear(title)
    await user.type(title, ' Even better ')
    const text = within(form).getByRole('textbox', { name: 'Your review' })
    await user.clear(text)
    await user.type(text, 'Bright, and the colour is exactly as shown.')
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Your changes were saved. It will show in the store again after approval.')).toHaveAttribute('role', 'status')
    const [[, init]] = patches(fetchMock)
    expect(JSON.parse(init.body)).toEqual({ rating: 5, title: 'Even better', comment: 'Bright, and the colour is exactly as shown.' })
    expect(screen.queryByRole('form')).toBeNull()
    const lamp = card('Desk Lamp')
    expect(within(lamp).getByText('Even better')).toBeInTheDocument()
    expect(within(lamp).getByText('Bright, and the colour is exactly as shown.')).toBeInTheDocument()
    expect(within(lamp).getByText('Edited Nov 29, 2026')).toHaveAttribute('datetime', EDITED_AT)
    expect(within(lamp).getByText('Written Nov 28, 2026')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Desk Lamp' })).toHaveFocus())
    expect(queryClient.getQueryState(productKeys.detail(12)).isInvalidated).toBe(true)
  })

  it('approval off: no note for a published review, and the answer "approved" says only "saved"; a rejected review always waits', async () => {
    signIn()
    fakeShop({ store: STORE({ approval: false }), approval: false })
    const user = userEvent.setup()
    renderPage()
    const form = await openEdit(user)
    const text = within(form).getByRole('textbox', { name: 'Your review' })
    await user.type(text, ' Still great.')
    expect(within(form).queryByText(PENDING_NOTE)).toBeNull()
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Your changes were saved.')).toHaveAttribute('role', 'status')
    expect(screen.queryByText(/after approval/)).toBeNull()
    expect(within(card('Desk Lamp')).getByText('Published')).toBeInTheDocument()

    const mug = await openEdit(user, 'Travel Mug')
    await user.type(within(mug).getByRole('textbox', { name: 'Your review' }), ' Second chance.')
    expect(within(mug).getByText(PENDING_NOTE)).toBeInTheDocument()
  })

  it('photos on: only the photos left can be added, and an edit with photos is a form upload that waits', async () => {
    signIn()
    const fetchMock = fakeShop({ store: STORE({ approval: false, photos: true }), approval: false })
    const user = userEvent.setup()
    renderPage()
    const form = await openEdit(user)
    const input = within(form).getByLabelText('Add photos (optional)')
    expect(input).toHaveAccessibleDescription('You can add 1 more photo. JPEG, PNG or WebP, 5 MB each.')

    await user.upload(input, [photo('a.jpg'), photo('b.jpg')])
    expect(await within(form).findByText('You can add only 1 more photo.')).toBeInTheDocument()
    expect(within(form).queryByRole('button', { name: 'Remove photo 1' })).toBeNull()
    expect(within(form).queryByText(PENDING_NOTE)).toBeNull()

    await user.upload(input, [photo('a.jpg')])
    expect(await within(form).findByRole('button', { name: 'Remove photo 1' })).toBeInTheDocument()
    expect(within(form).getByText(PENDING_NOTE)).toBeInTheDocument() // photos are checked first, approval or not
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Your changes were saved. It will show in the store again after approval.')).toBeInTheDocument()
    const [[, init]] = patches(fetchMock)
    expect(init.body).toBeInstanceOf(FormData)
    expect(init.body.get('rating')).toBe('4')
    expect(init.body.get('title')).toBe('True colour')
    expect(init.body.get('comment')).toBe('The colour is exactly as shown.')
    expect(init.body.getAll('photos[]').map((file) => file.name)).toEqual(['a.jpg'])
    const lamp = card('Desk Lamp')
    expect(within(lamp).getByText('Waiting for approval')).toBeInTheDocument()
    expect(within(lamp).getAllByRole('button', { name: /^Open photo/ })).toHaveLength(3)

    // Now full (3 photos): the next edit has no photo field.
    await openEdit(user)
    expect(within(screen.getByRole('form')).queryByLabelText('Add photos (optional)')).toBeNull()
  })

  it("the browser's checks run first; the server's field errors show on their fields, anything else above the buttons", async () => {
    signIn()
    let answer = { status: 422, body: { message: 'The text is not allowed.', errors: { comment: ['The text is not allowed.'], 'photos.0': ['Only JPEG, PNG or WebP photos can be added.'] } } }
    const fetchMock = fakeShop({ store: STORE({ photos: true }), reviews: [MUG], patch: () => answer })
    const user = userEvent.setup()
    renderPage()
    const form = await openEdit(user, 'Travel Mug')
    const text = within(form).getByRole('textbox', { name: 'Your review' })
    await user.clear(text)
    await user.type(text, 'Too short')
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))
    expect(text).toHaveAccessibleDescription(expect.stringContaining('Write at least 10 characters.'))
    expect(patches(fetchMock, 39)).toHaveLength(0)

    await user.type(text, ' after all.')
    await user.upload(within(form).getByLabelText('Add photos (optional)'), [photo('x.jpg')])
    await within(form).findByRole('button', { name: 'Remove photo 1' })
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(text).toHaveAccessibleDescription(expect.stringContaining('The text is not allowed.')))
    expect(within(form).getByLabelText('Add photos (optional)')).toHaveAccessibleDescription(expect.stringContaining('Photo 1: Only JPEG, PNG or WebP photos can be added.'))
    expect(form.querySelector('.review-form__error')).toBeNull() // field errors only: nothing above the buttons
    expect(screen.getByRole('form')).toBeInTheDocument() // nothing lost

    answer = { status: 429, body: { message: 'Too many requests. Please wait a moment.' } }
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))
    expect(await within(form).findByText('Too many requests. Please wait a moment.')).toHaveAttribute('role', 'alert')
    expect(text).toHaveValue('Too short after all.')
  })

  it('a review still waiting with photos keeps waiting (approval off): the note says so', async () => {
    signIn()
    fakeShop({ store: STORE({ approval: false }), approval: false, reviews: [{ ...LAMP, status: 'pending' }, { ...MUG, status: 'pending' }] })
    const user = userEvent.setup()
    renderPage()
    const lamp = await openEdit(user)
    await user.type(within(lamp).getByRole('textbox', { name: 'Your review' }), ' More.')
    expect(within(lamp).getByText(PENDING_NOTE)).toBeInTheDocument() // pending, with 2 photos
    const mug = await openEdit(user, 'Travel Mug')
    await user.type(within(mug).getByRole('textbox', { name: 'Your review' }), ' More.')
    expect(within(mug).queryByText(PENDING_NOTE)).toBeNull() // pending without photos: published after the edit
  })

  it("the server's other answers: nothing to change is shown above the buttons; too many photos on the photo field", async () => {
    signIn()
    let answer = { status: 422, body: { message: 'Change the stars, the title or the text, or add a photo.', errors: { review: ['Change the stars, the title or the text, or add a photo.'] } } }
    fakeShop({ store: STORE({ photos: true }), reviews: [MUG], patch: () => answer })
    const user = userEvent.setup()
    renderPage()
    const form = await openEdit(user, 'Travel Mug')
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))
    const alert = await within(form).findByRole('alert')
    expect(alert).toHaveTextContent('Change the stars, the title or the text, or add a photo.')
    expect(alert).toHaveClass('review-form__error')

    const message = 'A review can have at most 3 photos; this one has 2, so you can add 1 more.'
    answer = { status: 422, body: { message, errors: { photos: [message] } } }
    await user.upload(within(form).getByLabelText('Add photos (optional)'), [photo('x.jpg')])
    await within(form).findByRole('button', { name: 'Remove photo 1' })
    await user.click(within(form).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(within(form).getByLabelText('Add photos (optional)')).toHaveAccessibleDescription(expect.stringContaining(message)))
    expect(form.querySelector('.review-form__error')).toBeNull()
  })

  it('in Bangla: the Edit and Save buttons and "Edited"', async () => {
    signIn()
    fakeShop({ reviews: [{ ...LAMP, editedAt: EDITED_AT }] })
    await switchToBangla()
    const user = userEvent.setup()
    renderPage()
    const edit = await screen.findByRole('button', { name: 'Desk Lamp-এর রিভিউ সম্পাদনা করুন' })
    expect(edit).toHaveTextContent('রিভিউ সম্পাদনা করুন')
    expect(within(card('Desk Lamp')).getByText(/^সম্পাদনা করা হয়েছে /)).toBeInTheDocument()
    await user.click(edit)
    expect(screen.getByRole('button', { name: 'পরিবর্তন সংরক্ষণ করুন' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'বাতিল করুন' })).toBeInTheDocument()
  })

  it('every new text exists in English and Bangla', () => {
    for (const key of Object.keys(enAccount.myReviews)) expect(bnAccount.myReviews[key], key).toBeTruthy()
    expect(bnCatalog.reviews.edited).toContain('{{date}}')
    expect(enCatalog.reviews.edited).toBe('Edited {{date}}')
    expect(enCatalog.reviewForm.alreadyReviewed).toContain('<page>See or edit it in My reviews</page>')
    expect(bnCatalog.reviewForm.alreadyReviewed).toContain('<page>')
  })
})

describe('editWillWait: the same four reasons as the server', () => {
  const base = { changed: true, requireApproval: false, addingPhotos: 0, status: 'approved', photoCount: 0 }
  it('waits for (a) approval required, (b) photos added, (c) a rejected review, (d) a pending review with photos', () => {
    expect(editWillWait(base)).toBe(false)
    expect(editWillWait({ ...base, requireApproval: true })).toBe(true)
    expect(editWillWait({ ...base, addingPhotos: 1 })).toBe(true)
    expect(editWillWait({ ...base, status: 'rejected' })).toBe(true)
    expect(editWillWait({ ...base, status: 'pending', photoCount: 2 })).toBe(true)
  })
  it('not otherwise: a pending review without photos, an approved one with photos, or nothing changed', () => {
    expect(editWillWait({ ...base, status: 'pending' })).toBe(false)
    expect(editWillWait({ ...base, photoCount: 3 })).toBe(false)
    expect(editWillWait({ ...base, changed: false, requireApproval: true, addingPhotos: 1, status: 'rejected' })).toBe(false)
  })
})

describe('"Edited" on the product page', () => {
  it('shows "Edited {date}" next to the date of an edited review only', () => {
    const reviews = [
      { id: 1, rating: 5, title: null, comment: 'Changed my mind, it is great.', date: '2026-11-28T10:00:00Z', editedAt: EDITED_AT, reviewerName: 'Ava C.', photos: [] },
      { id: 2, rating: 4, title: null, comment: 'Good.', date: '2026-11-27T10:00:00Z', editedAt: null, reviewerName: 'Ben K.', photos: [] },
    ]
    render(<ProductReviews reviews={reviews} />)
    const [first, second] = screen.getAllByRole('listitem')
    expect(within(first).getByText('Edited Nov 29, 2026')).toHaveAttribute('datetime', EDITED_AT)
    expect(within(first).getByText('Nov 28, 2026')).toBeInTheDocument()
    expect(within(second).queryByText(/^Edited/)).toBeNull()
  })

  it('the adapters: editedAt from the public review; the approval setting from the store', () => {
    expect(normalizeReview({ id: 1, rating: 5, comment: 'x', created_at: 'a', edited_at: EDITED_AT }).editedAt).toBe(EDITED_AT)
    expect(normalizeReview({ id: 1, rating: 5, comment: 'x', created_at: 'a', edited_at: 'soon' }).editedAt).toBeNull()
    expect(normalizeReview({ id: 1, rating: 5, comment: 'x', created_at: 'a' }).editedAt).toBeNull()
    expect(normalizeStoreSettings({ data: { reviews_require_approval: false } }).reviewsRequireApproval).toBe(false)
    expect(normalizeStoreSettings({ data: { reviews_require_approval: true } }).reviewsRequireApproval).toBe(true)
    expect(normalizeStoreSettings({ data: {} }).reviewsRequireApproval).toBe(true)
  })
})
