import { normalizeWelcomeOffer } from '../../utils/welcomeOffer'
import { normalizeProduct } from './laravelAdapter'
import { ALL_PAYMENT_METHODS, SHIPPING_RULES } from '../../constants/store'
import { DEFAULT_STORE_CURRENCY, sanitizeStoreCurrency } from '../../utils/displayCurrency'

/*
 * Adapter for the CMS and store settings of BuyNest's Laravel API
 * (docs/backend/PHASE4_CONTRACT.md, sections 3 and 5), reached through
 * /api/catalog unchanged: snake_case, money as decimal strings. These
 * functions turn them into the shapes the storefront's components already
 * use (homeContent.js, constants/store.js), so the components don't change.
 */

const TONES = ['navy', 'emerald', 'amber', 'rose']

/**
 * CTA links come from an admin form: only site paths ("/products") and
 * http(s) addresses become links; anything else (javascript:, "//evil")
 * hides the button instead of rendering it.
 */
export function safeLinkTarget(url) {
  if (typeof url !== 'string') return null
  const value = url.trim()
  if (/^\/(?![/\\])/.test(value) || /^https?:\/\/[^\s]+$/i.test(value)) return value
  return null
}

const toCta = (raw) => {
  const to = safeLinkTarget(raw?.url)
  return to && raw?.label ? { label: raw.label, to } : null
}

const toMoney = (value) => (value === null || value === undefined || value === '' ? null : Number(value))

/** home_content hero → the HeroBanner `content` prop. */
function normalizeHero(raw = {}) {
  return {
    eyebrow: raw.eyebrow ?? '',
    title: raw.title ?? '',
    description: raw.description ?? '',
    primaryCta: toCta(raw.primary_cta),
    secondaryCta: toCta(raw.secondary_cta),
    image: raw.image_url ?? null,
    // Decorative when the admin gave no description (empty alt, not a file name read aloud).
    imageAlt: raw.image_alt ?? '',
    highlights: (raw.highlights ?? []).filter(Boolean),
  }
}

/** Banner → the PromoBanner `banner` prop. Inactive banners are dropped; the rest keep the admin's order. */
function normalizeBanners(raw = []) {
  return raw
    .filter((banner) => banner.is_active !== false)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((banner) => ({
      id: banner.id,
      eyebrow: banner.eyebrow ?? '',
      title: banner.title ?? '',
      description: banner.description ?? '',
      cta: toCta(banner.cta),
      image: banner.image_url ?? null,
      imageAlt: banner.image_alt ?? '',
      tone: TONES.includes(banner.tone) ? banner.tone : 'navy',
    }))
}

/**
 * Home slider (docs/backend/HOME_SLIDER_CONTRACT.md): slide → the HeroSlider
 * `slides[]` item, same field names as the HeroBanner `content` prop
 * (`image`, `imageAlt`, `primaryCta: { label, to }`). The API already sends
 * active slides only, in order; a stray inactive one is dropped anyway.
 */
function normalizeSlides(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((slide) => slide && slide.is_active !== false && slide.title)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((slide, index) => ({
      id: slide.id ?? `slide-${index}`,
      eyebrow: slide.eyebrow ?? '',
      title: slide.title,
      description: slide.description ?? '',
      primaryCta: toCta(slide.primary_cta),
      secondaryCta: toCta(slide.secondary_cta),
      image: slide.image_url || null,
      imageAlt: slide.image_alt ?? '',
      tone: TONES.includes(slide.tone) ? slide.tone : 'navy',
    }))
}

export const DEFAULT_SLIDER = { autoplay: true, intervalSeconds: 6 }

/** `slider: { autoplay, interval_seconds }` → `{ autoplay, intervalSeconds }` (3–15 s, default 6). */
function normalizeSlider(raw) {
  const seconds = Number(raw?.interval_seconds)
  return {
    autoplay: typeof raw?.autoplay === 'boolean' ? raw.autoplay : DEFAULT_SLIDER.autoplay,
    intervalSeconds: Number.isInteger(seconds) ? Math.min(15, Math.max(3, seconds)) : DEFAULT_SLIDER.intervalSeconds,
  }
}

