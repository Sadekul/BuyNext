import { daysBefore, isZone, todayIn } from './reportRange'

/*
 * Phase 25 §2: the daily sales email's words and checks (the same rules and
 * words as the sign-in service, server/adminPhase25Api.js, and the API).
 */

export const MAX_RECIPIENTS = 20
export const DAILY_EMAIL_MESSAGES = {
  time: 'Enter the time as HH:MM, 24-hour (such as 08:00).',
  nobody: 'Choose at least one person to send it to.',
  tooMany: `Choose at most ${MAX_RECIPIENTS} people.`,
  date: 'Enter the date as YYYY-MM-DD.',
  dateBefore2020: "The date can't be before 2020.",
  dateFuture: "The date can't be in the future.",
  failedUnknown: 'The send failed (no reason recorded).',
}

/** A scheduled send's status as words and a tone (never colour alone). */
export const RUN_STATUS = {
  sent: { tone: 'success', label: 'Sent' },
  failed: { tone: 'danger', label: 'Failed' },
  sending: { tone: 'info', label: 'Sending' },
}

export const isTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const isRealDay = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  // "2026-02-30" is not a day (an invalid Date, or one that rolls over to March).
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

/** The settings form { enabled, time, recipientIds } → field errors ({} when fine). */
export function dailyEmailErrors(form) {
  const errors = {}
  if (!isTime(form.time)) errors.time = [DAILY_EMAIL_MESSAGES.time]
  if (form.enabled && form.recipientIds.length === 0) errors.recipientIds = [DAILY_EMAIL_MESSAGES.nobody]
  else if (form.recipientIds.length > MAX_RECIPIENTS) errors.recipientIds = [DAILY_EMAIL_MESSAGES.tooMany]
  return errors
}

/** The preview's day: a real date from 2020 up to the store's today, or the problem in words. */
export function previewDateProblem(date, today) {
  if (!isRealDay(date)) return DAILY_EMAIL_MESSAGES.date
  if (date < '2020-01-01') return DAILY_EMAIL_MESSAGES.dateBefore2020
  if (date > today) return DAILY_EMAIL_MESSAGES.dateFuture
  return null
}

const dayMonthFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
/** A store-local day "2026-11-29" → "29 November" (no time zone shift). */
export const dayMonth = (day) => {
  const date = new Date(`${String(day).slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? String(day) : dayMonthFormat.format(date)
}

/** "08:00" UTC → "14:00" (Dhaka is UTC+6 all year, no daylight saving). */
export function dhakaTime(time) {
  if (!isTime(time)) return null
  const minutes = (Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + 6 * 60) % (24 * 60)
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** An instant's "HH:MM" (24-hour) in a time zone. */
function clockIn(zone, date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((part) => [part.type, part.value]))
  return `${parts.hour}:${parts.minute}`
}

/**
 * nextSend { reportDate, at } → "Tomorrow at 08:00 (Asia/Dhaka), with the figures for 29 November";
 * null (switched off) → "Off". Today / Tomorrow / "On 2 December" by the store's calendar.
 */
export function nextSendText(nextSend, timezone, now = new Date()) {
  if (!nextSend?.reportDate) return 'Off'
  const zone = isZone(timezone) ? timezone : 'UTC'
  const figures = `with the figures for ${dayMonth(nextSend.reportDate)}`
  const at = nextSend.at ? new Date(nextSend.at) : null
  if (!at || Number.isNaN(at.getTime())) return `At the set time (${zone}), ${figures}`
  const day = todayIn(zone, at)
  const today = todayIn(zone, now)
  const when = day === today ? 'Today' : daysBefore(day, 1) === today ? 'Tomorrow' : `On ${dayMonth(day)}`
  return `${when} at ${clockIn(zone, at)} (${zone}), ${figures}`
}
