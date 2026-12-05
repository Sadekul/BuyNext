import { translate } from '../i18n'
import { formatBasePrice } from './formatters'

/**
 * The note shown under a cart line (phase 31, R30). A "price changed" note is kept as numbers
 * (`priceNotice: { from, to }`) and written here, when it is shown, in the store's money and the
 * shopper's language: text saved at refresh time could carry the wrong currency symbol (a taka store
 * before its settings loaded) or the wrong language. Every other note, and notes saved by earlier
 * versions, are plain text in `notice`.
 */
export function lineNotice(item) {
  if (item?.notice) return item.notice
  if (item?.priceNotice) return translate('cart:notices.priceChanged', { from: formatBasePrice(item.priceNotice.from), to: formatBasePrice(item.priceNotice.to) })
  return null
}