/**
 * Phase 17: `top_bar: { message, coupon_code|null } | null` → `{ message, couponCode } | null`.
 * The API sends the message in the request language and a coupon code only when that coupon
 * is active right now; anything else (no message, a stray type) hides the strip's promo.
 */
export function normalizeTopBar(raw) {
  if (!raw || typeof raw !== 'object') return null
  const message = typeof raw.message === 'string' ? raw.message.trim().slice(0, 200) : ''
  if (!message) return null
  const code = typeof raw.coupon_code === 'string' ? raw.coupon_code.trim() : ''
  return { message, couponCode: /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : null }
}

/**
 * GET /home `{ data: { hero, banners, featured_products, hero_mode, slides, slider, top_bar } }`
 * → `{ hero, banners, featuredProducts, heroMode, slides, slider, topBar }`. An answer
 * without `hero_mode` (older API) or a slider without slides is banner mode.
 */
export function normalizeHome(raw) {
  const data = raw?.data ?? {}
  const slides = normalizeSlides(data.slides)
  return {
    // Phase 17: the top promo strip (null when the admin turned it off or left it empty).
    topBar: normalizeTopBar(data.top_bar),
    hero: normalizeHero(data.hero),
    banners: normalizeBanners(data.banners),
    featuredProducts: (data.featured_products ?? []).map(normalizeProduct),
    heroMode: data.hero_mode === 'slider' && slides.length > 0 ? 'slider' : 'banner',
    slides,
    slider: normalizeSlider(data.slider),
  }
}

/** GET /pages/{slug} `{ data }` → a CMS page. `body` is HTML the server already sanitized. */
export function normalizePage(raw) {
  const data = raw.data
  return {
    slug: data.slug,
    title: data.title,
    body: data.body ?? '',
    metaTitle: data.meta_title || null,
    metaDescription: data.meta_description || null,
    updatedAt: data.updated_at ?? null,
    // Phase 13: the language the page actually came in ("en" when it isn't translated yet).
    ...((data.locale === 'en' || data.locale === 'bn') && { locale: data.locale }),
  }
}

/**
 * GET /store `{ data }` → the storefront's store settings (same shape as the
 * demo defaults in hooks/useStoreSettings.js). Standard delivery keeps
 * `price: null` like constants/store.js: its price follows the free-shipping
 * rule (standardShippingCost below the threshold, free above it).
 */
