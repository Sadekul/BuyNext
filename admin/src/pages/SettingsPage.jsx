import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LuPlus, LuTable2, LuTrash2 } from 'react-icons/lu'
import { adminKeys, getSettings, updateSettings } from '../api/admin'
import { useAdminAuth } from '../auth/useAdminAuth'
import Field from '../components/Field'
import PageHeader from '../components/PageHeader'
import { ErrorState, Loading } from '../components/States'
// Phase 11 §4 and §5: reward points and display currencies.
import CurrenciesEditor from '../components/CurrenciesEditor'
import { rewardSettingsValues, rewardsExample } from '../utils/rewards'
// Phase 12 §5: the store currency (read-only) and SSLCommerz.
import { formatMoney, getStoreCurrency, storeCode } from '../utils/format'
import { paymentProviderNote } from '../utils/payments'
// Phase 21: the reports' time zone.
import { rememberZone } from '../utils/reportRange'
import { phase12Keys } from '../api/phase12'
import StatusBadge from '../components/StatusBadge'
// Phase 14 §3 and §4: delivery zones, the default country, cash on delivery.
import { LuMapPinned, LuTruck } from 'react-icons/lu'
// Phase 20: Settings → SMS.
import { LuSmartphone } from 'react-icons/lu'
import { getDeliveryZones, phase14Keys } from '../api/phase14'
import { COD_ADVANCE, advanceAvailability } from '../utils/bangladesh'

const SHIPPING_METHODS = [
  { id: 'standard', label: 'Standard' },
  { id: 'express', label: 'Express' },
  { id: 'nextDay', label: 'Next day' },
]
const PAYMENT_METHODS = [
  { id: 'card', label: 'Credit or debit card' },
  { id: 'paypal', label: 'PayPal' },
  // Phase 12 §3: one hosted page with bKash, Nagad, Rocket, Upay, cards, and internet banking.
  { id: 'sslcommerz', label: 'bKash, Nagad, cards (SSLCommerz)' },
  { id: 'cod', label: 'Cash on delivery' },
]
const KNOWN_COUNTRIES = ['United States', 'Canada', 'United Kingdom', 'Australia', 'Germany', 'Bangladesh', 'India']
const MONEY_FIELDS = ['standardPrice', 'freeShippingThreshold', 'expressPrice', 'nextDayPrice']

