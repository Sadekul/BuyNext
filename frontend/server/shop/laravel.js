import { laravel, laravelImage, laravelMultipart, laravelPdf, pick } from '../http.js'
import { serverMessage } from '../i18n.js'
import { productCards } from './productCard.js'
import { fromBangladeshAddress, fromCod, fromCodTotals, fromMethodDelivery, fromOrderDelivery, fromOrderEta, fromZone, isBangladesh, toBangladeshAddress, toPlaceIds } from './bangladesh.js'

/*
 * Shopping with BuyNest's Laravel API (docs/backend/PHASE2_CONTRACT.md):
 * cart pricing, orders, and the guest order lookup.
 *
 * The API speaks snake_case with money as decimal strings ("21.08"); the
 * storefront gets camelCase with money as numbers, the same shapes its demo
 * orders use. Only listed fields are copied in either direction, so the
 * browser can't send prices (the server prices everything) and never sees
 * more than it needs.
 *
 * Every function resolves to { ok: true, status, data } or
 * { ok: false, status, body } (body is safe to send to the browser).
 */

const money = (value) => (value === null || value === undefined ? null : Number(value))
const str = (value) => (typeof value === 'string' ? value : undefined)
const camelKey = (key) => key.replace(/_([a-z0-9])/g, (_, letter) => letter.toUpperCase())
/** "shipping_address.postal_code" → "shippingAddress.postalCode" (form field paths). */
export const camelPath = (field) => field.split('.').map(camelKey).join('.')

// ---- browser → API ----

const toQuantity = (value) => (Number.isInteger(value) ? value : Number.parseInt(value, 10))
const trimmed = (value, max) => str(value)?.trim().slice(0, max)

/**
 * Phase 10: what the shopper chose for a gift card line (the amount, and who
 * receives it). The amount is a choice, not a price: the API checks it
 * against the product's amounts and limits, and prices the line itself.
 */
export function toGiftCard(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const amount = Number(raw.amount)
  return {
    amount: Number.isFinite(amount) && amount > 0 ? amount.toFixed(2) : null,
    recipient_name: trimmed(raw.recipientName, 100) ?? null,
    recipient_email: trimmed(raw.recipientEmail, 254) ?? null,
    message: trimmed(raw.message, 500) || null,
  }
}

// variant_id (phase 5) only when the line names one: lines without it are sent as before.
// gift_card (phase 10) only on gift card lines.
const toItems = (items) =>
  (Array.isArray(items) ? items.slice(0, 50) : []).map((item) => {
    const variantId = toQuantity(item?.variantId)
    const giftCard = toGiftCard(item?.giftCard)
    return {
      product_id: toQuantity(item?.productId),
      ...(Number.isInteger(variantId) && variantId > 0 && { variant_id: variantId }),
      quantity: toQuantity(item?.quantity),
      ...(giftCard && { gift_card: giftCard }),
    }
  })

/** Phase 10: a gift card code typed at checkout (letters, digits, dashes, spaces), or undefined. */
const toGiftCardCode = (value) => {
  const code = str(value)?.trim().toUpperCase().slice(0, 40)
  return code && /^[A-Z0-9 -]{4,40}$/.test(code) ? code : undefined
}

const toAddress = (address) =>
  address && typeof address === 'object'
    ? {
        first_name: str(address.firstName),
        last_name: str(address.lastName),
        line1: str(address.line1),
        line2: str(address.line2) || null,
        city: str(address.city),
        state: str(address.state),
        postal_code: str(address.postalCode),
        country: str(address.country),
        // Phase 14: a Bangladesh address names its division, district and area (the API fills city and state).
        ...toBangladeshAddress(address),
      }
    : null

// ---- API → browser ----

export const fromAddress = (raw) =>
  raw && {
    firstName: raw.first_name ?? '',
    lastName: raw.last_name ?? '',
    line1: raw.line1 ?? '',
    line2: raw.line2 ?? '',
    city: raw.city ?? '',
    state: raw.state ?? '',
    postalCode: raw.postal_code ?? '',
    country: raw.country ?? '',
    // Phase 14: a Bangladesh address's place ids and names (both languages).
    ...fromBangladeshAddress(raw),
  }

export const fromTotals = (raw = {}) => ({
  itemCount: raw.item_count ?? 0,
  subtotal: money(raw.subtotal) ?? 0,
  discount: money(raw.discount) ?? 0,
  shipping: money(raw.shipping) ?? 0,
  tax: money(raw.tax) ?? 0,
  total: money(raw.total) ?? 0,
  // Orders (phase 3): what was paid (invoices) and refunded (credit memos). Carts have neither.
  ...(raw.paid !== undefined && { paid: money(raw.paid) ?? 0 }),
  ...(raw.refunded !== undefined && { refunded: money(raw.refunded) ?? 0 }),
  // Phase 6: what the customer group's discount took off (already inside the subtotal).
  ...(raw.group_discount !== undefined && { groupDiscount: money(raw.group_discount) ?? 0 }),
  // Phase 10: what a gift card pays of the total, and what is left to pay by another method.
  ...(raw.gift_card !== undefined && raw.gift_card !== null && { giftCard: money(raw.gift_card) ?? 0 }),
  ...(raw.amount_due !== undefined && raw.amount_due !== null && { amountDue: money(raw.amount_due) ?? 0 }),
  // Phase 11: what reward points pay of the total (after tax, before a gift card).
  ...(raw.reward_points !== undefined && raw.reward_points !== null && { rewardPoints: money(raw.reward_points) ?? 0 }),
  // Phase 14: the cash on delivery fee, the advance paid online, and the cash collected on delivery.
  ...fromCodTotals(raw),
})