export function normalizeStoreSettings(raw) {
  const data = raw.data
  const methods = data.shipping_methods ?? []
  const standard = methods.find((method) => method.id === 'standard')
  // Phase 10/12: "paypal" (approved on PayPal's site), "manual", or "unavailable" (PayPal doesn't take the store currency).
  const paypalPayments = ['paypal', 'unavailable'].includes(data.paypal_payments) ? data.paypal_payments : 'manual'
  // Phase 12: "sslcommerz" (paid on SSLCommerz's page), "manual", or "unavailable" (the store currency isn't BDT).
  const sslcommerzPayments = ['sslcommerz', 'unavailable'].includes(data.sslcommerz_payments) ? data.sslcommerz_payments : 'manual'
  const unavailable = new Set([...(paypalPayments === 'unavailable' ? ['paypal'] : []), ...(sslcommerzPayments === 'unavailable' ? ['sslcommerz'] : [])])
  const currency = normalizeStoreCurrency(data.currency, data.currencies?.base)
  return {
    storeName: data.store_name || null,
    supportEmail: data.support_email || null,
    supportPhone: data.support_phone || null,
    // Phase 17: the store's postal address for the footer, when the API sends it (Settings → General `address`).
    storeAddress: typeof data.address === 'string' && data.address.trim() ? data.address.trim() : null,
    shippingMethods: methods.map((method) => ({
      id: method.id,
      label: method.label,
      eta: method.eta ?? '',
      price: method.id === 'standard' ? null : toMoney(method.price),
    })),
    standardShippingCost: toMoney(standard?.price) ?? SHIPPING_RULES.standardShippingCost,
    freeShippingThreshold: toMoney(data.free_shipping_threshold),
    // Country names, as the order's address stores them (objects tolerated: { name }).
    countries: (data.allowed_countries ?? []).map((country) => (typeof country === 'string' ? country : country?.name)).filter(Boolean),
    // The server sends ids; labels and the "never asks for card numbers" copy stay ours.
    // Phase 12: a method its provider can't take in the store currency is never offered.
    paymentMethods: (data.payment_methods ?? [])
      .filter((id) => !unavailable.has(id))
      .map((id) => ALL_PAYMENT_METHODS.find((method) => method.id === id) ?? { id, label: id, description: '' }),
    guestCheckout: data.guest_checkout !== false,
    taxEnabled: data.tax_enabled === true,
    // Phase 8: "stripe" when card orders are paid on Stripe's page right away, "manual" otherwise.
    cardPayments: data.card_payments === 'stripe' ? 'stripe' : 'manual',
    // Phase 10: "paypal" when PayPal orders are approved on PayPal's site right away, "manual" otherwise
    // (phase 12: "unavailable" when PayPal doesn't take the store currency, e.g. BDT).
    paypalPayments,
    // Phase 12: SSLCommerz (bKash, Nagad, cards) the same way.
    sslcommerzPayments,
    // Phase 12: the currency the store charges in ({ code, symbol, decimals }); USD when not given.
    currency,
    // Phase 10: the store's Google Analytics 4 measurement id (null = no statistics, no consent banner).
    ga4MeasurementId: measurementId(data.analytics?.ga4_measurement_id ?? data.ga4_measurement_id),
    // Phase 11: the currencies shoppers may SEE prices in (enabled, with a rate); orders are charged in `base`.
    currencies: normalizeCurrencies(data.currencies, currency.code),
    // Phase 11: reward points, when the store has them on (null = off: nothing about points is shown).
    rewards: normalizeRewardSettings(data.rewards),
    // Phase 13: the store's languages, the language for first visits, and Bangla digits (০–৯) in Bangla.
    locales: Array.isArray(data.locales) && data.locales.length > 0 ? data.locales.filter((code) => code === 'en' || code === 'bn') : ['en', 'bn'],
    defaultLocale: data.default_locale === 'bn' ? 'bn' : 'en',
    banglaDigits: data.bangla_digits !== false,
    // Phase 14: the country new addresses start with, Bangladesh's Division → District → Area
    // address form, and the store's cash on delivery rules (null: none sent).
    ...normalizeBangladeshSettings(data, countriesOf(data)),
    // Phase 19: the welcome coupon shoppers can earn (null = off: nothing about it is shown).
    welcomeOffer: normalizeWelcomeOffer(data.welcome_offer),
    // Phase 20: the store texts order updates (SMS on): checkout says so next to the phone field. Only `true` counts.
    smsUpdates: data.sms_updates === true,
    // Phase 22: whether shoppers may add photos to reviews, how many and how large (off when absent).
    reviewPhotos: normalizeReviewPhotoSettings(data.review_photos),
    // Phase 24: whether new and edited reviews wait for a moderator (the store's default: yes; only `false` says no).
    reviewsRequireApproval: data.reviews_require_approval !== false,
  }
}

/** Phase 22: GET /store `review_photos: { enabled, max, max_megabytes }` → { enabled, max, maxMegabytes }. Only `true` turns it on. */
export function normalizeReviewPhotoSettings(raw) {
  const settings = raw && typeof raw === 'object' ? raw : {}
  const whole = (value, fallback, top) => (Number.isInteger(value) && value > 0 && value <= top ? value : fallback)
  return { enabled: settings.enabled === true, max: whole(settings.max, 3, 10), maxMegabytes: whole(settings.max_megabytes, 5, 20) }
}

