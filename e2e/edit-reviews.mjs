// Phase 24 in a real browser: customers edit their reviews (docs/backend/PHASE24_CONTRACT.md §4).
//
// Runs against the usual servers (the store on :5173, the API on :8000). Needs the BuyNest API (E2E_ACCOUNTS=laravel).
// Nothing reaches an outside service.
//
// Checks: Ava writes a 3-star review through the API with "New reviews wait for approval" on, staff approve it: the
// product shows 3 stars and 1 review, edited_at is null everywhere, and the product page's note links "See or edit it in
// My reviews". My reviews → "Edit your review of {product}": the form opens in the card, prefilled (3 stars, title,
// text), no photo field while photos are off, axe with the form open, Cancel without changes closes it (focus back on
// the Edit button), Escape after a change asks "Discard your changes?" and "Keep editing" keeps the text. 5 stars, a
// new title and text: the note "Your edited review will be checked…", "Save changes" sends JSON to PATCH
// /api/shop/me/reviews/{id} (answer { review } allow-listed, with editedAt), "Your changes were saved." + "…after
// approval.", "Waiting for approval", "Edited …", focus on the card's heading; the store no longer lists it (count 0),
// the API says pending with edited_at, audited as review.edited_by_customer (before/after). Admin Reviews: the
// "Edited" badge, the Edited filter (edited=…), Approve → 5 stars and "Edited …" on the public review. Approval off:
// an edit is "Published" at once, no "after approval", the public page shows the new text (a fresh browser). Photos
// on: 2 photos added through the edit form → multipart, pending although approval is off; the next edit allows only
// 1 more ("You can add 1 more photo."), Cancel → "Discard your changes?" → Discard keeps 2 photos. An unchanged save
// (the page and the API) changes nothing: same status and edited_at, no new audit entry. Ben's PATCH → 404 and
// nothing changes. Bangla (the words are looked up in frontend/src/locales by their English text): the Edit and Save
// buttons and "Edited …", 390px with the form open, axe.
//
// Put back or removed (in finally, even on failure): catalog.reviews_require_approval and catalog.review_photos_enabled
// as read at the start, every review on the suite's product (their photo files go with them), the product, and the
// demo accounts' saved carts and language (the Bangla part saves bn to Ava's account). Ava (customer@buynest.test)
// only writes a review on the suite's own product; Ben (shopper2@buynest.test) only proves that someone else's review
// answers 404. The data export (3 an hour) is not called.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  ADMIN_USER,
  BASE,
  LARAVEL,
  LARAVEL_URL,
  SHOPPER,
  SHOPPER_2,
  adminSignIn,
  axeViolations,
  clearSavedCart,
  launch,
  overflowCulprits,
  reporter,
  sidewaysOverflow,
  storefrontSignIn,
  visible,
  watchErrors,
} from './lib.mjs'

const report = reporter('edit-reviews: edit a review (stars, text, photos), approval again, "Edited", admin filter, 404 for others, Bangla')
const { log } = report
if (!LARAVEL) {
  console.log('(Skipped: needs the BuyNest API, E2E_ACCOUNTS=laravel)')
  report.done()
  process.exit(0)
}

const run = Date.now().toString(36)
const marker = `e2e${run}`
const productName = `E2E Edit Kettle ${marker}`
const title1 = 'Does the job'
const title2 = 'Better than I first thought'
const text1 = `Boils quickly but the lid is stiff, ${marker}.`
const textDraft = `A change I am not sure about yet, ${marker}.`
const text2 = `After a week the lid loosened and it works well, ${marker}.`
const text3 = `Still going strong a month later, ${marker}.`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const BENGALI = /[ঀ-৿]/
const EDITED = /Edited \S/
const ME_REVIEW = /^\/api\/shop\/me\/reviews\/\d+$/