const wholePoints = (value) => (Number.isInteger(value) ? value : Number.parseInt(value, 10) || 0)

/**
 * Phase 11: the signed-in customer's reward points on this cart (null for
 * guests, or when the store has points off): balance, the most usable here,
 * what this order would earn, and what is applied.
 */
export const fromCartRewards = (raw) =>
  raw && typeof raw === 'object' && raw.enabled !== false
    ? {
        enabled: true,
        balance: wholePoints(raw.balance),
        pointValue: money(raw.point_value) ?? 0,
        minRedeem: wholePoints(raw.min_redeem),
        maxPoints: wholePoints(raw.max_points),
        earnEstimate: wholePoints(raw.earn_estimate),
        appliedPoints: wholePoints(raw.applied_points),
        appliedAmount: money(raw.applied_amount) ?? 0,
      }
    : null

/** Phase 11: an order's reward points (spent, what they paid, earned once paid), as top-level fields. */
function fromOrderRewards(raw) {
  if (!raw || typeof raw !== 'object') return {}
  return {
    rewardPointsSpent: wholePoints(raw.spent),
    rewardPointsAmount: money(raw.amount) ?? 0,
    rewardPointsEarned: raw.earned === null || raw.earned === undefined ? null : wholePoints(raw.earned),
  }
}

/** Phase 11: reward points to spend (a whole number ≥ 0), or undefined. */
const toRewardPoints = (value) => {
  const points = toQuantity(value)
  return Number.isInteger(points) && points > 0 ? Math.min(points, 100_000_000) : undefined
}

/** Phase 10: a gift card line's recipient and message (never the card's code: it's emailed to the recipient). */
const fromGiftCardLine = (raw) =>
  raw && typeof raw === 'object'
    ? {
        amount: money(raw.amount),
        recipientName: str(raw.recipient_name) ?? '',
        recipientEmail: str(raw.recipient_email) ?? '',
        message: str(raw.message) ?? null,
      }
    : null

/** Phase 10: the gift card applied at checkout: its last 4 characters, what it pays, and what stays on it. */
export const fromAppliedGiftCard = (raw) =>
  raw && typeof raw === 'object'
    ? {
        last4: str(raw.last4) ?? str(raw.code_last4) ?? null,
        applied: money(raw.applied ?? raw.amount) ?? 0,
        balance: money(raw.balance) ?? null,
        remaining: money(raw.balance_after) ?? null,
        expiresAt: str(raw.expires_at) ?? null,
      }
    : null

/** Phase 6: the shopper's customer group as the API names it ({ name, discount_percent }), or null. */
export const fromGroup = (raw) =>
  raw && typeof raw === 'object' && typeof raw.name === 'string' ? { name: raw.name, discountPercent: Number(raw.discount_percent ?? 0) || 0 } : null

/** A cart or order line: the storefront's item shape (title, thumbnail) plus the server's prices. */
export const fromLine = (raw) => ({
  productId: raw.product_id ?? null,
  sku: raw.sku ?? null,
  title: raw.name,
  thumbnail: raw.thumbnail_url ?? null,
  price: money(raw.price),
  discountPercentage: Number(raw.discount_percent ?? 0),
  salePrice: money(raw.sale_price),
  quantity: raw.quantity,
  lineTotal: money(raw.line_total),
  // Phase 5: the variant bought ("Size: M / Color: Red"); lines without one keep their old shape.
  ...(Number.isInteger(raw.variant_id) && { variantId: raw.variant_id, variantLabel: str(raw.variant_label) ?? null }),
  // Phase 6: a customer group's discount on the line. salePrice already includes it;
  // baseSalePrice is the product's own sale price before it.
  ...(Number(raw.group_discount_percent) > 0 && { groupDiscountPercent: Number(raw.group_discount_percent), baseSalePrice: money(raw.base_sale_price) }),
  // Phase 7: the catalog price rule that set the price ("VIP price", "Black Friday"),
  // and the line's share of the cart rules' discount. Older lines have neither.
  ...(typeof raw.price_label === 'string' && raw.price_label.trim() && { priceLabel: raw.price_label.trim().slice(0, 120) }),
  ...(raw.discount !== undefined && raw.discount !== null && { discount: money(raw.discount) ?? 0 }),
  // Phase 10: gift card lines carry the recipient they go to (and need no shipping).
  ...(raw.gift_card && typeof raw.gift_card === 'object' && { giftCard: fromGiftCardLine(raw.gift_card) }),
  ...(raw.type === 'gift_card' && { productType: 'gift_card' }),
})

/** Phase 7: a cart price rule that applied (a typed code, or an automatic rule). */
export const fromAppliedRule = (raw = {}) => ({
  id: raw.id ?? null,
  code: str(raw.code) ?? null,
  label: str(raw.label) ?? str(raw.code) ?? 'Discount',
  automatic: raw.automatic === true,
  discount: money(raw.discount) ?? 0,
  freeShipping: raw.free_shipping === true,
})
const fromAppliedRules = (raw) => (Array.isArray(raw) ? raw.slice(0, 20).map(fromAppliedRule) : [])