const toText = (value) => (value === null || value === undefined ? '' : String(value))
const hasCents = (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
const isMoneyText = (text) => text.trim() !== '' && Number.isFinite(Number(text)) && Number(text) >= 0 && hasCents(Number(text))

/**
 * Store settings, one form per group (General, Shipping, Tax, Checkout,
 * Inventory, Catalog, Returns), each saved on its own. The server applies these rules to
 * every cart and order. Needs settings.view; saving settings.edit.
 */
function SettingsPage() {
  // Phase 9: Settings → Security is the Owner's (the API refuses anyone else).
  const { isOwner } = useAdminAuth()
  const settings = useQuery({ queryKey: adminKeys.settings, queryFn: ({ signal }) => getSettings({ signal }) })
  return (
    <>
      <title>Settings | BuyNest Admin</title>
      <PageHeader title="Settings" description="The rules the store and the server apply to every cart and order." />
      {settings.isPending && <Loading label="Loading settings…" />}
      {settings.error && <ErrorState error={settings.error} onRetry={settings.refetch} />}
      {settings.data && (
        <div className="settings">
          <GeneralForm saved={settings.data.general} />
          {/* Phase 12 §1 and §5: read-only, set on the server. */}
          <StoreCurrencyPanel store={settings.data.store} />
          <ShippingForm saved={settings.data.shipping} />
          <TaxForm saved={settings.data.tax} />
          <CheckoutForm saved={settings.data.checkout} providers={settings.data.store?.paymentProviders} />
          {/* Phase 14 §4: Payment methods → Cash on delivery (only when the API has the settings). */}
          {settings.data.cod?.advance !== undefined && <CodForm saved={settings.data.cod} settings={settings.data} />}
          <InventoryForm saved={settings.data.inventory} />
          <CatalogForm saved={settings.data.catalog ?? {}} />
          {settings.data.returns && <ReturnsForm saved={settings.data.returns} />}
          {isOwner && settings.data.security && <SecurityForm saved={settings.data.security} />}
          {/* Phase 10 §2 and §6: PDF documents and visitor statistics. */}
          {settings.data.documents && <DocumentsForm saved={settings.data.documents} />}
          {settings.data.analytics && <AnalyticsForm saved={settings.data.analytics} />}
          {/* Phase 11 §4 and §5. */}
          {settings.data.rewards && <RewardsForm saved={settings.data.rewards} />}
          <CurrenciesEditor />
        </div>
      )}
    </>
  )
}

/**
 * One settings group's panel: its own Save, its own message, server errors
 * ("shipping.standardPrice") shown on the fields. `toValues()` returns the
 * changes or { errors } from the checks done here first.
 */
function SettingsGroup({ group, title, description, toValues, setErrors, children }) {
  const queryClient = useQueryClient()
  const { can } = useAdminAuth()
  const editable = can('settings.edit')
  const [notice, setNotice] = useState(null)
  const noticeRef = useRef(null)
  const save = useMutation({
    mutationFn: (values) => updateSettings({ [group]: values }),
    onSuccess: (data) => {
      queryClient.setQueryData(adminKeys.settings, data)
      // Phase 21: a new time zone moves every report's days.
      if (group === 'general' && data?.general?.storeTimezone) {
        rememberZone(data.general.storeTimezone)
        queryClient.invalidateQueries({ queryKey: ['report'] })
        queryClient.invalidateQueries({ queryKey: phase12Keys.store }) // the store info every page reads the zone from
      }
      setErrors({})
      setNotice({ tone: 'success', text: `${title} saved.` })
      requestAnimationFrame(() => noticeRef.current?.focus())
    },
    onError: (error) => {
      const prefix = `${group}.`
      setErrors(Object.fromEntries(Object.entries(error.fieldErrors ?? {}).filter(([field]) => field.startsWith(prefix)).map(([field, messages]) => [field.slice(prefix.length), messages])))
      setNotice({ tone: 'error', text: error.fieldErrors ? 'Please check the highlighted fields.' : error.message })
      requestAnimationFrame(() => noticeRef.current?.focus())
    },
  })

  function submit(event) {
    event.preventDefault()
    const result = toValues()
    if (result.errors) {
      setErrors(result.errors)
      setNotice({ tone: 'error', text: 'Please check the highlighted fields.' })
      return
    }
    setErrors({})
    save.mutate(result.values)
  }

  const titleId = `settings-${group}`
  return (
    <form className="panel form settings__group" aria-labelledby={titleId} noValidate onSubmit={submit}>
      <h2 id={titleId} className="panel__title">
        {title}
      </h2>
      {description && <p className="field__hint">{description}</p>}
      <div role={notice?.tone === 'error' ? 'alert' : 'status'}>
        {notice && (
          <p ref={noticeRef} tabIndex={-1} className={notice.tone === 'success' ? 'notice notice--success' : 'form-error'}>
            {notice.text}
          </p>
        )}
      </div>
      <fieldset disabled={!editable} className="form__fieldset">
        {children}
      </fieldset>
      {editable && (
        <div className="form__actions">
          <button type="submit" className="btn btn--primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : `Save ${title.toLowerCase()}`}
          </button>
        </div>
      )}
    </form>
  )
}

const err = (errors, key) => errors[key]?.[0]

function GeneralForm({ saved }) {
  const [values, setValues] = useState({ storeName: toText(saved.storeName), supportEmail: toText(saved.supportEmail), supportPhone: toText(saved.supportPhone), address: toText(saved.address) })
  // Phase 13 §1: the store's default language and Bangla digits (only when the API has them).
  const hasLanguage = saved.defaultLocale !== undefined || saved.banglaDigits !== undefined
  const [language, setLanguage] = useState({ defaultLocale: saved.defaultLocale === 'bn' ? 'bn' : 'en', banglaDigits: saved.banglaDigits !== false })
  // Phase 21 §2: the reports' time zone (only when the API has it).
  const hasTimezone = saved.storeTimezone !== undefined
  const [timezone, setTimezone] = useState(saved.storeTimezone || 'UTC')
  const [errors, setErrors] = useState({})
  const set = (key) => (event) => setValues({ ...values, [key]: event.target.value })
  function toValues() {
    const found = {}
    if (!values.storeName.trim()) found.storeName = ['Enter the store name.']
    if (values.supportEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.supportEmail.trim())) found.supportEmail = ['Enter a valid email address.']
    const texts = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]))
    return Object.keys(found).length > 0 ? { errors: found } : { values: { ...texts, ...(hasLanguage && language), ...(hasTimezone && { storeTimezone: timezone }) } }
  }
  return (
    <SettingsGroup group="general" title="General" description="Shown to shoppers in the footer, emails, and on the contact page." toValues={toValues} errors={errors} setErrors={setErrors}>
      <div className="form__grid">
        <Field label="Store name" error={err(errors, 'storeName')}>
          {(a11y) => <input {...a11y} value={values.storeName} maxLength={100} onChange={set('storeName')} />}
        </Field>
        <Field label="Support email" error={err(errors, 'supportEmail')}>
          {(a11y) => <input {...a11y} type="email" value={values.supportEmail} maxLength={255} onChange={set('supportEmail')} />}
        </Field>
        <Field label="Support phone" error={err(errors, 'supportPhone')}>
          {(a11y) => <input {...a11y} type="tel" value={values.supportPhone} maxLength={40} onChange={set('supportPhone')} />}
        </Field>
      </div>
      <Field label="Address" error={err(errors, 'address')}>
        {(a11y) => <textarea {...a11y} rows={3} value={values.address} maxLength={500} onChange={set('address')} />}
      </Field>
      {hasLanguage && (
        <fieldset className="form__fieldset">
          <legend>Store language</legend>
          <Field
            label="Default store language"
            error={err(errors, 'defaultLocale')}
            hint="What a first visit shows. Shoppers can switch at any time; signed-in customers keep their own choice. The admin stays in English."
          >
            {(a11y) => (
              <select {...a11y} value={language.defaultLocale} onChange={(event) => setLanguage({ ...language, defaultLocale: event.target.value })}>
                <option value="en">English</option>
                <option value="bn">Bangla (বাংলা)</option>
              </select>
            )}
          </Field>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={language.banglaDigits}
              aria-describedby="general-bangla-digits-hint"
              aria-invalid={err(errors, 'banglaDigits') ? true : undefined}
              onChange={(event) => setLanguage({ ...language, banglaDigits: event.target.checked })}
            />
            Use Bangla digits
          </label>
          <p id="general-bangla-digits-hint" className="field__hint">
            In Bangla, numbers, prices and dates are written with Bangla digits (<span lang="bn">৳১,২৫০.০০</span>) in the store, emails and PDFs. Off: Latin digits (
            <span lang="bn">৳</span>1,250.00).
          </p>
          {err(errors, 'banglaDigits') && <span className="field__error">{err(errors, 'banglaDigits')}</span>}
        </fieldset>
      )}
      {hasTimezone && (
        <Field
          label="Time zone"
          error={err(errors, 'storeTimezone')}
          hint="Reports count whole days in this time zone. In Bangladesh choose Asia/Dhaka (UTC+6): with UTC, “today” starts at 6 a.m. in Dhaka."
        >
          {(a11y) => (
            <select {...a11y} value={timezone} onChange={(event) => setTimezone(event.target.value)}>
              {timezoneOptions(timezone).map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.zones.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone === 'Asia/Dhaka' ? 'Asia/Dhaka (Bangladesh, UTC+6)' : zone === 'UTC' ? 'UTC (no offset)' : zone.replaceAll('_', ' ')}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}
        </Field>
      )}
    </SettingsGroup>
  )
}

