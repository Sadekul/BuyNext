import { useQuery } from '@tanstack/react-query'
import { COUNTRIES, PAYMENT_METHODS, SHIPPING_METHODS, SHIPPING_RULES } from '../constants/store'
import { SITE } from '../constants/site'
import { REAL_SHOP } from '../constants/shop'
import { storeSettingsQuery } from '../queries/contentQueries'
import { DEFAULT_STORE_CURRENCY } from '../utils/displayCurrency'

/**
 * The demo's rules (constants/store.js), in the same shape as the server's
 * settings (services/adapters/contentAdapter.js). Also the fallback in
 * REAL_SHOP while the settings load or if they can't be loaded: the server
 * applies its own rules to the order either way.
 */
export const DEFAULT_STORE_SETTINGS = {
  storeName: SITE.name,
  // Phase 28 (R25): the demo's placeholder contact details only in the demo. With BuyNest's API,
  // none until the store's own arrive (or if they can't be loaded): a made-up US phone number
  // is never shown to shoppers (footer, printed invoice).
  supportEmail: REAL_SHOP ? null : SITE.supportEmail,
  supportPhone: REAL_SHOP ? null : SITE.supportPhone,
  // Phase 17: no postal address in the demo (the footer leaves the line out).
  storeAddress: null,
  shippingMethods: SHIPPING_METHODS,
  standardShippingCost: SHIPPING_RULES.standardShippingCost,
  freeShippingThreshold: SHIPPING_RULES.freeShippingThreshold,
  countries: COUNTRIES,
  paymentMethods: PAYMENT_METHODS,
  guestCheckout: true,
  taxEnabled: false,
  // Phase 8: no payment provider in the demo (or while the real settings load).
  cardPayments: 'manual',
  // Phase 10: no PayPal connection and no statistics in the demo (or while the real settings load).
  paypalPayments: 'manual',
  ga4MeasurementId: null,
  // Phase 11: no display currencies and no reward points in the demo (or while the real settings load).
  currencies: { base: 'USD', display: [] },
  rewards: null,
  // Phase 12: the demo charges in USD and has no SSLCommerz (never offered; see constants/store.js).
  currency: DEFAULT_STORE_CURRENCY,
  sslcommerzPayments: 'manual',
  // Phase 13: both languages, English first, Bangla digits in Bangla.
  locales: ['en', 'bn'],
  defaultLocale: 'en',
  banglaDigits: true,
  // Phase 14: no Bangladesh address form, store default country or cash on delivery rules in the demo.
  defaultCountry: null,
  bangladeshAddresses: false,
  cod: null,
  // Phase 19: no welcome coupon in the demo (or while the real settings load): nothing is promised.
  welcomeOffer: null,
  // Phase 20: no order texts in the demo (or while the real settings load): checkout promises none.
  smsUpdates: false,
  // Phase 22: no review photos in the demo (or while the real settings load): the field stays hidden.
  reviewPhotos: { enabled: false, max: 3, maxMegabytes: 5 },
  // Phase 24: reviews wait for a moderator unless the store says otherwise (the store's own default).
  reviewsRequireApproval: true,
}

/**
 * Store settings: from the server with BuyNest's API (REAL_SHOP), the demo
 * constants otherwise (no request). `isPending` is true only while the real
 * settings are loading for the first time. `enabled: false` reads them only
 * if they're already cached (no request).
 */
export function useStoreSettings({ enabled = true } = {}) {
  const request = useQuery({ ...storeSettingsQuery(), enabled: REAL_SHOP && enabled })
  if (!REAL_SHOP) return { settings: DEFAULT_STORE_SETTINGS, isPending: false, error: null }
  return { settings: request.data ?? DEFAULT_STORE_SETTINGS, isPending: enabled && request.isPending, error: request.error, refetch: request.refetch }
}

/** Standard delivery when the store offers it, else the first enabled method. */
export const defaultShippingMethodId = (settings) =>
  (settings.shippingMethods.find((method) => method.id === 'standard') ?? settings.shippingMethods[0])?.id ?? 'standard'