const fromProblem = (raw) => ({
  productId: raw.product_id ?? null,
  ...(Number.isInteger(raw.variant_id) && { variantId: raw.variant_id }),
  code: raw.code,
  message: raw.message,
})

/** cart/validate data → the checkout's priced cart. */
export function fromCart(raw = {}) {
  return {
    lines: (raw.lines ?? []).map((line) => ({
      ...fromLine(line),
      stock: line.stock_quantity ?? null,
      minimumOrderQuantity: line.min_order_quantity ?? 1,
      available: line.available === true,
    })),
    problems: (raw.problems ?? []).map(fromProblem),
    coupon: raw.coupon ? pick(raw.coupon, ['code', 'description']) : null,
    couponError: raw.coupon_error ?? null,
    // Phase 7: every cart rule that applied, automatic ones first (each with its label and saving).
    appliedRules: fromAppliedRules(raw.applied_rules),
    // Phase 10: only the methods offered for this cart (table rates by country, weight, and subtotal), each with its price.
    // Phase 14: each with its delivery zone and delivery time in days (zone rates), when the API names them.
    shippingOptions: (raw.shipping_options ?? []).filter((option) => option && option.available !== false).map((option) => ({ id: option.id, label: option.label, eta: option.eta, price: money(option.price), ...fromMethodDelivery(option) })),
    // Phase 10: a cart of gift cards only needs no delivery.
    requiresShipping: raw.shipping_required !== false,
    // Why no delivery method is offered (e.g. no table rate for that country or weight), or null.
    shippingError: str(raw.shipping_error) ?? null,
    giftCard: fromAppliedGiftCard(raw.gift_card),
    giftCardError: str(raw.gift_card_error) ?? null,
    // Phase 4 tax: false when no country was given, so the tax shown is not final (0).
    totals: fromTotals(raw.totals),
    taxEstimated: (raw.tax_estimated ?? raw.totals?.tax_estimated) === true,
    // Phase 6: the group the cart was priced for (General for guests).
    customerGroup: fromGroup(raw.customer_group),
    // Phase 11: "Customers also bought" (product cards, the catalog's shape), and reward points.
    crossSells: productCards(raw.cross_sells, 4),
    rewards: fromCartRewards(raw.rewards),
    rewardPoints: rewardPointsApplied(raw.rewards),
    rewardPointsError: str(raw.reward_points_error) ?? null,
    // Phase 14: the address's delivery zone, and cash on delivery for this cart (only when the API sends them).
    ...(fromZone(raw.delivery_zone, raw.delivery_zone_code) && { deliveryZone: fromZone(raw.delivery_zone, raw.delivery_zone_code) }),
    ...(fromCod(raw.cod) && { cod: fromCod(raw.cod) }),
  }
}

/** { points, amount } of the reward points applied to the cart, or null. */
function rewardPointsApplied(raw) {
  const rewards = fromCartRewards(raw)
  return rewards && rewards.appliedPoints > 0 ? { points: rewards.appliedPoints, amount: rewards.appliedAmount } : null
}

// Tracking links become <a href>: only https addresses get through (never javascript: or http:).
const httpsUrl = (value) => (typeof value === 'string' && /^https:\/\/[^\s]+$/.test(value) ? value : null)

/** ShipmentResource → a shipment, as customers see it. */
export const fromShipment = (raw) => ({
  number: raw.number,
  carrier: raw.carrier,
  carrierLabel: raw.carrier_label ?? raw.carrier,
  trackingNumber: raw.tracking_number ?? null,
  trackingUrl: httpsUrl(raw.tracking_url),
  createdAt: raw.created_at,
  // Phase 18: a courier's delivery progress, only when the API sends it (older answers and manual shipments as before).
  ...fromDelivery(raw),
})

// Phase 18 (docs/backend/PHASE18_CONTRACT.md §1): our normalised delivery statuses ("shipped" = a manual shipment).
export const DELIVERY_STATUSES = ['booked', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'partly_delivered', 'on_hold', 'returned', 'cancelled', 'shipped']
const deliveryStatus = (value) => (DELIVERY_STATUSES.includes(value) ? value : null)

/** One of the shipment's courier updates, as customers see it: status, label, message, when (never the raw status or source). */
const fromShipmentEvent = (raw) => ({
  deliveryStatus: deliveryStatus(raw.delivery_status),
  label: str(raw.label)?.slice(0, 80) ?? null,
  message: str(raw.message)?.slice(0, 500) ?? null,
  occurredAt: str(raw.occurred_at) ?? null,
})

/**
 * Phase 18: `delivery_status`, its translated label, and the courier's updates (oldest first, as the API
 * sends them). Only the four customer keys pass: a courier's fee, the cash collected, its raw status, and
 * staff notes never reach the browser even if an answer carried them.
 */
function fromDelivery(raw) {
  const status = deliveryStatus(raw.delivery_status)
  if (!status) return {}
  const events = (Array.isArray(raw.events) ? raw.events : []).filter((event) => event && typeof event === 'object').slice(-50).map(fromShipmentEvent).filter((event) => event.deliveryStatus && event.occurredAt)
  return { deliveryStatus: status, deliveryStatusLabel: str(raw.delivery_status_label)?.slice(0, 80) ?? null, events }
}
// Phase 12: a 3-letter currency code (an order's, an invoice's), or nothing.
export const currencyCode = (value) => (typeof value === 'string' && /^[A-Za-z]{3}$/.test(value.trim()) ? value.trim().toUpperCase() : undefined)
const withCurrency = (raw) => (currencyCode(raw?.currency) ? { currency: currencyCode(raw.currency) } : {})