/** Phase 21: Asia/Dhaka and UTC first, then every zone this browser knows (and the saved one, whatever it is). */
const FIRST_ZONES = ['Asia/Dhaka', 'UTC']
function timezoneOptions(current) {
  let all = []
  try {
    all = Intl.supportedValuesOf('timeZone')
  } catch {
    // an older browser: the two common zones and the saved one
  }
  const rest = [...new Set([...all, ...(FIRST_ZONES.includes(current) ? [] : [current])])].filter((zone) => !FIRST_ZONES.includes(zone)).sort()
  return [
    { label: 'Common', zones: FIRST_ZONES },
    { label: 'All time zones', zones: rest },
  ]
}

/** Checkbox list → the chosen ids, in the list's order. */
/** Checkboxes; an option's `note` ({ tone, label, text }, phase 12: a payment provider's status) shows under it and is read with it. */
function Choices({ legend, options, chosen, onChange, error, hint }) {
  return (
    <fieldset className="form__fieldset choices">
      <legend>{legend}</legend>
      {hint && <p className="field__hint">{hint}</p>}
      {options.map((option) => (
        <div key={option.id} className="choices__option">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={chosen.includes(option.id)}
              aria-describedby={option.note ? `choice-note-${option.id}` : undefined}
              onChange={(event) => onChange(options.map((item) => item.id).filter((id) => (id === option.id ? event.target.checked : chosen.includes(id))))}
            />
            {option.label}
          </label>
          {option.note && (
            <p id={`choice-note-${option.id}`} className="field__hint choices__note">
              <StatusBadge tone={option.note.tone} label={option.note.label} />
              {option.note.text && <span> {option.note.text}</span>}
            </p>
          )}
        </div>
      ))}
      {error && <p className="field__error">{error}</p>}
    </fieldset>
  )
}

function ShippingForm({ saved }) {
  const { can } = useAdminAuth()
  // Phase 10 §4: the weight of products without one (only when the API has the setting).
  const hasWeight = saved.defaultWeightGrams !== undefined
  const [values, setValues] = useState(() => ({
    ...Object.fromEntries(MONEY_FIELDS.map((key) => [key, toText(saved[key])])),
    enabledMethods: saved.enabledMethods ?? [],
    defaultWeightGrams: toText(saved.defaultWeightGrams ?? 500),
  }))
  const [errors, setErrors] = useState({})
  const set = (key) => (event) => setValues({ ...values, [key]: event.target.value })
  function toValues() {
    const found = {}
    for (const key of MONEY_FIELDS) if (!isMoneyText(values[key])) found[key] = ['Enter an amount of 0 or more, with at most 2 decimals.']
    if (values.enabledMethods.length === 0) found.enabledMethods = ['Keep at least one shipping method.']
    const weight = Number(values.defaultWeightGrams)
    if (hasWeight && (values.defaultWeightGrams.trim() === '' || !Number.isInteger(weight) || weight < 0 || weight > 100_000)) found.defaultWeightGrams = ['Enter a whole number of grams from 0 to 100,000.']
    if (Object.keys(found).length > 0) return { errors: found }
    return {
      values: {
        ...Object.fromEntries(MONEY_FIELDS.map((key) => [key, Number(values[key])])),
        enabledMethods: values.enabledMethods,
        ...(hasWeight && { defaultWeightGrams: weight }),
      },
    }
  }
  const money = (key, label, hint) => (
    <Field label={label} error={err(errors, key)} hint={hint}>
      {(a11y) => <input {...a11y} type="number" inputMode="decimal" min="0" step="0.01" value={values[key]} onChange={set(key)} />}
    </Field>
  )
  return (
    <SettingsGroup group="shipping" title="Shipping" description={`Prices in ${storeCode()}.`} toValues={toValues} errors={errors} setErrors={setErrors}>
      <div className="form__grid">
        {money('standardPrice', 'Standard shipping price')}
        {money('freeShippingThreshold', 'Free standard shipping from', 'Order value after discounts.')}
        {money('expressPrice', 'Express price')}
        {money('nextDayPrice', 'Next-day price')}
      </div>
      <Choices legend="Shipping methods offered" options={SHIPPING_METHODS} chosen={values.enabledMethods} onChange={(enabledMethods) => setValues({ ...values, enabledMethods })} error={err(errors, 'enabledMethods')} />
      {hasWeight && (
        <div className="form__grid">
          <Field label="Weight of products without one (grams)" error={err(errors, 'defaultWeightGrams')} hint="Used by the table rates to weigh a cart.">
            {(a11y) => <input {...a11y} type="number" inputMode="numeric" min="0" step="1" value={values.defaultWeightGrams} onChange={set('defaultWeightGrams')} />}
          </Field>
        </div>
      )}
      {/* Phase 10 §4: prices by country, weight, and order value. */}
      {can('settings.edit') && (
        <p className="field__hint">
          A method with table rates takes its price from them instead of the price above.{' '}
          <Link to="/settings/shipping-rates">
            <LuTable2 aria-hidden="true" /> Table rates
          </Link>
          {/* Phase 14 §3: Bangladesh delivery zones (rates per zone). */}
          {' · '}
          <Link to="/settings/delivery-zones">
            <LuMapPinned aria-hidden="true" /> Delivery zones
          </Link>
          {/* Phase 18: Steadfast and Pathao. */}
          {' · '}
          <Link to="/settings/couriers">
            <LuTruck aria-hidden="true" /> Couriers
          </Link>
          {/* Phase 20: order texts to customers. */}
          {' · '}
          <Link to="/settings/sms">
            <LuSmartphone aria-hidden="true" /> SMS notifications
          </Link>
        </p>
      )}
    </SettingsGroup>
  )
}

let rowKey = 0
const withRowKey = (rate) => ({ ...rate, key: `rate-${rowKey++}` })