const countriesOf = (data) => (data.allowed_countries ?? []).map((country) => (typeof country === 'string' ? country : country?.name)).filter(Boolean)

const moneyOrNull = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))

/**
 * Phase 14: GET /store `default_country` ("Bangladesh", "BD", another
 * country name, or null) → the store's name for it, when the store ships
 * there; the Bangladesh address form (Division → District → Area), on when
 * the store's default country is Bangladesh, exactly when the API applies its
 * Bangladesh address rules (`bd_addresses` can say so explicitly); and `cod`.
 */
export function normalizeBangladeshSettings(data, countries) {
  const raw = typeof data.default_country === 'string' ? data.default_country.trim() : ''
  const name = /^bd$/i.test(raw) ? 'Bangladesh' : raw
  const defaultCountry = countries.find((country) => country.toLowerCase() === name.toLowerCase()) ?? null
  const bangladeshAddresses = typeof data.bd_addresses === 'boolean' ? data.bd_addresses : defaultCountry !== null && /^(bangladesh|bd)$/i.test(defaultCountry)
  const cod = data.cod && typeof data.cod === 'object'
    ? {
        maxOrderTotal: moneyOrNull(data.cod.max_order_total),
        fee: moneyOrNull(data.cod.fee) ?? 0,
        advance: data.cod.advance === 'delivery_charge' ? 'delivery_charge' : 'none',
        zones: Array.isArray(data.cod.zones) ? data.cod.zones.filter((zone) => typeof zone === 'string') : [],
        requireConfirmation: data.cod.require_confirmation === true,
      }
    : null
  return { defaultCountry, bangladeshAddresses, cod }
}

/** Phase 12: GET /store `currency: { code, symbol, decimals }` (or phase 11's `currencies.base` alone) → the store currency. */
export function normalizeStoreCurrency(raw, base) {
  return sanitizeStoreCurrency(raw) ?? sanitizeStoreCurrency(base) ?? DEFAULT_STORE_CURRENCY
}

/**
 * `currencies: { base: "USD", display: [{ code, symbol, rate, decimals }] }` → numbers, bad entries dropped.
 * Phase 12: `storeCode` (the store currency) is the base when the answer names none.
 */
export function normalizeCurrencies(raw, storeCode = 'USD') {
  const base = typeof raw?.base === 'string' && /^[A-Z]{3}$/.test(raw.base) ? raw.base : storeCode
  const display = (Array.isArray(raw?.display) ? raw.display : [])
    .map((currency) => ({
      code: typeof currency?.code === 'string' ? currency.code.toUpperCase() : '',
      symbol: typeof currency?.symbol === 'string' ? currency.symbol : '',
      rate: Number(currency?.rate),
      decimals: Number.isInteger(Number(currency?.decimals)) ? Number(currency.decimals) : 2,
    }))
    .filter((currency) => /^[A-Z]{3}$/.test(currency.code) && currency.code !== base && Number.isFinite(currency.rate) && currency.rate > 0)
  return { base, display }
}

/** The store's public reward settings (`rewards: { enabled, earn_rate, point_value, min_redeem }`), or null when off. */
export function normalizeRewardSettings(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled !== true) return null
  const earnRate = Number(raw.earn_rate)
  const pointValue = Number(raw.point_value)
  return {
    enabled: true,
    earnRate: Number.isFinite(earnRate) && earnRate >= 0 ? earnRate : 0,
    pointValue: Number.isFinite(pointValue) && pointValue >= 0 ? pointValue : 0,
    minRedeem: Number.isInteger(Number(raw.min_redeem)) ? Number(raw.min_redeem) : 0,
  }
}

/** "G-ABC123XYZ9" or null: only a well-formed GA4 id ever reaches a script address. */
export const measurementId = (value) => (typeof value === 'string' && /^G-[A-Z0-9]{4,20}$/.test(value.trim()) ? value.trim() : null)
