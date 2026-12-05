import { afterEach, describe, expect, it, vi } from 'vitest'
import { cartPricingKey } from '../queries/orderQueries'
import { cartReducer, CART_ACTIONS, EMPTY_CART } from '../reducers/cartReducer'
import { wishlistReducer, WISHLIST_ACTIONS } from '../reducers/wishlistReducer'
import { STORAGE_KEYS } from '../constants/storageKeys'
import { lineNotice } from './cartNotice'

// Phase 31 (builder B): R30 (store currency remembered; the price note is saved as numbers), R31 (the price
// check is cached per customer), R32 (a gift card keeps "Choose options" in the wishlist).

afterEach(() => {
  window.localStorage.clear()
  vi.resetModules()
})

describe('R30: the store currency is remembered', () => {
  it('prices start in the last known store currency (taka), not dollars', async () => {
    window.localStorage.setItem(STORAGE_KEYS.storeLook, JSON.stringify({ currency: { code: 'BDT', symbol: '৳', decimals: 2 }, banglaDigits: true }))
    vi.resetModules()
    const { getStoreCurrency } = await import('./displayCurrency')
    const { formatBasePrice, formatPrice } = await import('./formatters')
    expect(getStoreCurrency()).toEqual({ code: 'BDT', symbol: '৳', decimals: 2 })
    expect(formatBasePrice(1250)).toBe('৳1,250.00')
    expect(formatPrice(1250)).toBe('৳1,250.00')
  })

  it('nothing remembered, or something unusable: dollars as before', async () => {
    vi.resetModules()
    expect((await import('./displayCurrency')).getStoreCurrency().code).toBe('USD')
    window.localStorage.setItem(STORAGE_KEYS.storeLook, '{"currency":{"code":"taka!"}}')
    vi.resetModules()
    expect((await import('./displayCurrency')).getStoreCurrency().code).toBe('USD')
  })

  it('the settings answer wins and is remembered for the next visit', async () => {
    window.localStorage.setItem(STORAGE_KEYS.storeLook, JSON.stringify({ currency: { code: 'BDT', symbol: '৳', decimals: 2 }, banglaDigits: true }))
    vi.resetModules()
    vi.doMock('../services/apiClient', () => ({ apiClient: { get: async () => ({ data: { store_name: 'X', currency: { code: 'EUR', symbol: '€', decimals: 2 }, bangla_digits: false } }) } }))
    const { getStoreSettings } = await import('../services/contentService')
    const { getStoreCurrency } = await import('./displayCurrency')
    expect(getStoreCurrency().code).toBe('BDT')
    await getStoreSettings()
    expect(getStoreCurrency().code).toBe('EUR')
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEYS.storeLook))).toEqual({ currency: { code: 'EUR', symbol: '€', decimals: 2 }, banglaDigits: false })
    vi.doUnmock('../services/apiClient')
  })

  const iphone = { id: 123, title: 'iPhone 13', brand: 'Apple', category: 'smartphones', thumbnail: 't.png', price: 999.99, discountPercentage: 9.37, rating: 4, stock: 5, minimumOrderQuantity: 1, availabilityStatus: 'In Stock' }
  const cartWith = () => cartReducer(EMPTY_CART, { type: CART_ACTIONS.ADDED, product: iphone, quantity: 1 })

  it('the "price changed" note is saved as numbers and written when shown', () => {
    const refreshed = cartReducer(cartWith(), { type: CART_ACTIONS.PRODUCTS_REFRESHED, products: [{ ...iphone, price: 1100 }] }).items[0]
    expect(refreshed.notice).toBeNull()
    expect(refreshed.priceNotice).toEqual({ from: expect.any(Number), to: expect.any(Number) })
    expect(JSON.stringify(refreshed)).not.toMatch(/\$/)
    expect(lineNotice(refreshed)).toMatch(/^Price changed from \$\d/)
  })

  it('old saved notes (plain text) still display', () => {
    expect(lineNotice({ notice: 'Price changed from $1.00 to $2.00.' })).toBe('Price changed from $1.00 to $2.00.')
    expect(lineNotice({ notice: null })).toBeNull()
  })
})

describe('R31: the price check key says who it is for', () => {
  const input = { items: [{ productId: 1, quantity: 1 }], couponCode: null }
  it('differs between a guest and a customer, and between customers', () => {
    expect(cartPricingKey(input, null)).not.toEqual(cartPricingKey(input, 5))
    expect(cartPricingKey(input, 5)).not.toEqual(cartPricingKey(input, 6))
    expect(cartPricingKey(input, 5)).toEqual(cartPricingKey(input, 5))
  })
  it('still starts with the name and the lines (the saved-cart sync reads those)', () => {
    expect(cartPricingKey(input, 5).slice(0, 2)).toEqual(['cart-pricing', ['1x1']])
  })
})

describe('R32: a gift card keeps its "Choose options" button after the wishlist refreshes', () => {
  const gift = { id: 9, title: 'Gift card', brand: null, category: 'gift-cards', thumbnail: 't.png', price: 25, stock: 99, type: 'gift_card', hasVariants: false }
  const plain = { id: 10, title: 'Lamp', price: 5, stock: 3, hasVariants: false }

  it('hasVariants stays for a gift card and is dropped for a plain product', () => {
    let state = wishlistReducer({ items: [] }, { type: WISHLIST_ACTIONS.ADDED, product: gift })
    state = wishlistReducer(state, { type: WISHLIST_ACTIONS.ADDED, product: { ...plain, hasVariants: true } })
    expect(state.items.map((item) => item.hasVariants)).toEqual([true, true])
    const refreshed = wishlistReducer(state, { type: WISHLIST_ACTIONS.PRODUCTS_REFRESHED, products: [gift, plain] })
    const byId = Object.fromEntries(refreshed.items.map((item) => [item.productId, item]))
    expect(byId[9].hasVariants).toBe(true)
    expect(byId[10].hasVariants).toBeUndefined()
  })
})