export const fromInvoiceSummary = (raw) => ({ number: raw.number, amount: money(raw.amount), createdAt: raw.created_at, ...withCurrency(raw) })
export const fromCreditMemoSummary = (raw) => ({ number: raw.number, total: money(raw.total), createdAt: raw.created_at, ...withCurrency(raw) })

/** InvoiceResource → the printable invoice (customers: no admin name or internal note). */
export function fromInvoice(raw) {
  return {
    number: raw.number,
    orderNumber: raw.order_number,
    amount: money(raw.amount),
    createdAt: raw.created_at,
    billingAddress: fromAddress(raw.billing_address),
    items: (raw.items ?? []).map(fromLine),
    totals: fromTotals(raw.totals),
    // Phase 12: the order's currency (the invoice's own, else its order's).
    ...withCurrency(raw.currency ? raw : raw.order),
  }
}

/**
 * Phase 6: whether the customer may return items of this order, and which
 * (the API's `return_eligibility`). Only orders the customer opens with their
 * session carry it.
 */
export const fromReturnEligibility = (raw) =>
  raw && typeof raw === 'object'
    ? {
        eligible: raw.eligible === true,
        code: typeof raw.code === 'string' ? raw.code : null,
        message: str(raw.message) ?? null,
        deadline: str(raw.deadline) ?? null,
        windowDays: Number.isInteger(raw.window_days) ? raw.window_days : null,
        reasons: (Array.isArray(raw.reasons) ? raw.reasons : []).filter((reason) => typeof reason === 'string'),
        items: (Array.isArray(raw.items) ? raw.items : []).map((item) => ({
          orderItemId: item.order_item_id,
          title: str(item.name) ?? '',
          variantLabel: str(item.variant_label) ?? null,
          sku: item.sku ?? null,
          thumbnail: item.thumbnail_url ?? null,
          ordered: item.ordered ?? 0,
          returnable: Number.isInteger(item.returnable) ? item.returnable : 0,
        })),
      }
    : null

/**
 * Phase 8: the order's card payment through Stripe, as the API's `payment`
 * summary gives it on every order ({ provider, paid_at, url, expires_at,
 * can_pay }, plus `error` when a payment page couldn't be opened). `url` is
 * Stripe's payment page: only https addresses get through, since the browser
 * navigates to it. Staff-only keys (reference, dashboard link) never reach
 * the storefront.
 */
export const fromPayment = (raw) =>
  raw && typeof raw === 'object'
    ? {
        provider: str(raw.provider) ?? null,
        url: httpsUrl(raw.url),
        expiresAt: str(raw.expires_at) ?? null,
        paidAt: str(raw.paid_at) ?? null,
        canPay: raw.can_pay === true,
        ...(str(raw.error) && { error: raw.error.slice(0, 300) }),
        // Phase 12, SSLCommerz: how it was paid ("BKASH-BKash", "VISA-Dutch Bangla"), for "Paid with bKash".
        ...(str(raw.card_type) && { cardType: raw.card_type.slice(0, 60) }),
        ...(str(raw.method_label) && { methodLabel: raw.method_label.slice(0, 60) }),
      }
    : null

/** Phase 8: the payment's top-level fields on the storefront's order (provider, paid at, Pay now). */
function fromOrderPayment(raw) {
  const payment = fromPayment(raw.payment)
  if (!payment) return {}
  return { paymentProvider: payment.provider, paidAt: payment.paidAt, paymentExpiresAt: payment.expiresAt, canPay: payment.canPay, payment }
}

const fromReturnSummary = (raw) => ({ number: raw.number, status: raw.status, createdAt: raw.created_at ?? null })

const fromHistory = (raw) => ({
  status: raw.status,
  paymentStatus: raw.payment_status ?? null,
  note: raw.note ?? null,
  createdAt: raw.created_at,
})

/** OrderResource → the storefront's order. */
export function fromOrder(raw) {
  return {
    number: raw.number,
    status: raw.status,
    paymentStatus: raw.payment_status,
    paymentMethod: raw.payment_method,
    shippingMethod: raw.shipping_method && typeof raw.shipping_method === 'object' && raw.shipping_method.id !== 'none' ? { ...pick(raw.shipping_method, ['id', 'label', 'eta']), ...fromMethodDelivery(raw.shipping_method), ...fromOrderEta(raw) } : null,
    email: raw.email,
    phone: raw.phone,
    shippingAddress: fromAddress(raw.shipping_address),
    billingAddress: fromAddress(raw.billing_address ?? raw.shipping_address),
    couponCode: raw.coupon_code ?? null,
    appliedRules: fromAppliedRules(raw.applied_rules),
    items: (raw.items ?? []).map(fromLine),
    totals: fromTotals(raw.totals),
    placedAt: raw.placed_at,
    // Phase 12: what the order was charged in (orders before phase 12 are USD); its money is written in it.
    ...withCurrency(raw),
    ...(raw.history && { history: raw.history.map(fromHistory) }),
    // Phase 3 documents; older answers have none.
    shipments: (raw.shipments ?? []).map(fromShipment),
    invoices: (raw.invoices ?? []).map(fromInvoiceSummary),
    creditMemos: (raw.credit_memos ?? []).map(fromCreditMemoSummary),
    // Phase 6: the price group at the time of the order, returns asked for, and what can still be returned.
    ...(typeof raw.customer_group === 'string' && { customerGroup: raw.customer_group }),
    ...(Array.isArray(raw.returns) && { returns: raw.returns.map(fromReturnSummary) }),
    ...(raw.return_eligibility && { returnEligibility: fromReturnEligibility(raw.return_eligibility) }),
    // Phase 8: the card payment (Stripe): provider, paid at, whether Pay now works, the payment page.
    ...fromOrderPayment(raw),
    // Phase 9: whether the shopper may cancel it themselves (unpaid, nothing invoiced or shipped).
    ...(typeof raw.can_cancel === 'boolean' && { canCancel: raw.can_cancel }),
    // Phase 10: the gift card that paid (part of) it, and whether it ships at all.
    ...(raw.gift_card && typeof raw.gift_card === 'object' && { giftCard: fromAppliedGiftCard(raw.gift_card) }),
    // A gift-card-only order is stored with shipping method "none" ("No shipping needed").
    ...((raw.shipping_required === false || raw.shipping_method?.id === 'none') && { requiresShipping: false }),
    // Phase 11: reward points spent on it (and what they paid), and earned once it was paid.
    ...fromOrderRewards(raw.reward_points),
    // Phase 14: delivery zone, advance paid, cash due on delivery, COD fee, phone confirmation.
    ...fromOrderDelivery(raw),
  }
}