function TaxForm({ saved }) {
  const [enabled, setEnabled] = useState(saved.taxEnabled === true)
  const [includes, setIncludes] = useState(saved.pricesIncludeTax === true)
  const [rates, setRates] = useState(() => (saved.taxRates ?? []).map((rate) => withRowKey({ country: rate.country, rate: toText(rate.rate) })))
  const [errors, setErrors] = useState({})
  const [announcement, setAnnouncement] = useState('')

  function addRate() {
    const row = withRowKey({ country: '', rate: '' })
    setRates([...rates, row])
    setAnnouncement('Tax rate row added.')
    requestAnimationFrame(() => document.getElementById(`${row.key}-country`)?.focus())
  }
  function removeRate(index) {
    setAnnouncement(`Tax rate for ${rates[index].country || 'the empty row'} removed.`)
    setRates(rates.filter((_, position) => position !== index))
  }
  const setRate = (index, change) => setRates(rates.map((rate, position) => (position === index ? { ...rate, ...change } : rate)))

  function toValues() {
    const found = {}
    const countries = new Set()
    rates.forEach((rate, index) => {
      const value = Number(rate.rate)
      if (!rate.country.trim()) found[`taxRates.${index}.country`] = ['Enter a country.']
      else if (countries.has(rate.country.trim())) found[`taxRates.${index}.country`] = ['This country already has a rate.']
      countries.add(rate.country.trim())
      if (rate.rate.trim() === '' || !Number.isFinite(value) || value < 0 || value > 100 || !hasCents(value)) found[`taxRates.${index}.rate`] = ['Enter a percentage from 0 to 100 (2 decimals).']
    })
    if (Object.keys(found).length > 0) return { errors: found }
    return { values: { taxEnabled: enabled, pricesIncludeTax: includes, taxRates: rates.map((rate) => ({ country: rate.country.trim(), rate: Number(rate.rate) })) } }
  }

  return (
    <SettingsGroup
      group="tax"
      title="Tax"
      description="When on, tax = the shipping country's rate × (items after discount + shipping), to the cent. Countries without a rate pay no tax."
      toValues={toValues}
      errors={errors}
      setErrors={setErrors}
    >
      <label className="checkbox">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        Charge tax
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={includes} onChange={(event) => setIncludes(event.target.checked)} />
        Product prices already include tax
      </label>
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
      <table className="table tax-table">
        <caption>Tax rates by country</caption>
        <thead>
          <tr>
            <th scope="col">Country</th>
            <th scope="col">Rate (%)</th>
            <th scope="col">
              <span className="visually-hidden">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rates.length === 0 && (
            <tr>
              <td colSpan={3} className="muted">
                No rates: no tax is charged anywhere.
              </td>
            </tr>
          )}
          {rates.map((rate, index) => {
            const countryError = err(errors, `taxRates.${index}.country`)
            const rateError = err(errors, `taxRates.${index}.rate`)
            return (
              <tr key={rate.key}>
                <td>
                  <label htmlFor={`${rate.key}-country`} className="visually-hidden">
                    Country, row {index + 1}
                  </label>
                  <input
                    id={`${rate.key}-country`}
                    value={rate.country}
                    maxLength={60}
                    list="known-countries"
                    aria-invalid={countryError ? true : undefined}
                    aria-describedby={countryError ? `${rate.key}-country-error` : undefined}
                    onChange={(event) => setRate(index, { country: event.target.value })}
                  />
                  {countryError && (
                    <span id={`${rate.key}-country-error`} className="field__error">
                      {countryError}
                    </span>
                  )}
                </td>
                <td>
                  <label htmlFor={`${rate.key}-rate`} className="visually-hidden">
                    Rate in percent for {rate.country || `row ${index + 1}`}
                  </label>
                  <input
                    id={`${rate.key}-rate`}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    max="100"
                    step="0.01"
                    value={rate.rate}
                    aria-invalid={rateError ? true : undefined}
                    aria-describedby={rateError ? `${rate.key}-rate-error` : undefined}
                    onChange={(event) => setRate(index, { rate: event.target.value })}
                  />
                  {rateError && (
                    <span id={`${rate.key}-rate-error`} className="field__error">
                      {rateError}
                    </span>
                  )}
                </td>
                <td className="table__actions">
                  <button type="button" className="icon-button icon-button--danger" aria-label={`Remove the rate for ${rate.country || `row ${index + 1}`}`} onClick={() => removeRate(index)}>
                    <LuTrash2 aria-hidden="true" />
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {err(errors, 'taxRates') && <p className="field__error">{err(errors, 'taxRates')}</p>}
      <datalist id="known-countries">
        {KNOWN_COUNTRIES.map((country) => (
          <option key={country} value={country} />
        ))}
      </datalist>
      <button type="button" className="btn btn--outline btn--sm" onClick={addRate}>
        <LuPlus aria-hidden="true" /> Add a rate
      </button>
    </SettingsGroup>
  )
}

function CheckoutForm({ saved, providers }) {
  const [countries, setCountries] = useState(saved.allowedCountries ?? [])
  const [options, setOptions] = useState(() => [...new Set([...KNOWN_COUNTRIES, ...(saved.allowedCountries ?? [])])])
  const [newCountry, setNewCountry] = useState('')
  const [guest, setGuest] = useState(saved.guestCheckout !== false)
  const [payments, setPayments] = useState(saved.enabledPaymentMethods ?? [])
  // Phase 14 §2: the country new addresses start with ('' = none; only when the API has the setting).
  const hasDefaultCountry = saved.defaultCountry !== undefined
  const [defaultCountry, setDefaultCountry] = useState(saved.defaultCountry ?? '')
  const [errors, setErrors] = useState({})

  function addCountry() {
    const name = newCountry.trim()
    if (!name) return
    if (!options.includes(name)) setOptions([...options, name])
    if (!countries.includes(name)) setCountries([...countries, name])
    setNewCountry('')
  }
  function toValues() {
    const found = {}
    if (countries.length === 0) found.allowedCountries = ['Keep at least one country.']
    if (payments.length === 0) found.enabledPaymentMethods = ['Keep at least one payment method.']
    if (hasDefaultCountry && defaultCountry && !countries.includes(defaultCountry)) found.defaultCountry = ['Choose one of the countries the store ships to.']
    if (Object.keys(found).length > 0) return { errors: found }
    return { values: { allowedCountries: countries, guestCheckout: guest, enabledPaymentMethods: payments, ...(hasDefaultCountry && { defaultCountry: defaultCountry || null }) } }
  }
  return (
    <SettingsGroup group="checkout" title="Checkout" toValues={toValues} errors={errors} setErrors={setErrors}>
      <Choices
        legend="Countries the store ships to"
        options={options.map((name) => ({ id: name, label: name }))}
        chosen={countries}
        onChange={setCountries}
        error={err(errors, 'allowedCountries')}
      />
      <div className="toolbar">
        <label className="toolbar__select">
          <span>Add a country</span>
          <input
            value={newCountry}
            maxLength={60}
            onChange={(event) => setNewCountry(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault() // add, don't save the form
              addCountry()
            }}
          />
        </label>
        <button type="button" className="btn btn--outline btn--sm" onClick={addCountry}>
          <LuPlus aria-hidden="true" /> Add
        </button>
      </div>
      {hasDefaultCountry && (
        <div className="form__grid">
          <Field
            label="Default country"
            error={err(errors, 'defaultCountry')}
            hint="New addresses start with it, at checkout and in the admin. A Bangladeshi store chooses Bangladesh: the address form then asks for the division, district, and area."
          >
            {(a11y) => (
              <select {...a11y} value={defaultCountry} onChange={(event) => setDefaultCountry(event.target.value)}>
                <option value="">None (the shopper chooses)</option>
                {[...new Set([...countries, ...(defaultCountry ? [defaultCountry] : [])])].map((country) => (
                  <option key={country} value={country}>
                    {country}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
      )}
      <label className="checkbox">
        <input type="checkbox" checked={guest} onChange={(event) => setGuest(event.target.checked)} />
        Guests can check out without an account
      </label>
      {/* Phase 12 §5: each online method with its provider's status (live, sandbox, not configured, not available in the store currency). */}
      <Choices
        legend="Payment methods offered"
        hint="Online payments need their keys on the server; without them, staff invoice those orders by hand once the money arrives."
        options={PAYMENT_METHODS.map((method) => ({ ...method, note: paymentProviderNote(method.id, providers) }))}
        chosen={payments}
        onChange={setPayments}
        error={err(errors, 'enabledPaymentMethods')}
      />
    </SettingsGroup>
  )
}

/**
 * Phase 12 §1 and §5: the store currency, read-only. It is a deployment
 * setting (BUYNEST_CURRENCY on the server): changing it changes what every
 * stored price means, so prices are converted with a command, step by step
 * in docs/CURRENCY.md.
 */
function StoreCurrencyPanel({ store }) {
  const currency = store?.currency ?? getStoreCurrency()
  const docs = store?.currencyDocs ?? 'docs/CURRENCY.md'
  return (
    <section className="panel settings__group" aria-labelledby="settings-store-currency">
      <h2 id="settings-store-currency" className="panel__title">
        Store currency
      </h2>
      <dl className="details store-currency">
        <dt>Currency</dt>
        <dd>
          <strong>
            {currency.code} <span aria-hidden="true">({currency.symbol})</span>
          </strong>{' '}
          <span className="muted">· for example {formatMoney(1250, currency.code)}</span>
        </dd>
      </dl>
      <p className="field__hint">
        Prices, carts, orders, and payments are in this currency. Orders keep the currency they were placed in. It is set on the server (<code>BUYNEST_CURRENCY</code>), not
        here, because changing it changes what every saved price means. To switch, follow{' '}
        {docs.startsWith('https://') ? (
          <a href={docs} target="_blank" rel="noopener noreferrer">
            the currency guide<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
        ) : (
          <code>{docs}</code>
        )}{' '}
        in the project: back up, set the new currency, then convert the prices with <code>buynest:currency:convert</code>.
      </p>
    </section>
  )
}

function InventoryForm({ saved }) {
  const [threshold, setThreshold] = useState(toText(saved.lowStockThreshold))
  const [errors, setErrors] = useState({})
  function toValues() {
    const value = Number(threshold)
    if (threshold.trim() === '' || !Number.isInteger(value) || value < 0 || value > 100_000) return { errors: { lowStockThreshold: ['Enter a whole number from 0 to 100,000.'] } }
    return { values: { lowStockThreshold: value } }
  }
  return (
    <SettingsGroup group="inventory" title="Inventory" toValues={toValues} errors={errors} setErrors={setErrors}>
      <Field label="Low-stock threshold" error={err(errors, 'lowStockThreshold')} hint="Products with fewer units than this show as low stock in the dashboard and reports.">
        {(a11y) => <input {...a11y} type="number" inputMode="numeric" min="0" step="1" value={threshold} onChange={(event) => setThreshold(event.target.value)} />}
      </Field>
    </SettingsGroup>
  )
}

function CatalogForm({ saved }) {
  // Default on (docs/backend/PHASE5_CONTRACT.md §6): reviews wait for an admin.
  const [requireApproval, setRequireApproval] = useState(saved.reviewsRequireApproval !== false)
  // Phase 22 (off by default): shown only when the API has the setting, so an older backend never gets a key it doesn't know.
  const photosKnown = typeof saved.reviewPhotosEnabled === 'boolean'
  const [photos, setPhotos] = useState(saved.reviewPhotosEnabled === true)
  const toValues = () => ({ values: { reviewsRequireApproval: requireApproval, ...(photosKnown && { reviewPhotosEnabled: photos }) } })
  return (
    <SettingsGroup group="catalog" title="Catalog" toValues={toValues} setErrors={() => {}}>
      <label className="checkbox">
        <input type="checkbox" checked={requireApproval} aria-describedby="catalog-approval-hint" onChange={(event) => setRequireApproval(event.target.checked)} />
        New reviews wait for approval
      </label>
      <p id="catalog-approval-hint" className="field__hint">
        When on, a shopper's review appears in the store only after someone approves it under Catalog → Reviews. When off, new reviews are shown right away.
      </p>
      {photosKnown && (
        <>
          <label className="checkbox">
            <input type="checkbox" checked={photos} aria-describedby="catalog-photos-hint" onChange={(event) => setPhotos(event.target.checked)} />
            Customers can add photos to reviews
          </label>
          <p id="catalog-photos-hint" className="field__hint">
            Reviews with photos always wait for approval. Photos are shrunk and their location data is removed.
          </p>
        </>
      )}
    </SettingsGroup>
  )
}

/**
 * Security (phase 9 §1, Owner only): require two-step sign-in for every
 * admin. Admins without it then see only the setup screen until it's on. The
 * Owner's own account needs it first (the server says so otherwise).
 */
function SecurityForm({ saved }) {
  const { user } = useAdminAuth()
  const [required, setRequired] = useState(saved.requireAdminTwoFactor === true)
  const [errors, setErrors] = useState({})
  const ownOff = user?.twoFactorEnabled === false
  return (
    <SettingsGroup group="security" title="Security" toValues={() => ({ values: { requireAdminTwoFactor: required } })} setErrors={setErrors}>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={required}
          aria-describedby="security-two-step-hint"
          aria-invalid={errors.requireAdminTwoFactor ? true : undefined}
          onChange={(event) => setRequired(event.target.checked)}
        />
        Require two-step sign-in for every admin
      </label>
      <p id="security-two-step-hint" className="field__hint">
        When on, admins who haven't set up two-step sign-in must do it right after their password, before they can use anything else.
        {ownOff && ' Turn it on for your own account first, under Two-step sign-in.'}
      </p>
      {err(errors, 'requireAdminTwoFactor') && <span className="field__error">{err(errors, 'requireAdminTwoFactor')}</span>}
    </SettingsGroup>
  )
}

/** Phase 10 §2: invoice and credit memo PDFs. */
function DocumentsForm({ saved }) {
  const [paperSize, setPaperSize] = useState(saved.paperSize === 'letter' ? 'letter' : 'a4')
  const [attach, setAttach] = useState(saved.attachPdfToEmails !== false)
  return (
    <SettingsGroup group="documents" title="Documents" description="Invoice and credit memo PDFs." toValues={() => ({ values: { paperSize, attachPdfToEmails: attach } })} setErrors={() => {}}>
      <fieldset className="form__fieldset choices">
        <legend>Paper size</legend>
        <label className="checkbox">
          <input type="radio" name="documents-paper-size" value="a4" checked={paperSize === 'a4'} onChange={() => setPaperSize('a4')} />
          A4 (210 × 297 mm)
        </label>
        <label className="checkbox">
          <input type="radio" name="documents-paper-size" value="letter" checked={paperSize === 'letter'} onChange={() => setPaperSize('letter')} />
          US Letter (8.5 × 11 in)
        </label>
      </fieldset>
      <label className="checkbox">
        <input type="checkbox" checked={attach} aria-describedby="documents-attach-hint" onChange={(event) => setAttach(event.target.checked)} />
        Attach the PDF to invoice emails
      </label>
      <p id="documents-attach-hint" className="field__hint">
        The customer can also download it from their order in the store.
      </p>
    </SettingsGroup>
  )
}

// Google Analytics 4 measurement ids look like G-XXXXXXXXXX.
const GA4_ID = /^G-[A-Z0-9]{4,12}$/

/** Phase 10 §6: visitor statistics (Google Analytics 4), loaded only after the shopper accepts cookies. */
function AnalyticsForm({ saved }) {
  const [id, setId] = useState(toText(saved.ga4MeasurementId))
  const [errors, setErrors] = useState({})
  function toValues() {
    const value = id.trim().toUpperCase()
    if (value && !GA4_ID.test(value)) return { errors: { ga4MeasurementId: ['Enter a GA4 measurement ID like G-ABC123XYZ, or leave it empty to turn statistics off.'] } }
    return { values: { ga4MeasurementId: value } }
  }
  return (
    <SettingsGroup
      group="analytics"
      title="Analytics"
      description="Visitor statistics with Google Analytics 4. Shoppers see a cookie banner and nothing is loaded until they accept statistics. The admin is never tracked."
      toValues={toValues}
      setErrors={setErrors}
    >
      <Field
        label="GA4 measurement ID"
        error={err(errors, 'ga4MeasurementId')}
        hint="From Google Analytics: Admin → Data streams → your web stream. Empty = off. The store's build must also allow Google's addresses (VITE_ANALYTICS=ga4)."
      >
        {(a11y) => <input {...a11y} value={id} maxLength={30} placeholder="G-XXXXXXXXXX" autoComplete="off" spellCheck={false} onChange={(event) => setId(event.target.value)} />}
      </Field>
    </SettingsGroup>
  )
}

/** Phase 11 §4: reward points (loyalty). Nothing is earned or spent while it's off. */
function RewardsForm({ saved }) {
  const [values, setValues] = useState(() => ({
    enabled: saved.enabled === true,
    earnRate: toText(saved.earnRate ?? 1),
    pointValue: toText(saved.pointValue ?? 0.01),
    minRedeem: toText(saved.minRedeem ?? 100),
    maxPercent: toText(saved.maxPercent ?? 50),
    signupBonus: toText(saved.signupBonus ?? 0),
    reviewBonus: toText(saved.reviewBonus ?? 0),
  }))
  const [errors, setErrors] = useState({})
  const set = (key) => (event) => setValues({ ...values, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value })
  const rate = Number(values.earnRate)
  const worth = Number(values.pointValue)
  // "Spend $100 → 100 points, worth $1.00" (phase 12: in the store currency): the two rates together, in words.
  // Phase 27 (R3): a bigger spend when a point needs more than 1.00 (৳11,000 → 100 points), and the share given back.
  const sample = rewardsExample(rate, worth)
  const example = sample
    ? `Example: ${formatMoney(sample.spend)} of eligible spend earns ${sample.points.toLocaleString('en-US')} points, worth ${formatMoney(sample.value)} on a later order (${sample.percent}% back).`
    : ''
  return (
    <SettingsGroup
      group="rewards"
      title="Reward points"
      description="Signed-in customers earn points when an order is invoiced (item subtotal after discounts; not shipping, tax, gift cards, or what points paid) and spend them at checkout, after tax and before a gift card."
      toValues={() => rewardSettingsValues(values)}
      setErrors={setErrors}
    >
      <label className="checkbox">
        <input type="checkbox" checked={values.enabled} aria-describedby="rewards-enabled-hint" onChange={set('enabled')} />
        Reward points are on
      </label>
      <p id="rewards-enabled-hint" className="field__hint">
        When off, nothing is earned or spent and shoppers don't see points. Balances are kept.
      </p>
      <div className="form__grid">
        <Field label={`Points per ${formatMoney(1)} spent`} error={err(errors, 'earnRate')} hint="Rounded down per order; up to 6 decimals (0.01 = 1 point per 100). 0 = no points for orders.">
          {(a11y) => <input {...a11y} type="number" inputMode="decimal" min="0" step="any" value={values.earnRate} onChange={set('earnRate')} />}
        </Field>
        <Field label={`Value of 1 point (${storeCode()})`} error={err(errors, 'pointValue')} hint="What a point takes off at checkout, like 0.01.">
          {(a11y) => <input {...a11y} type="number" inputMode="decimal" min="0" step="0.0001" value={values.pointValue} onChange={set('pointValue')} />}
        </Field>
        <Field label="Fewest points to use at once" error={err(errors, 'minRedeem')} hint="0 = any amount.">
          {(a11y) => <input {...a11y} type="number" inputMode="numeric" min="0" step="1" value={values.minRedeem} onChange={set('minRedeem')} />}
        </Field>
        <Field label="Most of an order points may pay (%)" error={err(errors, 'maxPercent')} hint="Of the total after discounts, shipping, and tax. 1 to 100.">
          {(a11y) => <input {...a11y} type="number" inputMode="numeric" min="1" max="100" step="1" value={values.maxPercent} onChange={set('maxPercent')} />}
        </Field>
        <Field label="Sign-up bonus (points)" error={err(errors, 'signupBonus')} hint="Once, when the account is confirmed.">
          {(a11y) => <input {...a11y} type="number" inputMode="numeric" min="0" step="1" value={values.signupBonus} onChange={set('signupBonus')} />}
        </Field>
        <Field label="Review bonus (points)" error={err(errors, 'reviewBonus')} hint="When a review is approved; once per product.">
          {(a11y) => <input {...a11y} type="number" inputMode="numeric" min="0" step="1" value={values.reviewBonus} onChange={set('reviewBonus')} />}
        </Field>
      </div>
      <p className="field__hint" aria-live="polite">
        {example}
      </p>
    </SettingsGroup>
  )
}

const DEFAULT_REASONS = ['Damaged', 'Wrong item', 'Not as described', 'No longer needed', 'Other']

/** Returns (phase 6): whether customers can ask for one, for how long after delivery, and the reasons they choose from. */
function ReturnsForm({ saved }) {
  const [enabled, setEnabled] = useState(saved.returnsEnabled !== false)
  const [days, setDays] = useState(toText(saved.returnWindowDays ?? 30))
  const [reasons, setReasons] = useState(() => (saved.returnReasons?.length ? saved.returnReasons : DEFAULT_REASONS))
  const [newReason, setNewReason] = useState('')
  const [errors, setErrors] = useState({})

  function addReason() {
    const reason = newReason.trim()
    if (!reason) return
    if (!reasons.some((item) => item.toLowerCase() === reason.toLowerCase())) setReasons([...reasons, reason])
    setNewReason('')
  }
  function toValues() {
    const found = {}
    const value = Number(days)
    if (days.trim() === '' || !Number.isInteger(value) || value < 1 || value > 365) found.returnWindowDays = ['Enter a whole number of days from 1 to 365.']
    if (reasons.length === 0) found.returnReasons = ['Keep at least one reason.']
    else if (reasons.length > 20) found.returnReasons = ['Keep up to 20 reasons.']
    return Object.keys(found).length > 0 ? { errors: found } : { values: { returnsEnabled: enabled, returnWindowDays: value, returnReasons: reasons } }
  }
  return (
    <SettingsGroup group="returns" title="Returns" toValues={toValues} errors={errors} setErrors={setErrors}>
      <label className="checkbox">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        Customers can request returns from their orders
      </label>
      <Field label="Return window (days)" error={err(errors, 'returnWindowDays')} hint="Counted from delivery, or from the last shipment when there's no delivery date. Staff can create returns after it.">
        {(a11y) => <input {...a11y} type="number" inputMode="numeric" min="1" max="365" step="1" value={days} onChange={(event) => setDays(event.target.value)} />}
      </Field>
      <fieldset className="form__fieldset">
        <legend>Reasons customers choose from</legend>
        <ul className="picker-list">
          {reasons.map((reason, index) => (
            <li key={reason}>
              <span>{reason}</span>
              <button type="button" className="icon-button icon-button--danger" aria-label={`Remove the reason ${reason}`} onClick={() => setReasons(reasons.filter((_, at) => at !== index))}>
                <LuTrash2 aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        {err(errors, 'returnReasons') && <span className="field__error">{err(errors, 'returnReasons')}</span>}
      </fieldset>
      <div className="toolbar">
        <label className="toolbar__select">
          <span>Add a reason</span>
          <input
            value={newReason}
            maxLength={60}
            onChange={(event) => setNewReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault() // add, don't save the form
              addReason()
            }}
          />
        </label>
        <button type="button" className="btn btn--outline btn--sm" onClick={addReason}>
          <LuPlus aria-hidden="true" /> Add
        </button>
      </div>
    </SettingsGroup>
  )
}

export default SettingsPage

/**
 * Phase 14 §4: Payment methods → Cash on delivery, the Bangladeshi way: an
 * order limit, a COD fee, the delivery charge paid online first (needs
 * SSLCommerz), the zones where it is offered, and a phone call to confirm
 * each order before it ships (Sales → To confirm).
 */
function CodForm({ saved, settings }) {
  const zones = useQuery({ queryKey: phase14Keys.zones, queryFn: ({ signal }) => getDeliveryZones({ signal }), retry: false, staleTime: 60_000 })
  const [values, setValues] = useState(() => ({
    maxOrderTotal: toText(saved.maxOrderTotal),
    fee: toText(saved.fee ?? 0),
    advance: saved.advance === 'delivery_charge' ? 'delivery_charge' : 'none',
    zones: saved.zones ?? [],
    requireConfirmation: saved.requireConfirmation === true,
  }))
  const [errors, setErrors] = useState({})
  const set = (key) => (event) => setValues({ ...values, [key]: event.target.value })
  const advance = advanceAvailability(settings)
  const codOffered = (settings.checkout?.enabledPaymentMethods ?? []).includes('cod')
  const zoneOptions = [
    ...(zones.data?.zones ?? []).map((zone) => ({ id: zone.code, label: `${zone.name}${zone.isActive === false ? ' (off)' : ''}` })),
    ...values.zones.filter((code) => !(zones.data?.zones ?? []).some((zone) => zone.code === code)).map((code) => ({ id: code, label: code })),
  ]

  function toValues() {
    const found = {}
    if (values.maxOrderTotal.trim() !== '' && !isMoneyText(values.maxOrderTotal)) found.maxOrderTotal = ['Enter an amount of 0 or more with at most 2 decimals, or leave it empty for no limit.']
    if (!isMoneyText(values.fee)) found.fee = ['Enter a fee of 0 or more, with at most 2 decimals.']
    if (values.advance === 'delivery_charge' && !advance.ok && saved.advance !== 'delivery_charge') found.advance = [advance.reason]
    if (Object.keys(found).length > 0) return { errors: found }
    return {
      values: {
        maxOrderTotal: values.maxOrderTotal.trim() === '' ? null : Number(values.maxOrderTotal),
        fee: Number(values.fee),
        advance: values.advance,
        zones: values.zones,
        requireConfirmation: values.requireConfirmation,
      },
    }
  }

  return (
    <SettingsGroup
      group="cod"
      title="Cash on delivery"
      description={`How cash on delivery works when it is offered (Checkout → Payment methods). Amounts in ${storeCode()}.`}
      toValues={toValues}
      errors={errors}
      setErrors={setErrors}
    >
      {!codOffered && <p className="notice">Cash on delivery isn't ticked under Checkout → Payment methods, so shoppers don't see it now.</p>}
      <div className="form__grid">
        <Field label="Largest order total for cash on delivery" error={err(errors, 'maxOrderTotal')} hint="Empty: no limit. Bigger orders must pay online; the checkout explains why.">
          {(a11y) => <input {...a11y} type="number" inputMode="decimal" min="0" step="0.01" value={values.maxOrderTotal} onChange={set('maxOrderTotal')} />}
        </Field>
        <Field label="Cash on delivery fee" error={err(errors, 'fee')} hint={`Added to every cash on delivery order. 0: no fee.${Number(values.fee) > 0 ? ` Shoppers see “Cash on delivery fee ${formatMoney(Number(values.fee))}”.` : ''}`}>
          {(a11y) => <input {...a11y} type="number" inputMode="decimal" min="0" step="0.01" value={values.fee} onChange={set('fee')} />}
        </Field>
      </div>
      <fieldset className="form__fieldset choices" aria-describedby={!advance.ok ? 'cod-advance-why' : undefined}>
        <legend>Paid in advance</legend>
        {Object.entries(COD_ADVANCE).map(([id, label]) => {
          const blocked = id === 'delivery_charge' && !advance.ok && values.advance !== 'delivery_charge'
          return (
            <label key={id} className="checkbox">
              <input type="radio" name="cod-advance" value={id} checked={values.advance === id} disabled={blocked} onChange={() => setValues({ ...values, advance: id })} />
              {label}
            </label>
          )
        })}
        {advance.ok ? (
          <p className="field__hint">
            With the advance, the shopper pays the delivery charge (and the fee) through SSLCommerz when placing the order; the order waits until it is paid, and unpaid ones
            are cancelled like other SSLCommerz payments. The rest is collected on delivery.
          </p>
        ) : (
          <p id="cod-advance-why" className="field__hint">
            {advance.reason}
          </p>
        )}
        {err(errors, 'advance') && <p className="field__error">{err(errors, 'advance')}</p>}
      </fieldset>
      <Choices
        legend="Delivery zones where it is offered"
        hint={zoneOptions.length === 0 ? 'No delivery zones yet: cash on delivery is offered everywhere.' : 'None ticked: everywhere. Zones are for Bangladesh addresses; other countries follow the payment methods above.'}
        options={zoneOptions}
        chosen={values.zones}
        onChange={(chosen) => setValues({ ...values, zones: chosen })}
        error={err(errors, 'zones')}
      />
      <label className="checkbox">
        <input
          type="checkbox"
          checked={values.requireConfirmation}
          aria-describedby="cod-confirm-hint"
          onChange={(event) => setValues({ ...values, requireConfirmation: event.target.checked })}
        />
        Confirm each order by phone before shipping
      </label>
      <p id="cod-confirm-hint" className="field__hint">
        New cash on delivery orders wait in <Link to="/to-confirm">Sales → To confirm</Link> until staff call the customer. Unconfirmed orders can't be shipped unless staff give a
        reason.
        {/* Phase 20: the customer can confirm from a one-tap SMS link instead. */} Customers can also confirm from a text: <Link to="/settings/sms">Settings → SMS</Link>.
      </p>
      {err(errors, 'requireConfirmation') && <p className="field__error">{err(errors, 'requireConfirmation')}</p>}
    </SettingsGroup>
  )
}
