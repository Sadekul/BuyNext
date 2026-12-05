import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { adminKeys, createCreditMemo, createInvoice, createReturn, createShipment, getRefundable, getSettings, updateOrder } from '../api/admin'
import { useAdminAuth } from '../auth/useAdminAuth'
import Field from './Field'
import FormDialog from './FormDialog'
import { ErrorState, Loading } from './States'
import { formatMoney, storeCode } from '../utils/format'
import { CARRIERS, heldAdvance, paidThroughProvider } from '../utils/orders'
// Phase 11 §4: refunds settle reward points first, then the gift card, then the payment method.
import { formatPoints, refundSplit } from '../utils/rewards'
// Phase 14 §4: unconfirmed cash on delivery orders ship only with a reason; the cash collected on delivery.
import { amountToCollect, awaitsConfirmation, confirmationOf, confirmationStatus } from '../utils/bangladesh'

/*
 * The actions on a real order, each in its own dialog with its own note and
 * "email the customer" choice (docs/backend/PHASE3_CONTRACT.md). Every
 * dialog calls `onDone(message)` after the server agreed, or `onCancel()`.
 * The server is the judge: its 422 messages appear on the fields they
 * concern, or above the buttons.
 */

const toCents = (value) => Math.round(value * 100)
const firstError = (error, field) => error?.fieldErrors?.[field]?.[0]
// A 422 without a field this form shows: the first message the server gave, else its summary.
const formError = (error, shownFields = []) => {
  if (!error) return null
  const other = Object.entries(error.fieldErrors ?? {}).find(([field]) => !shownFields.some((shown) => field === shown || field.startsWith(`${shown}.`)))
  if (other) return other[1][0]
  return error.fieldErrors ? null : error.message
}

function NoteAndEmail({ note, setNote, notify, setNotify, error, emailLabel = 'Email the customer', noteHint }) {
  return (
    <>
      <Field label="Note (optional)" error={error} hint={noteHint ?? 'Added to the order history, which the customer can see.'}>
        {(a11y) => <textarea {...a11y} rows={2} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />}
      </Field>
      <label className="checkbox">
        <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
        {emailLabel}
      </label>
    </>
  )
}

/** Invoice: records that the order total was paid (pending payment → processing). */
export function InvoiceDialog({ order, onDone, onCancel }) {
  const [note, setNote] = useState('')
  const [notify, setNotify] = useState(true)
  // Phase 29 (R41): approving a cash on delivery advance held for the risk check records the advance only.
  const advance = heldAdvance(order)
  const rest = advance === null ? 0 : amountToCollect(order)
  const create = useMutation({
    mutationFn: () => createInvoice(order.number, { note: note.trim() || undefined, notifyCustomer: notify }),
    onSuccess: ({ invoice }) => {
      const moved = order.status === 'pending_payment' ? ' The order is now processing.' : ''
      const what = advance === null ? 'payment' : 'advance'
      onDone(`Invoice ${invoice.number} created: ${what} of ${formatMoney(invoice.amount, order.currency)} recorded.${moved}${notify ? ' The customer was emailed.' : ''}`)
    },
  })
  return (
    <FormDialog
      isOpen
      title={`Invoice order ${order.number}`}
      description={
        advance !== null
          ? `Records the advance of ${formatMoney(advance, order.currency)} that SSLCommerz took and held for the risk check (check it in SSLCommerz's panel first). ${
              rest > 0 ? `The other ${formatMoney(rest, order.currency)} is still collected on delivery.` : 'Nothing is left to collect on delivery.'
            }`
          : // Phase 12 §3: SSLCommerz (bKash, Nagad, cards) records its payments too.
            order.payment?.canPay && order.payment.provider === 'sslcommerz'
          ? `Records a payment of ${formatMoney(order.totals.total, order.currency)}, the order total. SSLCommerz payments (bKash, Nagad, cards) are recorded by themselves when SSLCommerz confirms them (use Check payment if one seems missing): invoice by hand only if the customer paid another way.`
          : order.payment?.canPay && order.payment.provider === 'paypal'
          ? `Records a payment of ${formatMoney(order.totals.total, order.currency)}, the order total. PayPal payments are recorded by themselves when PayPal confirms them: invoice by hand only if the customer paid another way.`
          : order.payment?.canPay
          ? `Records a payment of ${formatMoney(order.totals.total, order.currency)}, the order total. Card payments through Stripe are recorded by themselves when Stripe confirms them: invoice by hand only if the customer paid another way.`
          : `Records a payment of ${formatMoney(order.totals.total, order.currency)}, the order total. No payment provider is connected yet: invoice once the money has arrived.`
      }
      submitLabel="Create invoice"
      busy={create.isPending}
      error={formError(create.error, ['note'])}
      onSubmit={() => create.mutate()}
      onCancel={onCancel}
    >
      <NoteAndEmail note={note} setNote={setNote} notify={notify} setNotify={setNotify} error={firstError(create.error, 'note')} emailLabel="Email the customer a payment receipt" />
    </FormDialog>
  )
}