const api = async (path, { method = 'GET', token, body, form } = {}) => {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${LARAVEL_URL}${path}`, {
      method,
      headers: { Accept: 'application/json', ...(!form && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
      body: form ?? (body && JSON.stringify(body)),
    })
    // A busy run can hit the API's per-minute limit: wait as asked (a short wait only), then retry.
    const wait = Number(response.headers.get('retry-after')) || 5
    if (response.status === 429 && attempt < 4 && wait <= 90) {
      await sleep(wait * 1000)
      continue
    }
    return { status: response.status, headers: response.headers, body: await response.json().catch(() => null) }
  }
}

/**
 * Bangla words by their English text: every key of frontend/src/locales/en/*.json whose value is `english` (a string,
 * or a RegExp for texts with {{placeholders}}), read in the matching bn file. An empty list when not found.
 */
const LOCALES = join(import.meta.dirname, '..', 'frontend', 'src', 'locales')
function flatten(value, prefix = '', out = {}) {
  if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) flatten(inner, prefix ? `${prefix}.${key}` : key, out)
  else out[prefix] = value
  return out
}
function banglaFor(english) {
  const matches = (value) => (typeof english === 'string' ? value === english : typeof value === 'string' && english.test(value))
  const found = new Set()
  try {
    for (const file of readdirSync(join(LOCALES, 'en')).filter((name) => name.endsWith('.json'))) {
      const en = flatten(JSON.parse(readFileSync(join(LOCALES, 'en', file), 'utf8')))
      const bn = flatten(JSON.parse(readFileSync(join(LOCALES, 'bn', file), 'utf8')))
      for (const [key, value] of Object.entries(en)) if (matches(value) && typeof bn[key] === 'string' && BENGALI.test(bn[key])) found.add(bn[key])
    }
  } catch {
    // No locale files next to the suite: the Bangla checks then report "not found in the locale files".
  }
  return [...found]
}
/** "{{product}} সম্পর্কে…" with the placeholder filled in. */
const fill = (template, value) => template.replace(/\{\{\s*\w+\s*\}\}/g, value)
/** The fixed parts of a template ("Edited {{date}}" → ["Edited"]), to find it whatever the date looks like. */
const fixedParts = (template) => template.split(/\{\{\s*\w+\s*\}\}/).map((part) => part.trim()).filter(Boolean)

const made = { productId: null, reviewId: null }
const errors = []
let owner = null
let avaToken = null
let benToken = null
let browser = null
let savedCatalog = null // Settings → Catalog before the suite
const admin$ = (path, options = {}) => api(`/api/admin/v1${path}`, { token: owner, ...options })
const ava$ = (path, options = {}) => api(`/api/v1${path}`, { token: avaToken, ...options })
const ben$ = (path, options = {}) => api(`/api/v1${path}`, { token: benToken, ...options })
const reviewsOfRun = async (extra = '') => (await admin$(`/reviews?search=${encodeURIComponent(marker)}&per_page=50${extra}`)).body?.data ?? []
const publicProduct = async () => (await api(`/api/v1/products/${made.productId}`)).body?.data
/** Ava's review on the suite's product, from the API (her my-review item). */
const avasReview = async () => ((await ava$(`/me/reviews?product_id=${made.productId}`)).body?.data ?? [])[0] ?? null
/** Audit entries "review.edited_by_customer" for the suite's review. */
const editAudits = async () =>
  ((await admin$(`/audit?action=${encodeURIComponent('review.edited_by_customer')}&subject_type=review&subject_id=${made.reviewId}&per_page=50`)).body?.data ?? []).filter(
    (entry) => entry.action === 'review.edited_by_customer' && entry.subject_id === made.reviewId,
  )
const setCatalog = (catalog) => admin$('/settings', { method: 'PATCH', body: { catalog } })
const customerToken = async (account) => (await api('/api/v1/auth/login', { method: 'POST', body: { email: account.email, password: account.password } })).body?.data?.tokens?.access_token

try {
  owner = (await api('/api/admin/v1/auth/login', { method: 'POST', body: { email: ADMIN_USER.email, password: ADMIN_USER.password } })).body?.data?.tokens?.access_token
  if (!owner) throw new Error('the demo Owner could not sign in to the API')
  savedCatalog = (await admin$('/settings')).body?.data?.catalog ?? null
  if (!savedCatalog || !('review_photos_enabled' in savedCatalog)) throw new Error(`the API has no catalog.review_photos_enabled setting (phase 22 not migrated?): ${JSON.stringify(savedCatalog)}`)
  avaToken = await customerToken(SHOPPER)
  benToken = await customerToken(SHOPPER_2)
  if (!avaToken || !benToken) throw new Error('Ava or Ben could not sign in to the API')
  // Phase 24 API present? An empty PATCH of a review that doesn't exist answers 404 (405 when the route is missing).
  const probe = await ava$('/me/reviews/0', { method: 'PATCH', body: {} })
  if (probe.status === 405) throw new Error('PATCH /api/v1/me/reviews/{id} answered 405 (phase 24 API not built yet?)')
  browser = await launch()
  await runChecks()
} catch (error) {
  log(false, `suite stopped early: ${error.message.split('\n')[0]}`)
} finally {
  await cleanup().catch((error) => log(false, `cleanup failed: ${error.message.split('\n')[0]}`))
  await browser?.close().catch(() => {})
  log(errors.length === 0, `no page errors ${JSON.stringify(errors)}`)
  report.done()
}

// ---------------------------------------------------------------- Photos made for the suite
async function makePhotos() {
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 } })
  const page = await context.newPage()
  const box = async (width, height, colours) => {
    await page.setContent(`<body style="margin:0"><div id="box" style="width:${width}px;height:${height}px;background:linear-gradient(135deg, ${colours.join(', ')})"></div></body>`)
    return page.locator('#box').screenshot({ type: 'png' })
  }
  const photos = {
    green: { name: 'kettle-side.png', mimeType: 'image/png', buffer: await box(800, 600, ['#065f46', '#a7f3d0']) },
    orange: { name: 'kettle-lid.png', mimeType: 'image/png', buffer: await box(600, 800, ['#c2410c', '#fed7aa']) },
    blue: { name: 'kettle-base.png', mimeType: 'image/png', buffer: await box(500, 500, ['#1e3a8a', '#bfdbfe']) },
  }
  await context.close()
  return photos
}

// ---------------------------------------------------------------- Checks
async function runChecks() {
  const axe = async (page, name) => {
    const violations = await axeViolations(page)
    log(violations.length === 0, `axe ${name}: ${violations.join(', ') || 'no violations'}`)
  }
  /** One part of the suite: a failure is reported and the next part still runs. */
  async function part(name, body) {
    try {
      await body()
    } catch (error) {
      log(false, `${name} stopped early: ${error.message.split('\n')[0]}`)
    }
  }
  async function newPage(viewport = { width: 1280, height: 900 }) {
    const context = await browser.newContext({ viewport, bypassCSP: true })
    context.setDefaultTimeout(15000)
    return watchErrors(await context.newPage(), errors)
  }
  async function adminPage() {
    const admin = await newPage({ width: 1440, height: 900 })
    await adminSignIn(admin, ADMIN_USER)
    await admin.getByRole('heading', { name: 'Overview' }).waitFor()
    return admin
  }
  /**
   * A customer signed in (English sign-in page) in a fresh browser (the store's answers may be cached for a minute in
   * one browser). After sign-in the account's language wins over the cookie (phase 13), so Bangla is chosen with the
   * header switch, as a shopper would. Clean-up resets Ava's language.
   */
  async function signedIn(account, path, { lang = null, viewport } = {}) {
    const page = await newPage(viewport)
    await storefrontSignIn(page, account)
    if (path) await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' })
    if (lang === 'bn') {
      await page.locator('.site-header').getByRole('button', { name: 'বাংলা', exact: true }).click()
      await page.waitForFunction(() => document.documentElement.lang === 'bn', null, { timeout: 15000 })
      await page.waitForLoadState('networkidle')
    }
    return page
  }
  /** A visitor on the suite's product page, in a fresh browser (the product's answers may be cached for a minute in one browser). */
  async function visitorOnProduct() {
    const page = await newPage()
    await page.goto(`${BASE}/products/${made.productId}`, { waitUntil: 'networkidle' })
    await page.locator('#reviews').waitFor({ timeout: 15000 }).catch(() => {})
    return page
  }
  /** Ava on My reviews, with the suite's card on screen. */
  async function myReviews(options) {
    const page = await signedIn(SHOPPER, '/account/reviews', options)
    await cardOf(page).waitFor({ timeout: 15000 }).catch(() => {})
    return page
  }
  /** The suite's review card: the (outermost) list item or article with the product's heading. */
  const cardOf = (page) => page.locator('article, li').filter({ has: page.getByRole('heading', { name: productName, exact: true }) }).first()
  const editButton = (card) => card.getByRole('button', { name: `Edit your review of ${productName}`, exact: true })
  const formOf = (card) => card.locator('form').first()
  const commentBox = (form) => form.locator('textarea').first()
  const titleBox = (form) => form.getByRole('textbox', { name: /^Title/ }).first()
  const checkedRating = (form) => form.locator('input[type="radio"]:checked').first().inputValue({ timeout: 2000 }).catch(() => null)
  const badge = (card, text) => card.getByText(text, { exact: true })
  const notice = (page, text) => page.locator('[role="status"], [aria-live="polite"]').filter({ hasText: text })
  const dialogWith = (page, text) => page.getByRole('dialog').filter({ hasText: text })
  const previews = (form) => form.getByRole('button', { name: /^Remove photo \d+$/ })
  const ownerImages = (card) => card.locator('img[src*="/api/shop/me/reviews/"]')
  const PENDING_NOTE = 'Your edited review will be checked before it shows in the store again.'
  const SAVED = 'Your changes were saved.'
  const AFTER_APPROVAL = 'It will show in the store again after approval.'
  const focusedHeading = (page) =>
    page.evaluate(() => {
      const element = document.activeElement
      return element && (/^H[1-6]$/.test(element.tagName) || element.getAttribute('role') === 'heading') ? element.textContent.trim().slice(0, 120) : null
    })
  const fits = async (page, name) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(300)
    const overflow = await sidewaysOverflow(page)
    log(overflow <= 0, `390px ${name}: no sideways scroll (${overflow}px)${overflow > 0 ? ` — sticks out: ${await overflowCulprits(page)}` : ''}`)
    await page.setViewportSize({ width: 1280, height: 900 })
  }
  /** Picks n stars in the form (the visible star label, as a shopper clicks it; the radio itself as a fallback). */
  async function pickStars(form, n) {
    const label = form.locator(`label[for$="-rating-${n}"]`)
    if ((await label.count()) > 0) await label.first().click()
    else await form.getByRole('radio', { name: new RegExp(`^${n} stars?$`) }).first().check({ force: true })
    return (await checkedRating(form)) === String(n)
  }
  /** Opens the edit form on the card; resolves the form. */
  async function openEdit(card) {
    await editButton(card).click()
    const form = formOf(card)
    await form.waitFor({ timeout: 10000 })
    return form
  }
  /** Clicks "Save changes" and waits for the storefront's PATCH answer: { status, contentType, body } (null when none). */
  async function save(page, form) {
    const answer = page.waitForResponse((response) => ME_REVIEW.test(new URL(response.url()).pathname) && response.request().method() === 'PATCH', { timeout: 30000 }).catch(() => null)
    await form.getByRole('button', { name: 'Save changes', exact: true }).click()
    const response = await answer
    if (!response) return null
    return { status: response.status(), contentType: response.request().headers()['content-type'] ?? '', body: await response.json().catch(() => null) }
  }

  const photos = await makePhotos()

  // ---------- 0. Settings and the suite's product ----------
  const settingsAnswer = await setCatalog({ reviews_require_approval: true, review_photos_enabled: false })
  log(settingsAnswer.status === 200, `Settings → Catalog: reviews wait for approval, photos off (${settingsAnswer.status})`)
  const created = await admin$('/products', {
    method: 'POST',
    body: { name: productName, category: 'home-decoration', price: 24, stock_quantity: 40, status: 'active', sku: `E2E-EDR-${run}`.toUpperCase(), brand: 'NestWorks', weight: 900 },
  })
  made.productId = created.body?.data?.id ?? null
  log(created.status === 201 && Boolean(made.productId), `the suite's product (#${made.productId}, ${productName})`)
  if (!made.productId) throw new Error('the test product could not be made')

  // ---------- 1. Ava's 3-star review, approved: 3 stars, 1 review ----------
  await part('a published 3-star review', async () => {
    const written = await ava$(`/products/${made.productId}/reviews`, { method: 'POST', body: { rating: 3, title: title1, comment: text1 } })
    made.reviewId = written.body?.data?.id ?? (await avasReview())?.id ?? null
    log(written.status === 201 && written.body?.data?.status === 'pending' && Boolean(made.reviewId), `Ava writes a 3-star review through the API: ${written.status} ${written.body?.data?.status} (#${made.reviewId})`)
    if (!made.reviewId) throw new Error('the review was not written')
    const approved = await admin$(`/reviews/${made.reviewId}`, { method: 'PATCH', body: { status: 'approved' } })
    log(approved.status === 200, `staff approve it (${approved.status})`)

    const detail = await publicProduct()
    const publicReview = detail?.reviews?.find((row) => row.id === made.reviewId)
    log(Number(detail?.rating_average) === 3 && detail?.review_count === 1, `API: the product has 3 stars and 1 review (rating_average ${detail?.rating_average}, review_count ${detail?.review_count})`)
    const mine = await avasReview()
    const adminItem = (await reviewsOfRun()).find((row) => row.id === made.reviewId)
    log(
      publicReview && 'edited_at' in publicReview && publicReview.edited_at === null && mine && 'edited_at' in mine && mine.edited_at === null && adminItem && 'edited_at' in adminItem && adminItem.edited_at === null,
      `edited_at is null in the public, my-review and admin shapes (${publicReview?.edited_at}, ${mine?.edited_at}, ${adminItem?.edited_at})`,
    )

    const visitor = await visitorOnProduct()
    const rating = visitor.locator('.product-details__rating')
    log(await visible(rating.getByRole('img', { name: /^Rated 3(\.0)? out of 5$/ })), 'the product page shows "Rated 3.0 out of 5"')
    log(await visible(rating.getByText(/^1 reviews?$/)), 'and 1 review')
    log((await visitor.locator('#reviews').getByText(EDITED).count()) === 0, 'the public review has no "Edited" yet')
    await visitor.context().close()

    // The "already reviewed" note now offers editing.
    const shop = await signedIn(SHOPPER, `/products/${made.productId}`)
    const link = shop.locator('#reviews').getByRole('link', { name: 'See or edit it in My reviews', exact: true })
    log((await visible(link)) && (await link.first().getAttribute('href')) === '/account/reviews', `product page: "See or edit it in My reviews" links to /account/reviews (${await link.first().getAttribute('href').catch(() => null)})`)
    await shop.context().close()
  })

  // ---------- 2 + 3. My reviews → Edit review: prefilled, Cancel, Escape; then 5 stars and new text ----------
  await part('edit and save (approval on)', async () => {
    if (!made.reviewId) throw new Error('no review to edit')
    const page = await myReviews()
    const card = cardOf(page)
    log(await visible(editButton(card)), `the card has "Edit your review of ${productName}"`)
    log((await card.getByText(EDITED).count()) === 0, 'not edited yet: no "Edited …" on the card')

    let form = await openEdit(card)
    log((await checkedRating(form)) === '3', `the form is prefilled: 3 stars (${await checkedRating(form)})`)
    log((await titleBox(form).inputValue().catch(() => null)) === title1, `the title "${await titleBox(form).inputValue().catch(() => null)}"`)
    log((await commentBox(form).inputValue().catch(() => null)) === text1, 'the text')
    log((await form.locator('input[type="file"]').count()) === 0, 'photos are off: no photo field')
    log((await form.getByRole('button', { name: 'Save changes', exact: true }).count()) === 1 && (await form.getByRole('button', { name: 'Cancel', exact: true }).count()) === 1, '"Save changes" and "Cancel"')
    // The open form's textarea holds the same text (as its content), so only the card's own text element is checked.
    log((await card.locator('.my-reviews__comment').filter({ hasText: text1 }).filter({ visible: true }).count()) === 0, "the form replaces the card's text in place")
    await axe(page, 'My reviews with the edit form open')

    // Cancel without changes: closes at once, focus back on the Edit button.
    await form.getByRole('button', { name: 'Cancel', exact: true }).click()
    await form.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
    log((await card.locator('form').count()) === 0 && (await dialogWith(page, 'Discard your changes?').count()) === 0, 'Cancel with no change closes the form without asking')
    await page.waitForTimeout(150)
    log(await editButton(card).evaluate((element) => element === document.activeElement).catch(() => false), 'and the focus is back on the Edit button')
    log(await visible(card.getByText(text1, { exact: true })), 'the card shows its text again')

    // Escape after a change: the discard question; "Keep editing" keeps the change.
    form = await openEdit(card)
    await commentBox(form).fill(textDraft)
    await commentBox(form).press('Escape')
    const discard = dialogWith(page, 'Discard your changes?')
    log(await visible(discard), 'Escape with a change asks "Discard your changes?"')
    log((await discard.getByRole('button', { name: 'Discard', exact: true }).count()) === 1 && (await discard.getByRole('button', { name: 'Keep editing', exact: true }).count()) === 1, 'with "Discard" and "Keep editing"')
    await discard.getByRole('button', { name: 'Keep editing', exact: true }).click()
    await discard.first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
    log(!(await discard.first().isVisible().catch(() => false)) && (await commentBox(form).inputValue().catch(() => null)) === textDraft, '"Keep editing": the form is still open with the changed text')

    // 5 stars, a new title and text; approval is on, so the note says it will be checked.
    log(await pickStars(form, 5), '5 stars chosen')
    await titleBox(form).fill(title2)
    await commentBox(form).fill(text2)
    log(await visible(card.getByText(PENDING_NOTE, { exact: true })), `the note "${PENDING_NOTE}"`)
    const answer = await save(page, form)
    const review = answer?.body?.review ?? {}
    const allowed = new Set(['id', 'status', 'rating', 'title', 'comment', 'date', 'editedAt', 'verifiedPurchase', 'product', 'photos'])
    log(answer?.status === 200 && answer.contentType.startsWith('application/json'), `"Save changes" sends JSON to PATCH /api/shop/me/reviews/{id} (${answer?.status}, ${answer?.contentType.split(';')[0]})`)
    log(
      review.status === 'pending' && review.rating === 5 && typeof review.editedAt === 'string' && !Number.isNaN(Date.parse(review.editedAt)) && Object.keys(review).every((key) => allowed.has(key)),
      `the storefront's answer is { review } with editedAt, allow-listed (keys ${Object.keys(review).join(', ')})`,
    )
    log(await visible(notice(page, SAVED)), `"${SAVED}"`)
    log(await visible(notice(page, AFTER_APPROVAL)), `"${AFTER_APPROVAL}"`)
    await form.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {})
    log(await visible(badge(card, 'Waiting for approval')), 'the badge says "Waiting for approval"')
    log((await visible(card.getByText(text2))) && (await visible(card.getByText(title2))), 'the card shows the new title and text')
    log(await visible(card.getByText(EDITED)), `"Edited …" is shown (${(await card.getByText(EDITED).first().innerText().catch(() => '')).trim()})`)
    await page.waitForTimeout(300)
    const heading = await focusedHeading(page)
    log(heading === productName, `the focus is on the card's heading ("${heading}")`)
    await page.context().close()

    // The store, the API and the audit log.
    const detail = await publicProduct()
    log(detail?.review_count === 0 && !detail?.reviews?.some((row) => row.id === made.reviewId), `API: the store no longer lists it (review_count ${detail?.review_count})`)
    const visitor = await visitorOnProduct()
    log((await visitor.locator('#reviews').getByText(text1).count()) === 0 && (await visitor.locator('#reviews').getByText(text2).count()) === 0, 'the public product page lists neither the old nor the new text')
    await visitor.context().close()
    const mine = await avasReview()
    log(mine?.status === 'pending' && mine.rating === 5 && mine.comment === text2 && mine.title === title2 && typeof mine.edited_at === 'string', `API: pending, 5 stars, the new text, edited_at ${mine?.edited_at}`)
    const audits = await editAudits()
    const latest = audits[0]
    log(
      audits.length === 1 && latest.changes?.before?.rating === 3 && latest.changes?.after?.rating === 5 && latest.changes?.before?.status === 'approved' && latest.changes?.after?.status === 'pending',
      `audited as review.edited_by_customer, before → after: ${JSON.stringify(latest?.changes?.before ?? null)} → ${JSON.stringify(latest?.changes?.after ?? null)} (${audits.length} entries)`,
    )
    log(JSON.stringify(latest?.changes?.before ?? {}).includes(SHOPPER.email), 'the audit names the author (before.customer_email)')
  })

  // ---------- 4. Admin: "Edited" badge, the Edited filter, approve → 5 stars ----------
  await part('admin', async () => {
    if (!made.reviewId) throw new Error('no review')
    const admin = await adminPage()
    await admin.goto(`${BASE}/admin/reviews?q=${marker}`, { waitUntil: 'networkidle' })
    const row = admin.locator('tbody tr').filter({ hasText: text2 })
    await row.first().waitFor({ timeout: 15000 }).catch(() => {})
    log(await visible(row.getByText('Edited', { exact: true })), 'admin Reviews: the "Edited" badge')
    log(/Edited by the customer on /.test(await row.first().evaluate((element) => element.outerHTML).catch(() => '')), 'with "Edited by the customer on {date}" (tooltip / description)')

    const filtered = admin.waitForRequest((request) => /\/api\/admin\/reviews\?/.test(request.url()) && /[?&]edited=(true|1)\b/.test(request.url()), { timeout: 15000 }).catch(() => null)
    const select = admin.locator('select').filter({ has: admin.locator('option', { hasText: /edited/i }) }).first()
    await select.selectOption({ label: (await select.locator('option', { hasText: /edited/i }).first().innerText()).trim() })
    log(Boolean(await filtered), 'the Edited filter asks the server for edited reviews (edited=…)')
    await admin.waitForLoadState('networkidle')
    await row.first().waitFor({ timeout: 15000 }).catch(() => {})
    const rows = admin.locator('tbody tr')
    const total = await rows.count()
    const withBadge = await rows.filter({ has: admin.getByText('Edited', { exact: true }) }).count()
    log((await row.count()) === 1 && total === withBadge, `the Edited filter lists it, and only edited reviews (${withBadge} of ${total} rows have the badge)`)
    const apiFiltered = await reviewsOfRun('&edited=1')
    log(apiFiltered.length === 1 && apiFiltered[0].id === made.reviewId && typeof apiFiltered[0].edited_at === 'string', `API edited=1: the suite's review with edited_at (${apiFiltered.length})`)
    await axe(admin, 'admin Reviews with the Edited filter')

    await row.getByRole('button', { name: /^Approve the review by / }).click()
    log(await visible(admin.getByRole('status').filter({ hasText: 'was approved' })), 'Approve: notice')
    await admin.context().close()

    const detail = await publicProduct()
    const publicReview = detail?.reviews?.find((entry) => entry.id === made.reviewId)
    log(Number(detail?.rating_average) === 5 && detail?.review_count === 1 && typeof publicReview?.edited_at === 'string', `API: 5 stars, 1 review, the public review has edited_at (${detail?.rating_average}, ${detail?.review_count}, ${publicReview?.edited_at})`)
    const visitor = await visitorOnProduct()
    log(await visible(visitor.locator('.product-details__rating').getByRole('img', { name: /^Rated 5(\.0)? out of 5$/ })), 'the product page shows "Rated 5.0 out of 5"')
    const item = visitor.locator('#reviews li').filter({ hasText: text2 }).first()
    log(await visible(item), 'the public page lists the edited review')
    log(await visible(item.getByText(EDITED)), `with "Edited …" (${(await item.getByText(EDITED).first().innerText().catch(() => '')).trim()})`)
    await visitor.context().close()
  })

  // ---------- 5. Approval off, no photos: published at once ----------
  await part('edit with approval off', async () => {
    if (!made.reviewId) throw new Error('no review')
    const off = await setCatalog({ reviews_require_approval: false, review_photos_enabled: false })
    log(off.status === 200, `Settings → Catalog: approval off (${off.status})`)
    const before = await avasReview()
    const page = await myReviews()
    const card = cardOf(page)
    log(await visible(badge(card, 'Published')), 'the review is "Published"')
    const form = await openEdit(card)
    await commentBox(form).fill(text3)
    await page.waitForTimeout(200)
    log((await card.getByText(PENDING_NOTE, { exact: true }).count()) === 0, 'no "will be checked" note (approval off, no photos, published)')
    const answer = await save(page, form)
    log(answer?.status === 200 && answer.body?.review?.status === 'approved', `saved: ${answer?.status} ${answer?.body?.review?.status}`)
    log(await visible(notice(page, SAVED)), `"${SAVED}"`)
    log((await notice(page, AFTER_APPROVAL).count()) === 0 && (await page.getByText(/after approval/).count()) === 0, 'no "after approval" note')
    await form.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {})
    log((await visible(badge(card, 'Published'))) && (await visible(card.getByText(text3))), 'the card: "Published", the new text')
    await page.context().close()

    const mine = await avasReview()
    log(mine?.status === 'approved' && mine.comment === text3 && typeof mine.edited_at === 'string' && Date.parse(mine.edited_at) >= (Date.parse(before?.edited_at) || 0), `API: approved, edited_at moved on (${before?.edited_at} → ${mine?.edited_at})`)
    const visitor = await visitorOnProduct()
    log(await visible(visitor.locator('#reviews').getByText(text3)), 'a fresh browser: the public page shows the new text at once')
    log((await visitor.locator('#reviews').getByText(text2).count()) === 0, 'and not the old one')
    await visitor.context().close()
  })

  // ---------- 6. Photos on: 2 added through the form → pending; then only 1 more allowed ----------
  await part('add photos', async () => {
    if (!made.reviewId) throw new Error('no review')
    const on = await setCatalog({ reviews_require_approval: false, review_photos_enabled: true })
    log(on.status === 200, `Settings → Catalog: photos on, approval still off (${on.status})`)
    let page = await myReviews()
    let card = cardOf(page)
    let form = await openEdit(card)
    const input = form.locator('input[type="file"]')
    log((await input.count()) === 1, 'the edit form has the photo field')
    await input.setInputFiles([photos.green, photos.orange])
    await previews(form).nth(1).waitFor({ timeout: 10000 }).catch(() => {})
    log((await previews(form).count()) === 2, `2 photos chosen: 2 previews (${await previews(form).count()})`)
    log(await visible(card.getByText(PENDING_NOTE, { exact: true })), 'photos added: the note says it will be checked, although approval is off')
    const answer = await save(page, form)
    log(answer?.status === 200 && answer.contentType.startsWith('multipart/form-data'), `sent as multipart/form-data (${answer?.status}, ${answer?.contentType.split(';')[0]})`)
    log((await visible(notice(page, SAVED))) && (await visible(notice(page, AFTER_APPROVAL))), `"${SAVED}" + "${AFTER_APPROVAL}"`)
    await form.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {})
    log(await visible(badge(card, 'Waiting for approval')), 'the badge says "Waiting for approval"')
    await ownerImages(card).nth(1).waitFor({ timeout: 10000 }).catch(() => {})
    log((await ownerImages(card).count()) === 2, `the card shows 2 photos (${await ownerImages(card).count()})`)
    await page.context().close()
    const mine = await avasReview()
    log(mine?.status === 'pending' && mine.photos?.length === 2, `API: pending with 2 photos (${mine?.status}, ${mine?.photos?.length})`)

    // The next edit allows only 1 more.
    page = await myReviews()
    card = cardOf(page)
    form = await openEdit(card)
    log(await visible(form.getByText('You can add 1 more photo.', { exact: false })), '"You can add 1 more photo."')
    await form.locator('input[type="file"]').setInputFiles([photos.blue, photos.green])
    await page.waitForTimeout(500)
    log((await previews(form).count()) <= 1, `2 more chosen: at most 1 is taken (${await previews(form).count()} previews)`)
    await form.getByRole('button', { name: 'Cancel', exact: true }).click()
    const discard = dialogWith(page, 'Discard your changes?')
    if (await visible(discard, 3000)) await discard.getByRole('button', { name: 'Discard', exact: true }).click()
    await form.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
    log((await card.locator('form').count()) === 0, 'Cancel (and "Discard") closes the form')
    await page.context().close()
    const after = await avasReview()
    log(after?.photos?.length === 2 && after.status === 'pending', `nothing was saved: still 2 photos, pending (${after?.photos?.length}, ${after?.status})`)
  })

  // ---------- 7. An unchanged save ----------
  await part('unchanged save', async () => {
    if (!made.reviewId) throw new Error('no review')
    const before = await avasReview()
    const auditsBefore = (await editAudits()).length
    const page = await myReviews()
    const card = cardOf(page)
    const form = await openEdit(card)
    const answer = await save(page, form)
    log(!answer || answer.status === 200, `"Save changes" without a change: ${answer ? answer.status : 'nothing sent'}`)
    await form.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {})
    log(await visible(badge(card, 'Waiting for approval')), 'the badge stays "Waiting for approval"')
    await page.context().close()
    const direct = await ava$(`/me/reviews/${made.reviewId}`, { method: 'PATCH', body: { rating: before?.rating, title: before?.title, comment: before?.comment } })
    log(direct.status === 200 && direct.body?.data?.status === before?.status && direct.body?.data?.edited_at === before?.edited_at, `API: the same values again → 200, status and edited_at unchanged (${direct.status}, ${direct.body?.data?.status}, ${direct.body?.data?.edited_at})`)
    const after = await avasReview()
    const auditsAfter = (await editAudits()).length
    log(after?.status === before?.status && after?.edited_at === before?.edited_at && after?.photos?.length === before?.photos?.length, `nothing changed (status ${after?.status}, edited_at ${after?.edited_at})`)
    log(auditsAfter === auditsBefore, `no new audit entry (${auditsBefore} → ${auditsAfter})`)
  })

  // ---------- 8. Another customer ----------
  await part("Ben and Ava's review", async () => {
    if (!made.reviewId) throw new Error('no review')
    const before = await avasReview()
    const ben = await ben$(`/me/reviews/${made.reviewId}`, { method: 'PATCH', body: { rating: 1, comment: `Not my review but trying to change it, ${marker}.` } })
    log(ben.status === 404, `Ben's PATCH of Ava's review answers ${ben.status} (404 expected)`)
    const after = await avasReview()
    log(after?.comment === before?.comment && after?.rating === before?.rating && after?.edited_at === before?.edited_at, "Ava's review is unchanged")
  })

  // ---------- 9. Bangla ----------
  await part('Bangla', async () => {
    const page = await myReviews({ lang: 'bn', viewport: { width: 1280, height: 900 } })
    const card = cardOf(page)
    const editTemplates = banglaFor(/^Edit your review of \{\{\s*\w+\s*\}\}$/)
    const editedTemplates = banglaFor(/^Edited \{\{\s*\w+\s*\}\}$/)
    const saveWords = banglaFor('Save changes')

    const cardText = (await card.innerText().catch(() => '')).replace(/\s+/g, ' ')
    log(
      editedTemplates.length > 0 && editedTemplates.some((template) => fixedParts(template).every((part) => cardText.includes(part))) && !EDITED.test(cardText),
      `"Edited …" is in Bangla (${editedTemplates.join(' / ') || 'not found in the locale files'})`,
    )
    if (editTemplates.length === 0) throw new Error('no Bangla for "Edit your review of {{product}}" in the locale files')
    let edit = null
    for (const template of editTemplates) {
      const candidate = card.getByRole('button', { name: fill(template, productName), exact: true })
      if ((await candidate.count()) > 0) edit = candidate
    }
    log(Boolean(edit) && (await editButton(card).count()) === 0, `the Edit button is in Bangla (${editTemplates.map((template) => fill(template, '…')).join(' / ')})`)
    if (!edit) throw new Error('the Bangla Edit button was not found')
    await edit.first().click()
    const form = formOf(card)
    await form.waitFor({ timeout: 10000 })
    const buttons = (await form.getByRole('button').allInnerTexts()).map((text) => text.trim())
    log(
      saveWords.length > 0 && buttons.some((text) => saveWords.includes(text)) && !buttons.includes('Save changes'),
      `the Save button is in Bangla (${saveWords.join(' / ') || 'not found in the locale files'}; buttons: ${buttons.join(' | ')})`,
    )
    await fits(page, 'My reviews in Bangla with the edit form open')
    await axe(page, 'My reviews in Bangla with the edit form open')
    await page.context().close()
  })
}

