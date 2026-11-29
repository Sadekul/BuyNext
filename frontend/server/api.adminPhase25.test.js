// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRequest } from './api'
import { dateProblem, validateDailySummary } from './adminPhase25Api.js'
import { fieldName } from './shop/adminPhase25.js'

/*
 * Phase 25 admin routes (adminPhase25Api.js, shop/adminPhase25.js): the daily
 * sales email. Laravel is faked with the snake_case shapes of
 * docs/backend/PHASE25_CONTRACT.md §1. Each mapping has a test: a field
 * missing from an allow-list was lost before (phase 17).
 */

const SITE = 'https://shop.example'
const ME = { id: 1, name: 'Store Owner', email: 'admin@buynest.test', role: { id: 1, name: 'Owner' }, permissions: ['reports.view', 'settings.view', 'settings.edit'] }

function fakeLaravel(routes) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const { pathname, search } = new URL(url)
    const entry = { method: init.method ?? 'GET', path: pathname, search, headers: init.headers ?? {}, body: init.body }
    calls.push(entry)
    const key = `${entry.method} ${pathname}`
    const found = key === 'GET /api/admin/v1/me' ? { body: { data: ME } } : routes[key]
    const route = typeof found === 'function' ? found(entry) : (found ?? { status: 404, body: { message: 'Not found' } })
    return new Response(route.status === 204 ? null : JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}