/** Shipment: carrier and tracking number; the order becomes shipped. */
export function ShipDialog({ order, onDone, onCancel }) {
  const [carrier, setCarrier] = useState('')
  const [tracking, setTracking] = useState('')
  const [note, setNote] = useState('')
  const [notify, setNotify] = useState(true)
  const [errors, setErrors] = useState({})
  // Phase 14 §4: not confirmed by phone yet: shipping anyway needs a reason (audited).
  const unconfirmed = awaitsConfirmation(order)
  const [override, setOverride] = useState(false)
  const [overrideReason, setOverrideReason] = useState('')
  const create = useMutation({
    mutationFn: () =>
      createShipment(order.number, {
        carrier,
        trackingNumber: tracking.trim() || undefined,
        note: note.trim() || undefined,
        notifyCustomer: notify,
        ...(unconfirmed && override && { confirmationOverride: overrideReason.trim() }),
      }),
    onSuccess: ({ shipment }) => {
      const tracked = shipment.trackingNumber ? ` with ${shipment.carrierLabel} tracking number ${shipment.trackingNumber}` : ` with ${shipment.carrierLabel}`
      onDone(`Shipment ${shipment.number} created${tracked}. The order is now shipped.${notify ? ' The customer was emailed.' : ''}`)
    },
    onError: (error) => setErrors(error.fieldErrors ?? {}),
  })

  function submit() {
    const found = {}
    if (!carrier) found.carrier = ['Choose a carrier.']
    if (tracking.trim() && !/^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/.test(tracking.trim())) found.trackingNumber = ['Use up to 64 letters, digits, spaces, or dashes.']
    if (unconfirmed && !override) found.overrideConfirmation = ['Confirm the order by phone first, or tick “Ship without confirmation” and give the reason.']
    if (unconfirmed && override && overrideReason.trim().length < 3) found.confirmationOverride = ['Give the reason for shipping without confirmation (at least 3 characters).']
    setErrors(found)
    if (Object.keys(found).length === 0) create.mutate()
  }

  return (
    <FormDialog
      isOpen
      title={`Ship order ${order.number}`}
      description="Ships every item in one parcel."
      submitLabel="Create shipment"
      busy={create.isPending}
      error={formError(create.error, ['carrier', 'trackingNumber', 'note', ...(unconfirmed ? ['confirmationOverride', 'overrideConfirmation'] : [])])}
      onSubmit={submit}
      onCancel={onCancel}
    >
      {unconfirmed && (
        <fieldset className="form__fieldset ship-override">
          <legend>Not confirmed by phone</legend>
          <p className="field__hint">
            This cash on delivery order is “{confirmationStatus(confirmationOf(order)).label.toLowerCase()}”. Orders are shipped once the customer confirms; to ship it anyway,
            say why (it is kept in the audit log).
          </p>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={override}
              aria-invalid={errors.overrideConfirmation ? true : undefined}
              aria-describedby={errors.overrideConfirmation ? 'ship-override-error' : undefined}
              onChange={(event) => setOverride(event.target.checked)}
            />
            Ship without confirmation
          </label>
          {errors.overrideConfirmation && (
            <span id="ship-override-error" className="field__error">
              {errors.overrideConfirmation[0]}
            </span>
          )}
          {override && (
            <Field label="Reason" error={errors.confirmationOverride?.[0]}>
              {(a11y) => <input {...a11y} value={overrideReason} maxLength={500} onChange={(event) => setOverrideReason(event.target.value)} />}
            </Field>
          )}
        </fieldset>
      )}
      <Field label="Carrier" error={errors.carrier?.[0]}>
        {(a11y) => (
          <select {...a11y} value={carrier} onChange={(event) => setCarrier(event.target.value)}>
            <option value="">Choose…</option>
            {Object.entries(CARRIERS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Tracking number (optional)" error={errors.trackingNumber?.[0]} hint="DHL, FedEx, UPS, USPS, Steadfast, Pathao, and RedX numbers become a tracking link in the customer's email and order page.">
        {(a11y) => <input {...a11y} value={tracking} maxLength={64} autoComplete="off" onChange={(event) => setTracking(event.target.value)} />}
      </Field>
      <NoteAndEmail note={note} setNote={setNote} notify={notify} setNotify={setNotify} error={errors.note?.[0]} emailLabel="Email the customer the tracking details" />
    </FormDialog>
  )
}

/** "Mark as delivered" or "Cancel order": plain status changes, with a note. */
export function StatusDialog({ order, status, onDone, onCancel }) {
  const [note, setNote] = useState('')
  const [notify, setNotify] = useState(true)
  const cancelling = status === 'cancelled'
  const change = useMutation({
    mutationFn: () => updateOrder(order.number, { status, note: note.trim() || undefined, notifyCustomer: notify }),
    onSuccess: () => onDone(`${cancelling ? 'Order cancelled; the items are back in stock.' : 'Marked as delivered.'}${notify ? ' The customer was emailed.' : ''}`),
  })
  const statusError = firstError(change.error, 'status')
  return (
    <FormDialog
      isOpen
      title={cancelling ? `Cancel order ${order.number}?` : `Mark order ${order.number} as delivered?`}
      description={cancelling ? "The items go back into stock and the order can't be reopened." : undefined}
      submitLabel={cancelling ? 'Cancel order' : 'Mark as delivered'}
      danger={cancelling}
      busy={change.isPending}
      error={statusError ?? formError(change.error, ['note', 'status'])}
      onSubmit={() => change.mutate()}
      onCancel={onCancel}
    >
      <NoteAndEmail note={note} setNote={setNote} notify={notify} setNotify={setNotify} error={firstError(change.error, 'note')} />
    </FormDialog>
  )
}

/**
 * Phase 14 §4: "Mark as delivered" for a cash on delivery order: staff
 * confirm the cash the courier collected. The full amount pays the order
 * (it is invoiced with the cash line and any advance); less is a short
 * collection, kept with a note: the rest stays due and admins are notified.
 */
export function CodCollectionDialog({ order, onDone, onCancel }) {
  const due = amountToCollect(order)
  const [collected, setCollected] = useState(String(due))
  const [shortNote, setShortNote] = useState('')
  const [note, setNote] = useState('')
  const [notify, setNotify] = useState(true)
  const [errors, setErrors] = useState({})
  const value = collected.trim() === '' ? NaN : Number(collected)
  const isShort = Number.isFinite(value) && toCents(value) < toCents(due)
  const change = useMutation({
    mutationFn: () =>
      updateOrder(order.number, {
        status: 'delivered',
        collectedAmount: value,
        ...(isShort && { collectionNote: shortNote.trim() }),
        note: note.trim() || undefined,
        notifyCustomer: notify,
      }),
    onSuccess: () =>
      onDone(
        isShort
          ? `Marked as delivered with ${formatMoney(value, order.currency)} collected; ${formatMoney((toCents(due) - toCents(value)) / 100, order.currency)} is still due.${notify ? ' The customer was emailed.' : ''}`
          : `Marked as delivered; ${formatMoney(value, order.currency)} collected and the order is paid.${notify ? ' The customer was emailed.' : ''}`,
      ),
    onError: (error) => setErrors(error.fieldErrors ?? {}),
  })

  function submit() {
    const found = {}
    if (!Number.isFinite(value) || value < 0 || !hasCents(value)) found.collectedAmount = ['Enter the amount collected, with at most 2 decimals.']
    else if (toCents(value) > toCents(due)) found.collectedAmount = [`That is more than the ${formatMoney(due, order.currency)} due.`]
    if (isShort && !shortNote.trim()) found.collectionNote = ['Say why less was collected.']
    setErrors(found)
    if (Object.keys(found).length === 0) change.mutate()
  }

  return (
    <FormDialog
      isOpen
      title={`Mark order ${order.number} as delivered?`}
      description={`Cash on delivery: ${formatMoney(due, order.currency)} to collect. Confirm what the courier collected.`}
      submitLabel="Mark as delivered"
      busy={change.isPending}
      error={formError(change.error, ['collectedAmount', 'collectionNote', 'note', 'status'])}
      onSubmit={submit}
      onCancel={onCancel}
    >
      <Field label={`Amount collected (${order.currency ?? storeCode()})`} error={errors.collectedAmount?.[0] ?? firstError(change.error, 'status')} hint="The full amount pays the order and invoices it.">
        {(a11y) => <input {...a11y} type="number" inputMode="decimal" min="0" step="0.01" value={collected} onChange={(event) => setCollected(event.target.value)} />}
      </Field>
      {isShort && (
        <Field label="Why less was collected" error={errors.collectionNote?.[0]} hint={`${formatMoney((toCents(due) - Math.max(toCents(value), 0)) / 100, order.currency)} stays due; admins are notified.`}>
          {(a11y) => <textarea {...a11y} rows={2} maxLength={500} value={shortNote} onChange={(event) => setShortNote(event.target.value)} />}
        </Field>
      )}
      <NoteAndEmail note={note} setNote={setNote} notify={notify} setNotify={setNotify} error={errors.note?.[0]} />
    </FormDialog>
  )
}

/** Text field → number (empty = 0); NaN when it isn't a number. */
const amount = (text) => (text.trim() === '' ? 0 : Number(text))
const hasCents = (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6

const REFUND_DESCRIPTION = 'Records a refund (credit memo). No payment provider is connected yet: return the money yourself by the original payment method.'
// Phase 8: paid by card through Stripe, the API refunds the card itself before saving the memo.
const STRIPE_REFUND_DESCRIPTION = "Records a refund (credit memo). The refund goes back to the customer's card through Stripe; if Stripe refuses it, nothing is saved."
// Phase 10 §3: the same through PayPal.
const PAYPAL_REFUND_DESCRIPTION = "Records a refund (credit memo). The refund goes back through PayPal to the customer's PayPal account; if PayPal refuses it, nothing is saved and PayPal's reason is shown here."
// Phase 12 §3: the same through SSLCommerz (bKash, Nagad, or the card the customer paid with).
const SSLCOMMERZ_REFUND_DESCRIPTION =
  "Records a refund (credit memo). The refund goes back through SSLCommerz to the customer's bKash, Nagad, or card; if SSLCommerz refuses it, nothing is saved and its reason is shown here. Refunds can take a few days to reach the customer."
// Phase 10 §5: part (or all) of it was paid by gift card.
const GIFT_CARD_REFUND_NOTE = ' Money goes back to the gift card first, up to what it paid; the rest by the other payment method.'

// Phase 10 §5: a gift card paid the whole order.
const GIFT_CARD_ONLY_REFUND_DESCRIPTION = 'Records a refund (credit memo). The money goes back to the gift card the order was paid with.'

// Phase 11 §4: points paid part of it, or the order earned points.
const POINTS_REFUND_NOTE = ' Reward points that paid for it go back first, in proportion, then the gift card, then the payment method.'
const EARNED_POINTS_NOTE = ' Points the order earned are taken back in proportion (never below a zero balance).'

function refundDescription(order) {
  const points = order.rewardPoints?.spent > 0
  const earned = order.rewardPoints?.earned > 0 ? EARNED_POINTS_NOTE : ''
  if (order.paymentMethod === 'gift_card' && !points) return `${GIFT_CARD_ONLY_REFUND_DESCRIPTION}${earned}`
  if (order.paymentMethod === 'gift_card' || order.paymentMethod === 'reward_points') return `Records a refund (credit memo).${POINTS_REFUND_NOTE}${earned}`
  const provider = paidThroughProvider(order)
  const base = provider === 'stripe' ? STRIPE_REFUND_DESCRIPTION : provider === 'paypal' ? PAYPAL_REFUND_DESCRIPTION : provider === 'sslcommerz' ? SSLCOMMERZ_REFUND_DESCRIPTION : REFUND_DESCRIPTION
  const note = points ? POINTS_REFUND_NOTE : order.giftCardPayment?.amount > 0 ? GIFT_CARD_REFUND_NOTE : ''
  return `${base}${note}${earned}`
}
/** After the refund: where the money is going (phase 8 Stripe, phase 10 PayPal and gift cards). */
function refundDestination(order, creditMemo) {
  const parts = []
  // Phase 11 §4: points given back first, and earned points taken back.
  if (creditMemo.rewardPointsReturned > 0) parts.push(` ${formatPoints(creditMemo.rewardPointsReturned)} (${formatMoney(creditMemo.rewardPointsRefund ?? 0, order.currency)}) went back to the customer's balance.`)
  if (creditMemo.rewardPointsReversed > 0) parts.push(` ${formatPoints(creditMemo.rewardPointsReversed)} earned on the order were taken back.`)
  if (creditMemo.giftCardRefund > 0) parts.push(` ${formatMoney(creditMemo.giftCardRefund, order.currency)} went back to the gift card.`)
  const other = toCents(creditMemo.total) - toCents(creditMemo.giftCardRefund ?? 0) - toCents(creditMemo.rewardPointsRefund ?? 0)
  if (other <= 0 && (creditMemo.giftCardRefund > 0 || creditMemo.rewardPointsRefund > 0)) return parts.join('')
  const provider = paidThroughProvider(order)
  if (provider === 'paypal') parts.push(' PayPal is returning the money to the customer.')
  // Phase 12 §3: SSLCommerz may answer "processing" (accepted, still on its way).
  else if (provider === 'sslcommerz') parts.push(creditMemo.refundStatus === 'processing' ? ' SSLCommerz accepted the refund and is still processing it.' : ' SSLCommerz is returning the money to the customer.')
  else if (creditMemo.refundReference || provider === 'stripe') parts.push(" Stripe is returning the money to the customer's card.")
  else if (order.paymentMethod !== 'gift_card') parts.push(' Return the money by the original payment method.')
  return parts.join('')
}

/**
 * Credit memo: per-item quantities (bounded by what is still refundable),
 * shipping, an adjustment, and restocking. The total updates as you type; the
 * server computes the exact amounts (each line's share of the coupon, to the cent).
 */
export function RefundDialog({ order, prefill, onDone, onCancel }) {
  const limits = useQuery({ queryKey: adminKeys.refundable(order.number), queryFn: ({ signal }) => getRefundable(order.number, { signal }), staleTime: 0 })
  if (limits.data) return <RefundForm order={order} limits={limits.data} prefill={prefill} onDone={onDone} onCancel={onCancel} />
  return (
    <FormDialog isOpen wide title={`Refund order ${order.number}`} description={refundDescription(order)} submitLabel="Refund" busy onSubmit={() => {}} onCancel={onCancel}>
      {limits.isPending ? <Loading label="Loading what can be refunded…" /> : <ErrorState error={limits.error} onRetry={limits.refetch} />}
    </FormDialog>
  )
}

// unit_refund is rounded down; the last unit of each line takes the leftover cents.
const ESTIMATE_NOTE = 'An estimate: the last unit of each line includes any leftover cents. The credit memo shows the exact amount.'

/**
 * `prefill` (phase 6, "Refund this return"): { returnNumber, quantities: { orderItemId: n }, restock }.
 * The credit memo then names the return, which becomes refunded; items the
 * return already put back into stock are not restocked twice (the API makes sure).
 */
function RefundForm({ order, limits, prefill, onDone, onCancel }) {
  const [quantities, setQuantities] = useState(() =>
    Object.fromEntries(limits.items.map((item) => [item.orderItemId, prefill?.quantities?.[item.orderItemId] ? String(Math.min(prefill.quantities[item.orderItemId], item.refundable)) : ''])),
  )
  const [shipping, setShipping] = useState('')
  const [adjustment, setAdjustment] = useState('')
  const [restock, setRestock] = useState(prefill?.restock ?? false) // like the API: stock goes back only when asked
  const [note, setNote] = useState('')
  const [notify, setNotify] = useState(true)
  const [errors, setErrors] = useState({})

  const chosen = limits.items.map((item) => ({ item, quantity: amount(quantities[item.orderItemId]) }))
  const shippingValue = amount(shipping)
  const adjustmentValue = amount(adjustment)
  // Whole cents, so the total never shows floating-point noise.
  const totalCents =
    chosen.reduce((sum, { item, quantity }) => sum + (Number.isInteger(quantity) && quantity > 0 ? toCents(item.unitRefund) * quantity : 0), 0) +
    (Number.isFinite(shippingValue) ? toCents(shippingValue) : 0) +
    (Number.isFinite(adjustmentValue) ? toCents(adjustmentValue) : 0)

  const create = useMutation({
    mutationFn: (values) => createCreditMemo(order.number, values),
    onSuccess: ({ creditMemo }) => {
      const full = toCents(creditMemo.total) >= toCents(limits.maxTotal)
      onDone(
        `Credit memo ${creditMemo.number} created: ${formatMoney(creditMemo.total, order.currency)} refunded${creditMemo.restocked ? ' and the items returned to stock' : ''}.${prefill?.returnNumber ? ` Return ${prefill.returnNumber} is now refunded.` : ''}${full ? ' The order is now closed.' : ''}${notify ? ' The customer was emailed.' : ''}${refundDestination(order, creditMemo)}`,
      )
    },
    onError: (error, sent) => {
      // The server numbers items by their place in what was sent: "items.0.quantity" → that order item's field.
      const mapped = {}
      for (const [field, messages] of Object.entries(error.fieldErrors ?? {})) {
        const match = /^items\.(\d+)\./.exec(field)
        const item = match && sent.items[Number(match[1])]
        if (item) mapped[`item-${item.orderItemId}`] = messages
        else mapped[field] = messages
      }
      setErrors(mapped)
    },
  })

  function submit() {
    const found = {}
    for (const { item, quantity } of chosen) {
      if (!Number.isInteger(quantity) || quantity < 0) found[`item-${item.orderItemId}`] = ['Enter a whole number.']
      else if (quantity > item.refundable) found[`item-${item.orderItemId}`] = [item.refundable === 0 ? 'Already refunded in full.' : `At most ${item.refundable} can be refunded.`]
    }
    if (!Number.isFinite(shippingValue) || shippingValue < 0 || !hasCents(shippingValue)) found.shippingRefund = ['Enter an amount of 0 or more, with at most 2 decimals.']
    else if (toCents(shippingValue) > toCents(limits.shippingRefundable)) found.shippingRefund = [`At most ${formatMoney(limits.shippingRefundable, order.currency)} of shipping can be refunded.`]
    if (!Number.isFinite(adjustmentValue) || !hasCents(adjustmentValue)) found.adjustment = ['Enter an amount with at most 2 decimals.']
    if (Object.keys(found).length === 0) {
      if (totalCents <= 0) found.total = [`Choose something to refund: the total must be above ${formatMoney(0, order.currency)}.`]
      else if (totalCents > toCents(limits.maxTotal)) found.total = [`The total can't be more than ${formatMoney(limits.maxTotal, order.currency)}, what is left to refund.`]
    }
    setErrors(found)
    if (Object.keys(found).length > 0) return
    const items = chosen.filter(({ quantity }) => quantity > 0).map(({ item, quantity }) => ({ orderItemId: item.orderItemId, quantity }))
    create.mutate({
      items,
      shippingRefund: shippingValue,
      adjustment: adjustmentValue,
      restock,
      note: note.trim() || undefined,
      notifyCustomer: notify,
      ...(prefill?.returnNumber && { returnNumber: prefill.returnNumber }),
    })
  }

  const totalError = errors.total?.[0] ?? errors.items?.[0]
  // Phase 10 §5 and 11 §4: how the refund divides between points, the gift card, and the other method.
  const split = refundSplit(order, totalCents, limits)
  return (
    <FormDialog
      isOpen
      wide
      title={prefill?.returnNumber ? `Refund return ${prefill.returnNumber}` : `Refund order ${order.number}`}
      description={prefill?.returnNumber ? `${refundDescription(order)} Filled in with the returned items of order ${order.number}.` : refundDescription(order)}
      submitLabel={`Refund ${formatMoney(Math.max(totalCents, 0) / 100, order.currency)}`}
      busy={create.isPending}
      error={formError(create.error, ['items', 'shippingRefund', 'adjustment', 'restock', 'note', 'total'])}
      onSubmit={submit}
      onCancel={onCancel}
    >
      <table className="table refund-table">
        <caption className="visually-hidden">Items to refund</caption>
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col" className="num">
              Ordered
            </th>
            <th scope="col" className="num">
              Refunded
            </th>
            <th scope="col" className="num">
              Per unit
            </th>
            <th scope="col" className="num">
              Refund qty
            </th>
          </tr>
        </thead>
        <tbody>
          {limits.items.map((item) => {
            const key = `item-${item.orderItemId}`
            const error = errors[key]?.[0]
            const id = `refund-qty-${item.orderItemId}`
            return (
              <tr key={item.orderItemId}>
                <th scope="row">
                  {item.name}
                  {item.variantLabel && ` (${item.variantLabel})`}
                  {item.sku && <small className="muted"> · {item.sku}</small>}
                  {error && (
                    <span id={`${id}-error`} className="field__error">
                      {error}
                    </span>
                  )}
                </th>
                <td className="num">{item.ordered}</td>
                <td className="num">{item.refunded}</td>
                <td className="num">{formatMoney(item.unitRefund, order.currency)}</td>
                <td className="num">
                  <label htmlFor={id} className="visually-hidden">
                    Quantity of {item.variantLabel ? `${item.name} (${item.variantLabel})` : item.name} to refund (up to {item.refundable})
                  </label>
                  <input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max={item.refundable}
                    step="1"
                    placeholder="0"
                    disabled={item.refundable === 0}
                    value={quantities[item.orderItemId]}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-error` : undefined}
                    onChange={(event) => setQuantities((current) => ({ ...current, [item.orderItemId]: event.target.value }))}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="form__grid">
        <Field label={`Shipping refund (${order.currency ?? storeCode()})`} error={errors.shippingRefund?.[0]} hint={`Up to ${formatMoney(limits.shippingRefundable, order.currency)}.`}>
          {(a11y) => <input {...a11y} type="number" inputMode="decimal" step="0.01" min="0" max={limits.shippingRefundable} placeholder="0.00" value={shipping} onChange={(event) => setShipping(event.target.value)} />}
        </Field>
        <Field label={`Adjustment (${order.currency ?? storeCode()})`} error={errors.adjustment?.[0]} hint="Extra amount to refund; negative to keep a fee (e.g. -5.00).">
          {(a11y) => <input {...a11y} type="number" inputMode="decimal" step="0.01" placeholder="0.00" value={adjustment} onChange={(event) => setAdjustment(event.target.value)} />}
        </Field>
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={restock} onChange={(event) => setRestock(event.target.checked)} />
        Return the refunded items to stock
      </label>
      {prefill?.returnNumber && prefill.alreadyRestocked && <p className="field__hint">The return already put its items back into stock when it was received; they won't be added twice.</p>}
      <NoteAndEmail note={note} setNote={setNote} notify={notify} setNotify={setNotify} error={errors.note?.[0]} emailLabel="Email the customer about the refund" />
      {/* Live total: announced politely as it changes. */}
      <p className="refund-total" aria-live="polite">
        <span>Estimated total to refund</span>
        <span>
          {formatMoney(totalCents / 100, order.currency)} <span className="muted">of {formatMoney(limits.maxTotal, order.currency)} left</span>
        </span>
      </p>
      <p className="field__hint">{ESTIMATE_NOTE}</p>
      {split && <RefundSplit split={split} order={order} />}
      {totalError && (
        <p id="refund-total-error" className="field__error" role="alert">
          {totalError}
        </p>
      )}
    </FormDialog>
  )
}

/** Phase 10 §5 and 11 §4: the refund's split, as the server will make it (announced as it changes). */
function RefundSplit({ split, order }) {
  const provider = paidThroughProvider(order)
  const other = provider === 'paypal' ? 'Through PayPal' : provider === 'stripe' ? 'To the card through Stripe' : provider === 'sslcommerz' ? 'Through SSLCommerz' : 'By the other payment method'
  return (
    <div className="refund-split" aria-live="polite">
      <p className="refund-split__title">How the refund is split</p>
      <dl>
        {split.usedPoints && (
          <div>
            <dt>Back as reward points (about {formatPoints(split.points)})</dt>
            <dd>{formatMoney(split.toPointsCents / 100, order.currency)}</dd>
          </div>
        )}
        {split.usedGiftCard && (
          <div>
            <dt>Back to the gift card{split.last4 && ` ending ${split.last4}`}</dt>
            <dd>{formatMoney(split.toCardCents / 100, order.currency)}</dd>
          </div>
        )}
        {!['gift_card', 'reward_points'].includes(order.paymentMethod) && (
          <div>
            <dt>{other}</dt>
            <dd>{formatMoney(split.otherCents / 100, order.currency)}</dd>
          </div>
        )}
      </dl>
    </div>
  )
}

const DEFAULT_REASONS = ['Damaged', 'Wrong item', 'Not as described', 'No longer needed', 'Other']

/**
 * Create a return for a customer (returns.manage), from the order: which
 * items and how many, the reason, and a comment. The store's rules apply
 * (shipped or delivered, quantities not already returned or refunded); an
 * admin may override the return window.
 */
export function CreateReturnDialog({ order, onDone, onCancel }) {
  const { can } = useAdminAuth()
  const settings = useQuery({ queryKey: adminKeys.settings, queryFn: ({ signal }) => getSettings({ signal }), enabled: can('settings.view'), staleTime: 60_000 })
  const eligibility = order.returnEligibility
  const reasons = eligibility?.reasons?.length ? eligibility.reasons : settings.data?.returns?.returnReasons?.length ? settings.data.returns.returnReasons : DEFAULT_REASONS
  // What the server says is still returnable per line (shipped, minus returned or refunded).
  const lines = (eligibility?.items ?? []).map((item) => ({ orderItemId: item.orderItemId, title: item.name, variantLabel: item.variantLabel, sku: item.sku, quantity: item.ordered, returnable: item.returnable }))
  const windowClosed = eligibility?.code === 'window_closed'
  const [quantities, setQuantities] = useState(() => Object.fromEntries(lines.map((line) => [line.orderItemId, ''])))
  const [reason, setReason] = useState('')
  const [comment, setComment] = useState('')
  const [overrideWindow, setOverrideWindow] = useState(windowClosed)
  const [notify, setNotify] = useState(true)
  const [errors, setErrors] = useState({})
  const create = useMutation({
    mutationFn: (values) => createReturn(order.number, values),
    onSuccess: (result) => onDone(`${result.return?.number ? `Return ${result.return.number}` : 'A return'} created for order ${order.number}.${notify ? ' The customer was emailed.' : ''}`),
    onError: (error, sent) => {
      const mapped = {}
      for (const [field, messages] of Object.entries(error.fieldErrors ?? {})) {
        const match = /^items\.(\d+)\./.exec(field)
        const item = match && sent.items[Number(match[1])]
        mapped[item ? `item-${item.orderItemId}` : field] = messages
      }
      setErrors(mapped)
    },
  })

  function submit() {
    const found = {}
    const items = []
    for (const line of lines) {
      const text = quantities[line.orderItemId]
      if (text.trim() === '') continue
      const quantity = Number(text)
      if (!Number.isInteger(quantity) || quantity < 0) found[`item-${line.orderItemId}`] = ['Enter a whole number.']
      else if (quantity > line.returnable) found[`item-${line.orderItemId}`] = [line.returnable === 0 ? 'Nothing left to return.' : `At most ${line.returnable} can be returned.`]
      else if (quantity > 0) items.push({ orderItemId: line.orderItemId, quantity })
    }
    if (items.length === 0 && Object.keys(found).length === 0) found.items = ['Enter how many of at least one item come back.']
    if (!reason) found.reason = ['Choose a reason.']
    setErrors(found)
    if (Object.keys(found).length > 0) return
    create.mutate({ items, reason, comment: comment.trim() || undefined, overrideWindow, notifyCustomer: notify })
  }

  return (
    <FormDialog
      isOpen
      wide
      title={`Create a return for order ${order.number}`}
      description={
        windowClosed && eligibility?.message
          ? `${eligibility.message} As staff you can still create it.`
          : 'Only shipped items can be returned, and not more than were shipped, already returned, or refunded.'
      }
      submitLabel="Create return"
      busy={create.isPending}
      error={formError(create.error, ['items', 'reason', 'comment', 'overrideWindow'])}
      onSubmit={submit}
      onCancel={onCancel}
    >
      {lines.length === 0 ? (
        <p className="muted">{eligibility?.message ?? 'Nothing on this order can be returned.'}</p>
      ) : (
        <table className="table refund-table">
          <caption className="visually-hidden">Items to return</caption>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col" className="num">
                Ordered
              </th>
              <th scope="col" className="num">
                Returnable
              </th>
              <th scope="col" className="num">
                Return qty
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const key = `item-${line.orderItemId}`
              const error = errors[key]?.[0]
              const id = `return-qty-${line.orderItemId}`
              const name = line.variantLabel ? `${line.title} (${line.variantLabel})` : line.title
              return (
                <tr key={line.orderItemId}>
                  <th scope="row">
                    {name}
                    {line.sku && <small className="muted"> · {line.sku}</small>}
                    {error && (
                      <span id={`${id}-error`} className="field__error">
                        {error}
                      </span>
                    )}
                  </th>
                  <td className="num">{line.quantity}</td>
                  <td className="num">{line.returnable}</td>
                  <td className="num">
                    <label htmlFor={id} className="visually-hidden">
                      Quantity of {name} to return (up to {line.returnable})
                    </label>
                    <input
                      id={id}
                      type="number"
                      inputMode="numeric"
                      min="0"
                      max={line.returnable}
                      step="1"
                      placeholder="0"
                      disabled={line.returnable === 0}
                      value={quantities[line.orderItemId]}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? `${id}-error` : undefined}
                      onChange={(event) => setQuantities((current) => ({ ...current, [line.orderItemId]: event.target.value }))}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {errors.items && (
        <p className="field__error" role="alert">
          {errors.items[0]}
        </p>
      )}
      <Field label="Reason" error={errors.reason?.[0]}>
        {(a11y) => (
          <select {...a11y} value={reason} onChange={(event) => setReason(event.target.value)}>
            <option value="">Choose…</option>
            {reasons.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Comment (optional)" error={errors.comment?.[0]} hint="What the customer said; they can see it.">
        {(a11y) => <textarea {...a11y} rows={2} maxLength={1000} value={comment} onChange={(event) => setComment(event.target.value)} />}
      </Field>
      {windowClosed && (
        <label className="checkbox">
          <input type="checkbox" checked={overrideWindow} onChange={(event) => setOverrideWindow(event.target.checked)} />
          Allow it although the return window has passed
        </label>
      )}
      <label className="checkbox">
        <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
        Email the customer about the return
      </label>
    </FormDialog>
  )
}
