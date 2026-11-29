import { laravel } from '../http.js'
import { failed, isTimezoneName } from './adminSystem.js'
import { camelPath } from './laravel.js'

/*
 * Phase 25 admin data from BuyNest's Laravel API (docs/backend/PHASE25_CONTRACT.md
 * §1 "Admin API"): the daily sales email. Its settings (on/off, the time of
 * day in the store time zone, who gets it), the staff who can be chosen, the
 * last 14 scheduled sends, when the next one goes out, a preview of the email
 * for a day, and a test send to the signed-in admin. Only listed fields go
 * either way; snake_case becomes camelCase. The preview's `summary` (the raw
 * figures) stays on the server: the admin shows the rendered email.
 * Every call resolves to { ok: true, status, data } or { ok: false, status, body }.
 */

export const RUN_STATUSES = ['sending', 'sent', 'failed']
export const RUN_TRIGGERS = ['schedule', 'manual']
export const MAX_RECIPIENTS = 20
// The email's HTML (one page of tables): far below this; anything larger is not passed on.
const MAX_HTML = 1_000_000

const str = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const short = (value, max) => str(value)?.slice(0, max) ?? null
const int = (value) => (Number.isInteger(value) ? value : typeof value === 'string' && /^\d{1,12}$/.test(value) ? Number(value) : null)
const count = (value) => int(value) ?? 0
const objectOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)
const arrayOf = (value) => (Array.isArray(value) ? value : [])
const dataOf = (data) => objectOf(data?.data) ?? objectOf(data) ?? {}
const dayText = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null)
/** "08:00" (or "08:00:00" from a time column) → "08:00"; anything else → null. */
export const timeText = (value) => (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value) ? value.slice(0, 5) : null)

// ---- 422 field names: the API's → the admin's ----

/** recipient_ids and recipient_ids.3 (one id of the list) → recipientIds; the rest camelCase. */
export const fieldName = (field) => (/^recipient_ids(\.\d+)?$/.test(field) ? 'recipientIds' : camelPath(field))

// ---- API → admin ----

/** One scheduled send (a daily_summary_runs row). */
export function summaryRun(raw = {}) {
  return {
    reportDate: dayText(raw.report_date),
    status: RUN_STATUSES.includes(raw.status) ? raw.status : null,
    recipients: count(raw.recipients),
    trigger: RUN_TRIGGERS.includes(raw.trigger) ? raw.trigger : null,
    // Only failed sends have one: the message, never a stack trace (the API's rule).
    error: short(raw.error, 500),
    sentAt: str(raw.sent_at),
  }
}

/** GET / PUT daily-summary: the settings, who can be chosen, the recent sends, the next one (null while off). */
export function dailySummary(raw) {
  const data = objectOf(raw) ?? {}
  const next = objectOf(data.next_send)
  return {
    enabled: data.enabled === true,
    time: timeText(data.time) ?? '08:00',
    timezone: isTimezoneName(data.timezone) ? data.timezone : 'UTC',
    recipientIds: [...new Set(arrayOf(data.recipient_ids).map(int).filter((id) => id !== null && id > 0))],
    eligible: arrayOf(data.eligible)
      .map((person) => ({ id: int(person?.id), name: short(person?.name, 120) ?? '', email: short(person?.email, 254) ?? '' }))
      .filter((person) => person.id !== null && person.id > 0),
    recentRuns: arrayOf(data.recent_runs)
      .map((run) => summaryRun(objectOf(run) ?? {}))
      .filter((run) => run.reportDate),
    nextSend: next && dayText(next.report_date) ? { reportDate: dayText(next.report_date), at: str(next.at) } : null,
  }
}

/** The admin's checked values → the API's body. */
export const toSummaryBody = ({ enabled, time, recipientIds }) => ({ enabled, time, recipient_ids: recipientIds })

// ---- the calls ----

/** failed(), with the messages of every field that maps to one admin name kept together (recipient_ids and recipient_ids.1). */
function fail(result) {
  const answer = failed(result, fieldName)
  const errors = objectOf(result.data?.errors)
  if (answer.body.errors && errors) {
    const merged = {}
    for (const [field, messages] of Object.entries(errors)) {
      const name = fieldName(field)
      merged[name] = [...new Set([...(merged[name] ?? []), ...arrayOf(messages)])]
    }
    answer.body.errors = merged
  }
  return answer
}
const answer = (result, okStatuses, map) => (okStatuses.includes(result.status) ? { ok: true, status: result.status, data: map(result.data) } : fail(result))
const call = (path, token, request, options = {}) => laravel(`/api/admin/v1${path}`, { token, request, ...options })
const dateQuery = (date) => (date ? `?${new URLSearchParams({ date })}` : '')

export const laravelPhase25Data = {
  async summary(token, request) {
    return answer(await call('/daily-summary', token, request), [200], (data) => ({ ...dailySummary(dataOf(data)), live: true }))
  },
  /** values: { enabled, time, recipientIds } (checked) → the same answer as summary(). */
  async update(token, values, request) {
    const result = await call('/daily-summary', token, request, { method: 'PUT', body: toSummaryBody(values) })
    return answer(result, [200], (data) => ({ ...dailySummary(dataOf(data)), live: true }))
  },
  /** date: YYYY-MM-DD or undefined (the API's default: yesterday in the store time zone) → { subject, html }. */
  async preview(token, date, request) {
    return answer(await call(`/daily-summary/preview${dateQuery(date)}`, token, request), [200], (data) => {
      const preview = dataOf(data)
      return { subject: short(preview.subject, 300) ?? '', html: typeof preview.html === 'string' && preview.html.length <= MAX_HTML ? preview.html : '', live: true }
    })
  },
  /** Sends the preview for `date` to the signed-in admin's own email → { sentTo }. 429 after 5 an hour (its message passed on). */
  async test(token, date, request) {
    const result = await call('/daily-summary/test', token, request, { method: 'POST', body: date ? { date } : {} })
    return answer(result, [200, 201, 202], (data) => ({ sentTo: short(dataOf(data).sent_to, 254), live: true }))
  },
}