function admin(action, { method = 'GET', body } = {}) {
  return handleApiRequest(
    new Request(`${SITE}/api/admin/${action}`, {
      method,
      headers: { 'Sec-Fetch-Site': 'same-origin', Cookie: 'buynest_admin_at=9|ADMIN', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  )
}
const sent = (entry) => JSON.parse(entry.body)
const toApi = (calls) => calls.filter((entry) => entry.path !== '/api/admin/v1/me')
const query = (entry) => Object.fromEntries(new URLSearchParams(entry.search))

beforeEach(() => {
  vi.stubEnv('VITE_ACCOUNTS_BACKEND', 'laravel')
  vi.stubEnv('VITE_API_PROVIDER', 'laravel')
  vi.stubEnv('BUYNEST_LARAVEL_URL', 'http://laravel.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const SUMMARY = {
  enabled: true,
  time: '08:00',
  timezone: 'Asia/Dhaka',
  recipient_ids: [1, 4],
  eligible: [
    { id: 1, name: 'Store Owner', email: 'admin@buynest.test', password: 'never passed on' },
    { id: 4, name: 'Rina Reports', email: 'rina@buynest.test', role_id: 5 },
  ],
  recent_runs: [
    { report_date: '2026-11-28', status: 'sent', recipients: 2, trigger: 'schedule', error: null, sent_at: '2026-11-29T02:00:12Z', id: 9 },
    { report_date: '2026-11-27', status: 'failed', recipients: 0, trigger: 'schedule', error: 'Connection could not be established with host "smtp.example".', sent_at: null },
    { report_date: '2026-11-26', status: 'resent?', recipients: '3', trigger: 'cron', error: null, sent_at: null },
    { status: 'sent', recipients: 1 },
  ],
  next_send: { report_date: '2026-11-29', at: '2026-11-30T02:00:00+00:00', extra: true },
  secret: 'never passed on',
}
const SUMMARY_OUT = {
  enabled: true,
  time: '08:00',
  timezone: 'Asia/Dhaka',
  recipientIds: [1, 4],
  eligible: [
    { id: 1, name: 'Store Owner', email: 'admin@buynest.test' },
    { id: 4, name: 'Rina Reports', email: 'rina@buynest.test' },
  ],
  recentRuns: [
    { reportDate: '2026-11-28', status: 'sent', recipients: 2, trigger: 'schedule', error: null, sentAt: '2026-11-29T02:00:12Z' },
    { reportDate: '2026-11-27', status: 'failed', recipients: 0, trigger: 'schedule', error: 'Connection could not be established with host "smtp.example".', sentAt: null },
    // Unknown words don't pass; the row stays (its date and count are real).
    { reportDate: '2026-11-26', status: null, recipients: 3, trigger: null, error: null, sentAt: null },
  ],
  nextSend: { reportDate: '2026-11-29', at: '2026-11-30T02:00:00+00:00' },
  live: true,
}

describe('GET daily-summary', () => {
  it('maps every field (snake_case → camelCase) and nothing else', async () => {
    const calls = fakeLaravel({ 'GET /api/admin/v1/daily-summary': { body: { data: SUMMARY } } })
    const response = await admin('daily-summary')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(SUMMARY_OUT)
    expect(toApi(calls)).toHaveLength(1)
  })

  it('gives the defaults when the API leaves things out, and nextSend null while off', async () => {
    fakeLaravel({ 'GET /api/admin/v1/daily-summary': { body: { data: { enabled: false, time: '25:00', timezone: 'UTC; DROP', recipient_ids: 'all', next_send: null } } } })
    expect(await (await admin('daily-summary')).json()).toEqual({ enabled: false, time: '08:00', timezone: 'UTC', recipientIds: [], eligible: [], recentRuns: [], nextSend: null, live: true })
  })

  it('reads a time column ("07:30:00") as "07:30"', async () => {
    fakeLaravel({ 'GET /api/admin/v1/daily-summary': { body: { data: { ...SUMMARY, time: '07:30:00' } } } })
    expect((await (await admin('daily-summary')).json()).time).toBe('07:30')
  })

  it('passes a 403 permission_denied on unchanged', async () => {
    fakeLaravel({ 'GET /api/admin/v1/daily-summary': { status: 403, body: { message: "Your role doesn't allow this.", code: 'permission_denied', permission: 'reports.view' } } })
    const response = await admin('daily-summary')
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ message: "Your role doesn't allow this.", code: 'permission_denied', permission: 'reports.view' })
  })

  it('needs the BuyNest backend, and refuses malformed addresses', async () => {
    fakeLaravel({})
    expect((await admin('daily-summary/elsewhere')).status).toBe(404)
    expect((await admin('daily-summary/preview/extra')).status).toBe(404)
    expect((await admin('daily-summary', { method: 'DELETE' })).status).toBe(404)
    vi.stubEnv('VITE_API_PROVIDER', 'dummyjson')
    const response = await admin('daily-summary')
    expect(response.status).toBe(404)
    expect((await response.json()).message).toBe('This needs the BuyNest backend; the demo data has no daily email.')
  })
})

describe('PUT daily-summary', () => {
  it('sends the three settings under their API names and answers with the new state', async () => {
    const calls = fakeLaravel({ 'PUT /api/admin/v1/daily-summary': (entry) => ({ body: { data: { ...SUMMARY, ...sent(entry) } } }) })
    const response = await admin('daily-summary', { method: 'PUT', body: { enabled: true, time: '07:30', recipientIds: [4, 1, 4], extra: 'x' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ...SUMMARY_OUT, time: '07:30', recipientIds: [4, 1] })
    expect(sent(toApi(calls)[0])).toEqual({ enabled: true, time: '07:30', recipient_ids: [4, 1] })
  })

  it('checks the fields first, with the contract’s words for nobody chosen', async () => {
    const calls = fakeLaravel({})
    const response = await admin('daily-summary', { method: 'PUT', body: { enabled: true, time: '8:00', recipientIds: [] } })
    expect(response.status).toBe(422)
    expect((await response.json()).errors).toEqual({ time: ['Enter the time as HH:MM, 24-hour (such as 08:00).'], recipientIds: ['Choose at least one person to send it to.'] })
    expect(toApi(calls)).toHaveLength(0)

    expect(validateDailySummary({}).errors).toEqual({ enabled: ['Say whether the daily email is on.'], time: ['Enter the time as HH:MM, 24-hour (such as 08:00).'], recipientIds: ['Choose who gets it from the list.'] })
    expect(validateDailySummary({ enabled: 'yes', time: '24:00', recipientIds: ['1', 0, 2.5] }).errors).toEqual({
      enabled: ['Say whether the daily email is on.'],
      time: ['Enter the time as HH:MM, 24-hour (such as 08:00).'],
      recipientIds: ['Choose who gets it from the list.'],
    })
    expect(validateDailySummary({ enabled: false, time: '23:59', recipientIds: Array.from({ length: 21 }, (_, index) => index + 1) }).errors).toEqual({ recipientIds: ['Choose at most 20 people.'] })
    // Off with nobody chosen is fine (the default).
    expect(validateDailySummary({ enabled: false, time: '00:00', recipientIds: [] }).values).toEqual({ enabled: false, time: '00:00', recipientIds: [] })
  })

  it("maps the API's 422 field names back (recipient_ids, recipient_ids.1 → recipientIds)", async () => {
    fakeLaravel({
      'PUT /api/admin/v1/daily-summary': {
        status: 422,
        body: { message: 'The given data was invalid.', errors: { recipient_ids: ['Choose at least one person to send it to.'], 'recipient_ids.1': ['Only active staff accounts with the "View and download reports" permission can get it. Reload the page and choose again.'], time: ['Bad time.'] } },
      },
    })
    const response = await admin('daily-summary', { method: 'PUT', body: { enabled: true, time: '08:00', recipientIds: [1, 4] } })
    expect(response.status).toBe(422)
    const { errors } = await response.json()
    expect(errors).toEqual({ recipientIds: ['Choose at least one person to send it to.', 'Only active staff accounts with the "View and download reports" permission can get it. Reload the page and choose again.'], time: ['Bad time.'] })
    expect(fieldName('recipient_ids.12')).toBe('recipientIds')
    expect(fieldName('report_date')).toBe('reportDate')
  })

  it('passes a 403 (reports.view without settings.edit) unchanged', async () => {
    fakeLaravel({ 'PUT /api/admin/v1/daily-summary': { status: 403, body: { message: "Your role doesn't allow this.", code: 'permission_denied', permission: 'settings.edit' } } })
    const response = await admin('daily-summary', { method: 'PUT', body: { enabled: false, time: '08:00', recipientIds: [] } })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ message: "Your role doesn't allow this.", code: 'permission_denied', permission: 'settings.edit' })
  })
})

describe('GET daily-summary/preview', () => {
  it('passes the date on and keeps only the subject and the HTML (not the raw summary)', async () => {
    const calls = fakeLaravel({
      'GET /api/admin/v1/daily-summary/preview': {
        body: { data: { subject: 'BuyNest daily summary: Saturday 28 November: 12 orders, ৳ 18,450.00', html: '<html><body><h2>Yesterday</h2></body></html>', summary: { sales: { orders: 12 } } } },
      },
    })
    const response = await admin('daily-summary/preview?date=2026-11-28&evil=1')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ subject: 'BuyNest daily summary: Saturday 28 November: 12 orders, ৳ 18,450.00', html: '<html><body><h2>Yesterday</h2></body></html>', live: true })
    expect(query(toApi(calls)[0])).toEqual({ date: '2026-11-28' })

    await admin('daily-summary/preview')
    expect(toApi(calls)[1].search).toBe('')
  })

  it('refuses a malformed, too early or future date here, with the API’s words', async () => {
    const calls = fakeLaravel({})
    for (const [date, message] of [
      ['2026-02-30', 'Enter the date as YYYY-MM-DD.'],
      ['yesterday', 'Enter the date as YYYY-MM-DD.'],
      ['2019-12-31', "The date can't be before 2020."],
      ['2999-01-01', "The date can't be in the future."],
    ]) {
      const response = await admin(`daily-summary/preview?date=${date}`)
      expect(response.status).toBe(422)
      expect((await response.json()).errors).toEqual({ date: [message] })
    }
    expect(toApi(calls)).toHaveLength(0)
    expect(dateProblem(undefined)).toBeNull()
    expect(dateProblem('')).toBeNull()
  })

  it("passes the API's own 422 (the store's today) on", async () => {
    fakeLaravel({ 'GET /api/admin/v1/daily-summary/preview': { status: 422, body: { message: "The date can't be in the future.", errors: { date: ["The date can't be in the future."] } } } })
    const response = await admin('daily-summary/preview?date=2026-11-29')
    expect(response.status).toBe(422)
    expect((await response.json()).errors).toEqual({ date: ["The date can't be in the future."] })
  })
})