/**
 * A failed answer, with only safe keys. Field names in 422 errors become the
 * storefront's ("shipping_address.postal_code" → "shippingAddress.postalCode").
 * 409 "prices changed" carries the freshly priced cart.
 */
export function failed({ status, data }) {
  const body = { message: data?.message ?? 'The request failed.' }
  if (data?.errors && typeof data.errors === 'object') {
    body.errors = Object.fromEntries(Object.entries(data.errors).map(([field, messages]) => [camelPath(field), messages]))
  }
  if (Array.isArray(data?.problems)) body.problems = data.problems.map(fromProblem)
  // A reason the store explains its own way (e.g. 403 guest_checkout_disabled).
  if (typeof data?.code === 'string' && /^[a-z_]{1,60}$/.test(data.code)) body.code = data.code
  if (status === 409 && data?.data) {
    body.code = 'prices_changed'
    body.cart = fromCart(data.data)
  }
  return { ok: false, status, body }
}

/**
 * Phase 22: a review photo's address is only ever the store's own
 * /media/reviews/<32 hex>.<jpg|png|webp> (served by server/mediaApi.js after
 * the API checks the review is approved and the photo isn't hidden).
 */
export const REVIEW_PHOTO_URL = /^\/media\/reviews\/[a-f0-9]{32}\.(jpg|png|webp)$/
const positiveInt = (value) => (Number.isInteger(value) && value > 0 && value <= 100_000 ? value : null)

/** `photos: [{ id, url, width, height }]` → the same, allow-listed: a photo with any other URL is dropped (at most 3). */
export function fromReviewPhotos(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((photo) => photo && typeof photo === 'object' && typeof photo.url === 'string' && REVIEW_PHOTO_URL.test(photo.url))
    .slice(0, 3)
    .map((photo) => ({ id: positiveInt(photo.id), url: photo.url, width: positiveInt(photo.width), height: positiveInt(photo.height) }))
}

/** Phase 24: an ISO date-time string the browser can read (`edited_at`), else null. */
export const isoTime = (value) => (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : null)

/** ReviewResource → the review the storefront shows (no customer id or email). */
export const fromReview = (raw = {}) => ({
  id: raw.id ?? null,
  rating: raw.rating,
  title: str(raw.title) ?? null,
  comment: str(raw.comment) ?? '',
  date: raw.created_at ?? null,
  reviewerName: str(raw.author_name) ?? null,
  verifiedPurchase: raw.verified_purchase === true,
  status: ['pending', 'approved', 'rejected'].includes(raw.status) ? raw.status : 'pending',
  // Phase 22: the review's photos (none → []).
  photos: fromReviewPhotos(raw.photos),
  // Phase 24: when its author last changed it (null: never edited).
  editedAt: isoTime(raw.edited_at),
})

/** Phase 14: the area (and its district) that prices a Bangladesh cart's delivery. */
function cartPlace(place) {
  const { area_id: areaId, district_id: districtId } = toPlaceIds(place)
  return areaId ? { area_id: areaId, ...(districtId && { district_id: districtId }) } : {}
}

/**
 * Phase 28 (R9): the delivery method to send: the one the shopper chose, null for a cart of
 * gift cards only, or none at all (the API's own default), never a hard-coded "standard"
 * (a store may switch Standard off, and the API then refuses it).
 */
export function shippingChoice(method) {
  if (method === null) return { shipping_method: null }
  const chosen = str(method)
  return chosen ? { shipping_method: chosen } : {}
}

const answer = (result, okStatuses, map) => (okStatuses.includes(result.status) ? { ok: true, status: result.status, data: map(result.data) } : failed(result))