// ---------------------------------------------------------------- Cleanup
async function cleanup() {
  if (!owner) return
  const problems = []
  const attempt = async (name, body) => {
    try {
      await body()
    } catch (error) {
      problems.push(`${name}: ${error.message.split('\n')[0]}`)
    }
  }
  await attempt('reviews', async () => {
    // Every review on the suite's product (their photo files go with them, after the transaction commits).
    for (const row of await reviewsOfRun()) {
      const deleted = await admin$(`/reviews/${row.id}`, { method: 'DELETE' })
      if (![200, 204].includes(deleted.status)) throw new Error(`DELETE review ${row.id} answered ${deleted.status}`)
    }
  })
  await attempt('product', async () => {
    if (!made.productId) return
    // Parked as a Draft first, like catalog.mjs.
    await admin$(`/products/${made.productId}`, { method: 'PATCH', body: { status: 'draft' } })
    const deleted = await admin$(`/products/${made.productId}`, { method: 'DELETE' })
    if (![200, 204].includes(deleted.status)) throw new Error(`DELETE product ${made.productId} answered ${deleted.status}`)
  })
  await attempt('catalog settings', async () => {
    if (!savedCatalog) return
    const answer = await setCatalog(savedCatalog)
    if (answer.status !== 200) throw new Error(`PATCH settings answered ${answer.status}`)
  })
  // Saved carts, and Ava's language (the Bangla part saved bn to her account).
  await attempt('saved carts and language', async () => {
    await clearSavedCart(SHOPPER)
    await clearSavedCart(SHOPPER_2)
  })

  const catalog = (await admin$('/settings')).body?.data?.catalog
  const leftReviews = (await reviewsOfRun()).length
  const leftProducts = ((await admin$(`/products?search=${encodeURIComponent(marker)}`)).body?.data ?? []).length
  const settingsBack = JSON.stringify(catalog) === JSON.stringify(savedCatalog)
  log(
    problems.length === 0 && settingsBack && leftReviews === 0 && leftProducts === 0,
    `cleanup: the suite's reviews and product removed, Settings → Catalog as before${problems.length || !settingsBack || leftReviews || leftProducts ? ` — left: ${[...problems, `catalog ${JSON.stringify(catalog)}`, `${leftReviews} reviews`, `${leftProducts} products`].join('; ')}` : ''}`,
  )
}