describe('POST daily-summary/test', () => {
  it('sends the date (or none) and answers with who it went to', async () => {
    const calls = fakeLaravel({ 'POST /api/admin/v1/daily-summary/test': { body: { message: 'Test email sent to admin@buynest.test.', data: { sent_to: 'admin@buynest.test' } } } })
    const response = await admin('daily-summary/test', { method: 'POST', body: { date: '2026-11-28', to: 'someone@else.example' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ sentTo: 'admin@buynest.test', live: true })
    // Never an address from the browser: the API sends to the signed-in admin.
    expect(sent(toApi(calls)[0])).toEqual({ date: '2026-11-28' })

    await admin('daily-summary/test', { method: 'POST', body: {} })
    expect(sent(toApi(calls)[1])).toEqual({})
  })

  it('passes the 429 message on as it is', async () => {
    fakeLaravel({ 'POST /api/admin/v1/daily-summary/test': { status: 429, body: { message: 'You can send 5 test emails an hour. Try again in 40 minutes.' } } })
    const response = await admin('daily-summary/test', { method: 'POST', body: {} })
    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({ message: 'You can send 5 test emails an hour. Try again in 40 minutes.' })
  })

  it('refuses a bad date before calling the API', async () => {
    const calls = fakeLaravel({})
    const response = await admin('daily-summary/test', { method: 'POST', body: { date: 20261128 } })
    expect(response.status).toBe(422)
    expect((await response.json()).errors).toEqual({ date: ['Enter the date as YYYY-MM-DD.'] })
    expect(toApi(calls)).toHaveLength(0)
  })
})

describe('the daily_summary_failed notification', () => {
  it('passes on with its link to the Daily email page', async () => {
    fakeLaravel({
      'GET /api/admin/v1/notifications': {
        body: {
          data: [
            {
              id: 31,
              type: 'daily_summary_failed',
              severity: 'critical',
              title: 'Daily summary email for 2026-11-28 not sent',
              body: 'Connection could not be established with host "smtp.example".',
              link: '/reports/daily-email',
              created_at: '2026-11-29T02:05:00Z',
              read_at: null,
            },
          ],
          meta: { total: 1, unread_count: 1 },
        },
      },
    })
    const answer = await (await admin('notifications')).json()
    expect(answer.notifications[0]).toEqual({
      id: 31,
      type: 'daily_summary_failed',
      severity: 'critical',
      title: 'Daily summary email for 2026-11-28 not sent',
      body: 'Connection could not be established with host "smtp.example".',
      link: '/reports/daily-email',
      createdAt: '2026-11-29T02:05:00Z',
      readAt: null,
    })
  })
})