export const laravelShop = {
  /**
   * { items: [{ productId, quantity }], couponCode, shippingMethod, email?, country? } → priced cart (with taxEstimated).
   * The customer's token (when signed in) or a guest's email lets the API
   * check per-customer coupon limits before checkout.
   * Phase 28: every priced cart says whom it was priced for, `pricedFor: 'customer' | 'guest'`
   * (the saved-cart bookkeeping only counts carts the server saved for the customer).
   */
  async validateCart(body, token, request) {
    const email = str(body.email)?.trim().slice(0, 254)
    // The shipping country prices tax (phase 4); without it the API leaves tax at 0.
    const country = str(body.country)?.trim().slice(0, 60)
    const giftCardCode = toGiftCardCode(body.giftCardCode)
    const rewardPoints = token ? toRewardPoints(body.rewardPoints) : undefined
    const paymentMethod = /^[a-z_]{2,30}$/.test(str(body.paymentMethod) ?? '') ? body.paymentMethod : undefined
    const payload = {
      items: toItems(body.items),
      coupon_code: str(body.couponCode) || null,
      // null: a cart of gift cards only (no delivery). Phase 28 (R9): no method chosen → none sent,
      // and the API picks the store's default (Standard if it's on, else the first enabled method).
      ...shippingChoice(body.shippingMethod),
      ...(email && { email }),
      ...(country && { country }),
      ...(giftCardCode && { gift_card_code: giftCardCode }),
      // Phase 11: reward points to spend (signed in only: a guest has none).
      ...(rewardPoints && { reward_points: rewardPoints }),
      // Phase 14: a Bangladesh address's place (its zone prices delivery), and the payment method
      // (cash on delivery's fee and limits), only when the storefront sends them.
      ...(country && isBangladesh(country) && cartPlace(body.place)),
      ...(paymentMethod && { payment_method: paymentMethod }),
    }
    const result = await laravel('/api/v1/cart/validate', { method: 'POST', token, request, body: payload })
    // Phase 28 (R10): a customer's expired session is answered with the API's 401, never with guest
    // prices (they'd drop the group discount and points, then checkout would say "prices changed"):
    // the browser renews the session and asks again (authorizedRequest). Only a real guest (no
    // session cookie) is priced as a guest.
    return answer(result, [200], (data) => ({ ...fromCart(data.data), pricedFor: token ? 'customer' : 'guest' }))
  },

  /** Places an order as a guest, or as the customer whose token is given. Prices never come from the browser. */
  async placeOrder(body, token, request) {
    const result = await laravel('/api/v1/orders', {
      method: 'POST',
      token,
      request,
      body: {
        items: toItems(body.items),
        coupon_code: str(body.couponCode) || null,
        shipping_method: body.shippingMethod === null ? null : str(body.shippingMethod),
        payment_method: str(body.paymentMethod),
        // Phase 10: one gift card per order; "gift_card" as the payment method when it pays everything.
        ...(toGiftCardCode(body.giftCardCode) && { gift_card_code: toGiftCardCode(body.giftCardCode) }),
        // Phase 11: reward points (signed-in customers; points pay before a gift card). "reward_points" as the
        // payment method when they (alone) pay everything.
        ...(token && toRewardPoints(body.rewardPoints) && { reward_points: toRewardPoints(body.rewardPoints) }),
        email: str(body.email),
        phone: str(body.phone),
        shipping_address: toAddress(body.shippingAddress),
        billing_address: toAddress(body.billingAddress),
        expected_total: typeof body.expectedTotal === 'number' ? body.expectedTotal.toFixed(2) : undefined,
        // Phase 6: signed-in customers can keep the shipping address in their address book.
        ...(token && body.saveAddress === true && { save_address: true }),
      },
    })
    return answer(result, [200, 201], (data) => fromOrder(data.data))
  },

  async listOrders(token, page, request) {
    const result = await laravel(`/api/v1/orders?page=${page}`, { token, request })
    return answer(result, [200], (data) => ({
      orders: data.data.map(fromOrder),
      total: data.meta?.total ?? data.data.length,
      page: data.meta?.current_page ?? page,
      perPage: data.meta?.per_page ?? data.data.length,
      lastPage: data.meta?.last_page ?? 1,
    }))
  },

  async getOrder(token, number, request) {
    const result = await laravel(`/api/v1/orders/${encodeURIComponent(number)}`, { token, request })
    return answer(result, [200], (data) => fromOrder(data.data))
  },

  /** One invoice of the customer's own order (someone else's → 404). */
  async getInvoice(token, number, invoice, request) {
    const result = await laravel(`/api/v1/orders/${encodeURIComponent(number)}/invoices/${encodeURIComponent(invoice)}`, { token, request })
    return answer(result, [200], (data) => fromInvoice(data.data))
  },

  /**
   * A signed-in customer's review of a product (phase 5). Only the three
   * fields go through; the API strips HTML, checks one review per customer
   * (422 already_reviewed), and rate-limits.
   */
  async submitReview(token, productId, body, request) {
    const rating = toQuantity(body.rating)
    const title = str(body.title)?.trim().slice(0, 200)
    const comment = str(body.comment)?.trim().slice(0, 4000)
    const result = await laravel(`/api/v1/products/${productId}/reviews`, {
      method: 'POST',
      token,
      request,
      body: { rating: Number.isInteger(rating) ? rating : null, title: title || null, comment: comment ?? '' },
    })
    return answer(result, [200, 201], (data) => fromReview(data.data))
  },

  /**
   * Phase 22: a review with photos, as the browser sent it (multipart
   * `rating`, `title`, `comment`, `photos[]`), passed through unparsed: the
   * API checks every field and every file (type from the bytes, size, count),
   * cleans the photos, and keeps the review pending until a moderator approves it.
   */
  async submitReviewWithPhotos(token, productId, { contentType, bytes }, request) {
    const result = await laravelMultipart(`/api/v1/products/${productId}/reviews`, { token, request, contentType, bytes })
    return answer(result, [200, 201], (data) => fromReview(data.data))
  },

  /**
   * Phase 8: a new payment page for an unpaid card order. The customer's
   * token proves the order is theirs; a guest proves it with the order's
   * email (the same proof as the order lookup). 422 when it can't be paid.
   */
  async payOrder(token, number, body, request) {
    const email = str(body.email)?.trim().slice(0, 254)
    const result = await laravel(`/api/v1/orders/${encodeURIComponent(number)}/pay`, { method: 'POST', token, request, body: email ? { email } : {} })
    // The answer is the order with its new payment page: only the payment goes to the browser.
    return answer(result, [200, 201], (data) => fromPayment(data.data?.payment) ?? { provider: null, url: null, expiresAt: null, paidAt: null, canPay: false })
  },

  /**
   * Phase 9: the shopper cancels their own order. The customer's token proves
   * it is theirs; a guest proves it with the order's email (like the lookup).
   * The API refuses (422, "Contact us to cancel") once it is paid, invoiced,
   * or shipped. → the cancelled order.
   */
  async cancelOrder(token, number, body, request) {
    const email = token ? undefined : str(body.email)?.trim().slice(0, 254)
    const reason = str(body.reason)?.trim().slice(0, 500)
    const result = await laravel(`/api/v1/orders/${encodeURIComponent(number)}/cancel`, {
      method: 'POST',
      token,
      request,
      body: { ...(email && { email }), ...(reason && { reason }) },
    })
    return answer(result, [200], (data) => fromOrder(data.data))
  },

  /**
   * Phase 10: back from PayPal with ?token=…, the API captures the approved
   * payment server-side (status, amount, and currency checked) and answers
   * with the order. The customer's token, or a guest's order email, proves
   * the order is theirs. → the order (paid, or still waiting).
   */
  async capturePaypal(token, number, body, request) {
    const paypalToken = str(body.token)?.trim()
    if (!paypalToken || !/^[A-Za-z0-9_-]{6,64}$/.test(paypalToken)) {
      const message = serverMessage(request, 'paymentLinkInvalid')
      return { ok: false, status: 422, body: { message, errors: { token: [message] } } }
    }
    const email = token ? undefined : str(body.email)?.trim().slice(0, 254)
    const result = await laravel(`/api/v1/orders/${encodeURIComponent(number)}/paypal/capture`, {
      method: 'POST',
      token,
      request,
      body: { token: paypalToken, ...(email && { email }) },
    })
    return answer(result, [200, 201], (data) => fromOrder(data.data))
  },

  /**
   * Phase 10: an invoice as a PDF file (the customer's token, or a guest's
   * order email). → { ok: true, stream, … } with the API's own headers, or a failure.
   */
  async invoicePdf(token, number, invoice, body, request) {
    const email = token ? undefined : str(body?.email)?.trim().slice(0, 254)
    if (!token && !email) return { ok: false, status: 401, body: { message: serverMessage(request, 'signIn') } }
    // The guest's email goes in a header, not the address, so it stays out of the API's request logs.
    const result = await laravelPdf(`/api/v1/orders/${encodeURIComponent(number)}/invoices/${encodeURIComponent(invoice)}.pdf`, {
      token,
      request,
      headers: email ? { 'X-Order-Email': email } : {},
    })
    if (!result.stream) return failed(result)
    return { ok: true, status: 200, data: { ...result, fileName: pdfFileName(result.disposition, invoice) } }
  },

  /** Phase 10: a gift card's balance. The API gives the same 422 for unknown and disabled codes. */
  async checkGiftCard(body, request) {
    const code = toGiftCardCode(body.code)
    if (!code) {
      const message = serverMessage(request, 'giftCardCode')
      return { ok: false, status: 422, body: { message, errors: { code: [message] } } }
    }
    const result = await laravel('/api/v1/gift-cards/check', { method: 'POST', request, body: { code } })
    return answer(result, [200], (data) => fromGiftCardBalance(data.data ?? data))
  },

  async lookupOrder(body, request) {
    const result = await laravel('/api/v1/orders/lookup', { method: 'POST', request, body: { number: str(body.number)?.trim(), email: str(body.email)?.trim() } })
    return answer(result, [200], (data) => fromOrder(data.data))
  },
}

