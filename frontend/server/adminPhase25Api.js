import { json, readBody } from './http.js'
import { MAX_RECIPIENTS, laravelPhase25Data } from './shop/adminPhase25.js'

/*
 * Phase 25 admin routes and rules (docs/backend/PHASE25_CONTRACT.md §1 "Admin
 * API" and §2): the daily sales email. BuyNest's Laravel API only. Matched by
 * adminApi.js before its own routes, so the admin session check there runs
 * first; the API checks the role's permission (reports.view to read, preview
 * and send a test; settings.edit to change the settings) and answers 403
 * { code: "permission_denied", permission }, passed on unchanged.
 *
 *   GET    /api/admin/daily-summary          → { enabled, time ("08:00"), timezone (the store's), recipientIds,
 *                                                eligible: [{ id, name, email }] (active staff with reports.view),
 *                                                recentRuns: [{ reportDate, status: sending|sent|failed, recipients, trigger: schedule|manual,
 *                                                error|null, sentAt|null }] (last 14, newest first),
 *                                                nextSend: { reportDate, at } | null (null while off) }
 *   PUT    /api/admin/daily-summary          { enabled, time, recipientIds } → the same
 *            422 { errors: { recipientIds: ["Choose at least one person to send it to."] } } when switched on with nobody chosen.
 *   GET    /api/admin/daily-summary/preview?date=YYYY-MM-DD   → { subject, html } (date optional: yesterday in the store time zone)
 *   POST   /api/admin/daily-summary/test     { date? } → { sentTo } (the signed-in admin's own email, subject "[Test] …");
 *            429 { message } after 5 an hour, passed on.
 */

const realData = () => process.env.VITE_API_PROVIDER === 'laravel' && process.env.VITE_ACCOUNTS_BACKEND === 'laravel'
const LIVE_ONLY = 'This needs the BuyNest backend; the demo data has no daily email.'
const live = (handler) => (ctx) => (realData() ? handler(ctx) : json({ message: LIVE_ONLY }, 404))
const fromLaravel = (result, status) => (result.ok ? json(result.data, status ?? result.status) : json(result.body, result.status))
const invalid = (errors) => json({ message: 'Please check the highlighted fields.', errors }, 422)

const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)
// Today in UTC plus a day: the store's own time zone may be ahead of UTC (Dhaka: +6). The API judges "not in the future" exactly.
const latestDay = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
const isTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const isId = (value) => Number.isInteger(value) && value > 0 && value < 1e9

export const MESSAGES = {
  enabled: 'Say whether the daily email is on.',
  time: 'Enter the time as HH:MM, 24-hour (such as 08:00).',
  recipientIds: 'Choose who gets it from the list.',
  tooMany: `Choose at most ${MAX_RECIPIENTS} people.`,
  nobody: 'Choose at least one person to send it to.',
  date: 'Enter the date as YYYY-MM-DD.',
  dateBefore2020: "The date can't be before 2020.",
  dateFuture: "The date can't be in the future.",
}

/**
 * The settings, all three: { enabled, time, recipientIds } → { values } or
 * { errors }, with the API's words. The API's PUT also takes each one alone;
 * the admin always sends all three. It checks the same, and that each id is
 * active staff with reports.view (its own message comes back for that).
 */
export function validateDailySummary(body) {
  const errors = {}
  const values = {}
  if (typeof body.enabled === 'boolean') values.enabled = body.enabled
  else errors.enabled = [MESSAGES.enabled]
  if (isTime(body.time)) values.time = body.time
  else errors.time = [MESSAGES.time]
  if (!Array.isArray(body.recipientIds) || !body.recipientIds.every(isId)) errors.recipientIds = [MESSAGES.recipientIds]
  else {
    const ids = [...new Set(body.recipientIds)]
    if (ids.length > MAX_RECIPIENTS) errors.recipientIds = [MESSAGES.tooMany]
    else if (ids.length === 0 && body.enabled === true) errors.recipientIds = [MESSAGES.nobody]
    else values.recipientIds = ids
  }
  return Object.keys(errors).length > 0 ? { errors } : { values }
}

/** A preview or test date: undefined / null / "" (the API's default, yesterday) or a real day from 2020 on, not in the future. */
export function dateProblem(value) {
  if (value === undefined || value === null || value === '') return null
  if (!isDay(value)) return MESSAGES.date
  if (value < '2020-01-01') return MESSAGES.dateBefore2020
  if (value > latestDay()) return MESSAGES.dateFuture
  return null
}

// ---- the routes ----

const PHASE25_ROUTES = {
  'GET daily-summary': live(async (ctx) => fromLaravel(await laravelPhase25Data.summary(ctx.token, ctx.request))),
  'PUT daily-summary': live(async (ctx) => {
    const { values, errors } = validateDailySummary(await readBody(ctx.request))
    if (errors) return invalid(errors)
    return fromLaravel(await laravelPhase25Data.update(ctx.token, values, ctx.request))
  }),
  'GET daily-summary/preview': live(async (ctx) => {
    const date = ctx.url.searchParams.get('date') ?? undefined
    const problem = dateProblem(date)
    if (problem) return invalid({ date: [problem] })
    return fromLaravel(await laravelPhase25Data.preview(ctx.token, date || undefined, ctx.request))
  }),
  'POST daily-summary/test': live(async (ctx) => {
    const { date } = await readBody(ctx.request)
    const problem = dateProblem(date)
    if (problem) return invalid({ date: [problem] })
    return fromLaravel(await laravelPhase25Data.test(ctx.token, date || undefined, ctx.request), 200)
  }),
}

/**
 * The phase 25 routes in adminApi.js's matcher: { route } for one of them,
 * null for a malformed address of theirs (404), undefined when not theirs.
 */
export function matchPhase25Route(method, segments) {
  const [first, second, third] = segments
  if (first !== 'daily-summary') return undefined
  if (third !== undefined) return null
  if (second === undefined) return { route: PHASE25_ROUTES[`${method} daily-summary`] }
  if (second === 'preview' || second === 'test') return { route: PHASE25_ROUTES[`${method} daily-summary/${second}`] }
  return null
}
