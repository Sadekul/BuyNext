import { apiClient } from './apiClient'
import { normalizeHome, normalizePage, normalizeStoreSettings } from './adapters/contentAdapter'
import { rememberStoreLook, setStoreCurrency } from '../utils/displayCurrency'
import { applyBanglaDigits } from '../i18n'

/*
 * The admin's CMS content and store settings from BuyNest's Laravel API,
 * through the catalog service on this site's own address (/api/catalog →
 * /api/v1, frontend/server/catalogApi.js). REAL_SHOP only: the demo keeps
 * its static content (data/homeContent.js, constants/store.js).
 */

const CATALOG = { sameOrigin: true }

/** GET /api/catalog/home → { hero, banners, featuredProducts, heroMode, slides, slider }. */
export async function getHomeContent({ signal } = {}) {
  return normalizeHome(await apiClient.get('/api/catalog/home', { ...CATALOG, signal }))
}

/** GET /api/catalog/pages/:slug → a published CMS page. ApiError 404 when unknown or unpublished. */
export async function getCmsPage(slug, { signal } = {}) {
  return normalizePage(await apiClient.get(`/api/catalog/pages/${encodeURIComponent(slug)}`, { ...CATALOG, signal }))
}

/** GET /api/catalog/store → the shipping, payment, country, and checkout rules the server applies. */
export async function getStoreSettings({ signal } = {}) {
  const settings = normalizeStoreSettings(await apiClient.get('/api/catalog/store', { ...CATALOG, signal }))
  // Phase 12: every price is written in the store currency from here on (before any component sees these settings).
  setStoreCurrency(settings.currency)
  // Phase 13: Bangla digits (০–৯) in Bangla, unless the store turned them off.
  applyBanglaDigits(settings.banglaDigits)
  // Phase 31 (R30): remembered, so the next page load starts in this currency.
  rememberStoreLook(settings.banglaDigits)
  return settings
}