/** "INV-100001.pdf" from the API's Content-Disposition, or the invoice number (only safe file names get through). */
export function pdfFileName(disposition, invoice) {
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition ?? '')
  const name = match ? decodeURIComponent(match[1]).trim() : ''
  return /^[\w.-]{1,100}\.pdf$/i.test(name) ? name : `${invoice}.pdf`
}

/** POST /gift-cards/check → { balance, currency, expiresAt, status } (no code, no history). */
export const fromGiftCardBalance = (raw = {}) => ({
  balance: money(raw.balance) ?? 0,
  currency: str(raw.currency) ?? 'USD',
  expiresAt: str(raw.expires_at) ?? null,
  status: ['active', 'disabled', 'expired'].includes(raw.status) ? raw.status : 'active',
})

// ---- phase 23: My reviews (docs/backend/PHASE23_CONTRACT.md §2), customer session ----

/** The author's own photo address on this site (server/shopApi.js serves it); nothing else gets through. */
export const MY_REVIEW_PHOTO_URL = /^\/api\/shop\/me\/reviews\/\d+\/photos\/\d+$/
// Only the store's own /media/… photos or https addresses (the same rule as stock alerts).
const thumbnailUrl = (value) => (typeof value === 'string' && /^(https:\/\/\S+|\/media\/\S+)$/.test(value) ? value : null)
const recordId = (value) => (Number.isInteger(value) && value > 0 && value < 1e9 ? value : null)
const wholeNumber = (value, min = 1) => (Number.isInteger(value) && value >= min ? value : null)

/** `photos: [{ id, url, width, height, hidden, position }]` → `[{ id, url, width, height, hidden }]`, in position order. */
export function fromMyReviewPhotos(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((photo) => photo && typeof photo === 'object' && recordId(photo.id) && typeof photo.url === 'string' && MY_REVIEW_PHOTO_URL.test(photo.url))
    .map((photo, index) => ({ photo, order: wholeNumber(photo.position, 0) ?? 1000 + index }))
    .sort((a, b) => a.order - b.order)
    .slice(0, 10)
    .map(({ photo }) => ({ id: photo.id, url: photo.url, width: positiveInt(photo.width), height: positiveInt(photo.height), hidden: photo.hidden === true }))
}

/** One of my reviews, allow-listed: { id, status, rating, title, comment, date, editedAt, verifiedPurchase, product | null, photos }. */
export function fromMyReview(raw = {}) {
  const product = raw.product && typeof raw.product === 'object' && recordId(raw.product.id) ? raw.product : null
  return {
    id: recordId(raw.id),
    status: ['pending', 'approved', 'rejected'].includes(raw.status) ? raw.status : 'pending',
    rating: Number.isInteger(raw.rating) && raw.rating >= 1 && raw.rating <= 5 ? raw.rating : null,
    title: str(raw.title) || null,
    comment: str(raw.comment) ?? '',
    date: str(raw.created_at) ?? null,
    // Phase 24: when I last edited it (null: never).
    editedAt: isoTime(raw.edited_at),
    verifiedPurchase: raw.verified_purchase === true,
    product: product && { id: product.id, name: str(product.name) ?? '', thumbnail: thumbnailUrl(product.thumbnail_url), available: product.available === true },
    photos: fromMyReviewPhotos(raw.photos),
  }
}

/** Laravel's paginated list → { reviews, page, pages, total }. */
export function fromMyReviewList(data = {}) {
  const reviews = (Array.isArray(data.data) ? data.data : []).map(fromMyReview).filter((review) => review.id !== null)
  const meta = data.meta && typeof data.meta === 'object' ? data.meta : {}
  const page = wholeNumber(meta.current_page) ?? 1
  return { reviews, page, pages: Math.max(wholeNumber(meta.last_page) ?? 1, page), total: wholeNumber(meta.total, 0) ?? reviews.length }
}

export const laravelMyReviews = {
  /** GET /api/v1/me/reviews?page[&product_id] → { reviews, page, pages, total } (newest first, 10 a page). */
  async list(token, { page = 1, productId } = {}, request) {
    const params = new URLSearchParams({ page: String(page) })
    if (productId) params.set('product_id', String(productId))
    return answer(await laravel(`/api/v1/me/reviews?${params}`, { token, request }), [200], fromMyReviewList)
  },

  /** The author's own photo (any status, hidden too): { status, contentType, bytes } or { status, data }. */
  photo(token, id, photoId, request) {
    return laravelImage(`/api/v1/me/reviews/${id}/photos/${photoId}`, { token, request })
  },

  async remove(token, id, request) {
    return answer(await laravel(`/api/v1/me/reviews/${id}`, { method: 'DELETE', token, request }), [200, 204], () => ({ deleted: true }))
  },

  /**
   * Phase 24: PATCH /api/v1/me/reviews/{id} (JSON). Only the fields that were
   * sent go through, with the same caps as a new review; the API checks them,
   * strips HTML, and decides the new status. → { review }.
   */
  async update(token, id, body, request) {
    const input = body && typeof body === 'object' ? body : {}
    const fields = {}
    if ('rating' in input) {
      const rating = toQuantity(input.rating)
      fields.rating = Number.isInteger(rating) ? rating : null
    }
    if ('title' in input) fields.title = str(input.title)?.trim().slice(0, 200) || null
    if ('comment' in input) fields.comment = str(input.comment)?.trim().slice(0, 4000) ?? ''
    const result = await laravel(`/api/v1/me/reviews/${id}`, { method: 'PATCH', token, request, body: fields })
    return answer(result, [200], (data) => ({ review: fromMyReview(data?.data ?? {}) }))
  },

  /** Phase 24: an edit that adds photos, as the browser sent it (multipart, unparsed, like phase 22). → { review }. */
  async updateWithPhotos(token, id, { contentType, bytes }, request) {
    const result = await laravelMultipart(`/api/v1/me/reviews/${id}`, { token, request, contentType, bytes, method: 'PATCH' })
    return answer(result, [200], (data) => ({ review: fromMyReview(data?.data ?? {}) }))
  },

  /** → { review } (the photos left, renumbered; the status unchanged). */
  async removePhoto(token, id, photoId, request) {
    return answer(await laravel(`/api/v1/me/reviews/${id}/photos/${photoId}`, { method: 'DELETE', token, request }), [200], (data) => ({ review: fromMyReview(data?.data ?? {}) }))
  },
}
