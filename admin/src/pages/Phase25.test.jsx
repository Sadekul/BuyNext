import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADMIN, mockFetch, withSession } from '../test/mockFetch'
import { renderApp } from '../test/renderApp'
import { daysBefore, todayIn } from '../utils/reportRange'
import { dailyEmailErrors, dayMonth, dhakaTime, nextSendText, previewDateProblem } from '../utils/dailyEmail'

/*
 * Phase 25 (docs/backend/PHASE25_CONTRACT.md §2): Reports → Daily email. The
 * settings (on/off, time in the store time zone, who gets it), the UTC note,
 * the next email, the preview in an empty sandbox, "Send me a test", and the
 * recent sends. BuyNest's backend; the admin service is mocked with its
 * camelCase shapes (server/adminPhase25Api.js).
 */
vi.mock('../api/mode', () => ({ LIVE_DATA: true }))

const OWNER = { ...ADMIN, email: 'admin@buynest.test', role: { id: 1, name: 'Owner' }, permissions: ['dashboard.view', 'reports.view', 'settings.view', 'settings.edit'] }
const VIEWER = { ...ADMIN, role: { id: 5, name: 'Viewer' }, permissions: ['reports.view', 'orders.view'] }
const BDT_STORE = { body: { data: { currency: { code: 'BDT', symbol: '৳', decimals: 2 }, currencies: { base: 'BDT', display: [] } } } }

const PEOPLE = [
  { id: 1, name: 'Store Owner', email: 'admin@buynest.test' },
  { id: 4, name: 'Rina Reports', email: 'rina@buynest.test' },
]
const OFF = { enabled: false, time: '08:00', timezone: 'Asia/Dhaka', recipientIds: [], eligible: PEOPLE, recentRuns: [], nextSend: null, live: true }
// A next send far ahead, so the words don't depend on today.
const NEXT = { reportDate: '2030-01-01', at: '2030-01-02T02:00:00Z' }
const ON = { ...OFF, enabled: true, recipientIds: [1], nextSend: NEXT }
const PREVIEW = { subject: 'BuyNest daily summary: Saturday 28 November: 12 orders, ৳ 18,450.00', html: '<html><body><h2>Yesterday</h2><h2>Cash with couriers</h2></body></html>', live: true }

const sentTo = (fetchMock, method, path) => {
  const call = fetchMock.mock.calls.findLast(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)
  return call && JSON.parse(call[1].body)
}
const lastQuery = (fetchMock, path) => {
  const call = fetchMock.mock.calls.findLast(([url, init]) => (init?.method ?? 'GET') === 'GET' && new URL(url).pathname === path)
  return call && new URL(call[0]).searchParams
}
const callsTo = (fetchMock, method, path) => fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)
const nav = () => within(screen.getByRole('navigation', { name: 'Admin' }))
const settingsForm = () => within(screen.getByRole('form', { name: 'Settings' }))
const section = (name) => within(screen.getByRole('heading', { name, level: 2 }).closest('section'))

function start(me, summary, routes = {}, path = '/reports/daily-email') {
  withSession()
  const fetchMock = mockFetch({
    'GET /api/admin/me': { body: me },
    'GET /api/catalog/store': BDT_STORE,
    'GET /api/admin/daily-summary': { body: summary },
    'GET /api/admin/daily-summary/preview': { body: PREVIEW },
    ...routes,
  })
  renderApp(path)
  return fetchMock
}

describe('the words and checks', () => {
  it('says when the next email goes out, by the store calendar, or Off', () => {
    const now = new Date('2026-11-29T10:00:00Z') // 16:00 on 29 November in Dhaka
    expect(nextSendText({ reportDate: '2026-11-29', at: '2026-11-30T02:00:00Z' }, 'Asia/Dhaka', now)).toBe('Tomorrow at 08:00 (Asia/Dhaka), with the figures for 29 November')
    expect(nextSendText({ reportDate: '2026-11-28', at: '2026-11-29T12:30:00Z' }, 'Asia/Dhaka', now)).toBe('Today at 18:30 (Asia/Dhaka), with the figures for 28 November')
    expect(nextSendText({ reportDate: '2026-12-01', at: '2026-12-02T08:00:00Z' }, 'UTC', now)).toBe('On 2 December at 08:00 (UTC), with the figures for 1 December')
    expect(nextSendText(null, 'Asia/Dhaka', now)).toBe('Off')
    expect(dayMonth('2026-11-29')).toBe('29 November')
    expect(dhakaTime('08:00')).toBe('14:00')
    expect(dhakaTime('20:30')).toBe('02:30')
  })

  it('checks the form and the preview date like the sign-in service', () => {
    expect(dailyEmailErrors({ enabled: true, time: '8:00', recipientIds: [] })).toEqual({ time: ['Enter the time as HH:MM, 24-hour (such as 08:00).'], recipientIds: ['Choose at least one person to send it to.'] })
    expect(dailyEmailErrors({ enabled: false, time: '23:59', recipientIds: [] })).toEqual({})
    expect(previewDateProblem('2026-02-30', '2026-11-29')).toBe('Enter the date as YYYY-MM-DD.')
    expect(previewDateProblem('2019-12-31', '2026-11-29')).toBe("The date can't be before 2020.")
    expect(previewDateProblem('2026-11-30', '2026-11-29')).toBe("The date can't be in the future.")
    expect(previewDateProblem('2026-11-29', '2026-11-29')).toBeNull()
  })
})

describe('Reports → Daily email', () => {
  it('is in the Reports menu after the money reports, and starts off', async () => {
    start(OWNER, OFF)
    expect(await screen.findByRole('heading', { name: 'Daily email', level: 1 })).toBeInTheDocument()
    const reports = within(nav().getByRole('list', { name: 'Reports' }))
    expect(reports.getAllByRole('link').map((link) => link.textContent)).toEqual(['Sales and products', 'Money in', 'Cash on delivery', 'Courier payments', 'Daily email'])
    expect(reports.getByRole('link', { name: 'Daily email' })).toHaveAttribute('aria-current', 'page')

    const form = within(await screen.findByRole('form', { name: 'Settings' }))
    expect(form.getByRole('checkbox', { name: 'Send a daily summary email' })).not.toBeChecked()
    expect(form.getByText('Off: nothing is sent')).toBeInTheDocument()
    expect(form.getByLabelText('Time')).toHaveValue('08:00')
    // The store time zone beside the time; no UTC note for Dhaka.
    expect(form.getByText('Asia/Dhaka')).toBeInTheDocument()
    expect(form.queryByText(/Your store time zone is UTC/)).not.toBeInTheDocument()
    expect(section('Next email').getByText('Off')).toBeInTheDocument()
    expect(section('Recent emails').getByText('No daily email sent yet.')).toBeInTheDocument()
  })

  it('explains UTC, with a link to Settings → General and the time in Dhaka', async () => {
    start(OWNER, { ...OFF, timezone: 'UTC' })
    const note = (await screen.findByText(/Your store time zone is UTC/)).closest('p')
    expect(note).toHaveTextContent('Your store time zone is UTC: yesterday and this time follow UTC. Change it in Settings → General.')
    expect(within(note).getByRole('link', { name: 'Settings → General' })).toHaveAttribute('href', '/settings')
    expect(screen.getByText('08:00 UTC is 14:00 in Dhaka.')).toBeInTheDocument()
    fireEvent.change(settingsForm().getByLabelText('Time'), { target: { value: '20:30' } })
    expect(screen.getByText('20:30 UTC is 02:30 in Dhaka.')).toBeInTheDocument()
  })

  it('lists the staff who can get it, ticked as saved, and says when nobody can yet', async () => {
    start(OWNER, ON)
    const form = within(await screen.findByRole('group', { name: 'Send it to' }))
    expect(form.getByRole('checkbox', { name: 'Store Owner admin@buynest.test' })).toBeChecked()
    expect(form.getByRole('checkbox', { name: 'Rina Reports rina@buynest.test' })).not.toBeChecked()
  })

  it('says how to make someone eligible when the list is empty', async () => {
    start(OWNER, { ...OFF, eligible: [] })
    const people = within(await screen.findByRole('group', { name: 'Send it to' }))
    expect(people.getByText("No staff account can receive it yet: give someone the ‘View and download reports’ permission in Roles.")).toBeInTheDocument()
    expect(people.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('saves the three settings and shows the next email from the answer', async () => {
    const user = userEvent.setup()
    const fetchMock = start(OWNER, OFF, { 'PUT /api/admin/daily-summary': (url, init) => ({ body: { ...OFF, ...JSON.parse(init.body), nextSend: NEXT } }) })
    const form = within(await screen.findByRole('form', { name: 'Settings' }))
    await user.click(form.getByRole('checkbox', { name: 'Send a daily summary email' }))
    fireEvent.change(form.getByLabelText('Time'), { target: { value: '07:30' } })
    await user.click(form.getByRole('checkbox', { name: /Rina Reports/ }))
    await user.click(form.getByRole('button', { name: 'Save' }))
    expect(await form.findByText('Daily email settings saved.')).toBeInTheDocument()
    expect(sentTo(fetchMock, 'PUT', '/api/admin/daily-summary')).toEqual({ enabled: true, time: '07:30', recipientIds: [4] })
    expect(section('Next email').getByText('On 2 January at 08:00 (Asia/Dhaka), with the figures for 1 January')).toBeInTheDocument()
    expect(form.getByText('On')).toBeInTheDocument()
  })

  it('refuses switching on with nobody chosen, before asking the server', async () => {
    const user = userEvent.setup()
    const fetchMock = start(OWNER, OFF, { 'PUT /api/admin/daily-summary': { body: OFF } })
    const form = within(await screen.findByRole('form', { name: 'Settings' }))
    await user.click(form.getByRole('checkbox', { name: 'Send a daily summary email' }))
    await user.click(form.getByRole('button', { name: 'Save' }))
    expect(await form.findByText('Choose at least one person to send it to.')).toBeInTheDocument()
    expect(form.getByRole('alert')).toHaveTextContent('Please check the highlighted fields.')
    expect(form.getByRole('group', { name: 'Send it to' })).toHaveAccessibleDescription('Choose at least one person to send it to.')
    expect(callsTo(fetchMock, 'PUT', '/api/admin/daily-summary')).toHaveLength(0)
  })

  it("shows the server's 422 messages beside their fields", async () => {
    const user = userEvent.setup()
    start(OWNER, ON, {
      'PUT /api/admin/daily-summary': {
        status: 422,
        body: { message: 'Please check the highlighted fields.', errors: { recipientIds: ['Rina Reports can no longer receive it.'], time: ['Enter the time as HH:MM, 24-hour (such as 08:00).'] } },
      },
    })
    const form = within(await screen.findByRole('form', { name: 'Settings' }))
    await user.click(form.getByRole('checkbox', { name: /Rina Reports/ }))
    await user.click(form.getByRole('button', { name: 'Save' }))
    expect(await form.findByText('Rina Reports can no longer receive it.')).toBeInTheDocument()
    expect(form.getByLabelText('Time')).toHaveAccessibleDescription(expect.stringContaining('Enter the time as HH:MM, 24-hour (such as 08:00).'))
    expect(form.getByRole('alert')).toHaveTextContent('Please check the highlighted fields.')
    expect(form.queryByText('Daily email settings saved.')).not.toBeInTheDocument()
  })

  it('is read-only without settings.edit, with a note; the preview and a test still work', async () => {
    start(VIEWER, ON)
    const form = within(await screen.findByRole('form', { name: 'Settings' }))
    expect(form.getByText('Your role can see the daily email settings but not change them: that needs “Change store settings”.')).toBeInTheDocument()
    expect(form.getByRole('checkbox', { name: 'Send a daily summary email' })).toBeDisabled()
    expect(form.getByLabelText('Time')).toBeDisabled()
    expect(form.getByRole('checkbox', { name: /Store Owner/ })).toBeDisabled()
    expect(form.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(nav().getByRole('link', { name: 'Daily email' })).toBeInTheDocument()
    expect(await screen.findByTitle(/Preview of the daily email/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send me a test' })).toBeEnabled()
  })

  it('previews yesterday (store time zone) in an empty sandbox, with its subject', async () => {
    const fetchMock = start(OWNER, OFF)
    const yesterday = daysBefore(todayIn('Asia/Dhaka'), 1)
    const preview = await screen.findByTitle(`Preview of the daily email for ${dayMonth(yesterday)}`)
    expect(preview.tagName).toBe('IFRAME')
    expect(preview).toHaveAttribute('sandbox', '')
    expect(preview).toHaveAttribute('srcdoc', PREVIEW.html)
    expect(section('Preview').getByText(PREVIEW.subject)).toBeInTheDocument()
    expect(section('Preview').getByLabelText('Figures for')).toHaveValue(yesterday)
    expect(lastQuery(fetchMock, '/api/admin/daily-summary/preview').get('date')).toBe(yesterday)

    fireEvent.change(section('Preview').getByLabelText('Figures for'), { target: { value: '2026-11-20' } })
    await waitFor(() => expect(lastQuery(fetchMock, '/api/admin/daily-summary/preview').get('date')).toBe('2026-11-20'))
    expect(await screen.findByTitle('Preview of the daily email for 20 November')).toBeInTheDocument()
  })

  it('sends a test to the signed-in admin and says where it went', async () => {
    const user = userEvent.setup()
    const fetchMock = start(OWNER, OFF, { 'POST /api/admin/daily-summary/test': { body: { sentTo: 'admin@buynest.test', live: true } } })
    await screen.findByTitle(/Preview of the daily email/)
    await user.click(screen.getByRole('button', { name: 'Send me a test' }))
    expect(await screen.findByText('Sent to admin@buynest.test.')).toBeInTheDocument()
    expect(sentTo(fetchMock, 'POST', '/api/admin/daily-summary/test')).toEqual({ date: daysBefore(todayIn('Asia/Dhaka'), 1) })
  })

  it('shows the hourly limit (429) as a plain message', async () => {
    const user = userEvent.setup()
    start(OWNER, OFF, { 'POST /api/admin/daily-summary/test': { status: 429, body: { message: 'You can send 5 test emails an hour. Try again in 40 minutes.' } } })
    await screen.findByTitle(/Preview of the daily email/)
    await user.click(screen.getByRole('button', { name: 'Send me a test' }))
    const alert = await screen.findByText('You can send 5 test emails an hour. Try again in 40 minutes.')
    expect(alert.closest('[role="alert"]')).not.toBeNull()
    expect(screen.queryByText(/^Sent to/)).not.toBeInTheDocument()
  })

  it('lists the recent emails: sent, failed with its reason, sending', async () => {
    start(OWNER, {
      ...ON,
      recentRuns: [
        { reportDate: '2026-11-28', status: 'sent', recipients: 2, trigger: 'schedule', error: null, sentAt: '2026-11-29T02:00:12Z' },
        { reportDate: '2026-11-27', status: 'failed', recipients: 0, trigger: 'schedule', error: 'Connection could not be established with host "smtp.example".', sentAt: null },
        { reportDate: '2026-11-26', status: 'sending', recipients: 0, trigger: 'manual', error: null, sentAt: null },
      ],
    })
    const table = within(await screen.findByRole('table', { name: 'The last scheduled daily emails, newest first' }))
    const row = (label) => within(table.getByRole('rowheader', { name: label }).closest('tr'))
    expect(row('Nov 28, 2026').getByText('Sent')).toBeInTheDocument()
    expect(row('Nov 28, 2026').getByText('2')).toBeInTheDocument()
    expect(row('Nov 27, 2026').getByText('Failed')).toBeInTheDocument()
    expect(row('Nov 27, 2026').getByText('Connection could not be established with host "smtp.example".')).toBeInTheDocument()
    expect(row('Nov 26, 2026').getByText('Sending')).toBeInTheDocument()
    // The table scrolls on its own on a phone, never the page.
    expect(screen.getByRole('region', { name: 'Recent daily emails' })).toHaveClass('table-wrap')
  })

  it('opens from the daily_summary_failed notification', async () => {
    const user = userEvent.setup()
    start(OWNER, ON, {
      'GET /api/admin/notifications': {
        body: {
          notifications: [
            { id: 31, type: 'daily_summary_failed', severity: 'critical', title: 'Daily summary email for 2026-11-28 not sent', body: 'Connection refused.', link: '/reports/daily-email', createdAt: '2026-11-29T02:05:00Z', readAt: null },
          ],
          unreadCount: 1,
          total: 1,
          live: true,
        },
      },
      'GET /api/admin/courier-payouts': { body: { payouts: [], total: 0, live: true } },
    }, '/reports/courier-payments')
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }))
    const link = within(screen.getByRole('dialog', { name: 'Notifications' })).getByRole('link', { name: 'Daily summary email for 2026-11-28 not sent' })
    expect(link).toHaveAttribute('href', '/reports/daily-email')
    await user.click(link)
    expect(await screen.findByRole('heading', { name: 'Daily email', level: 1 })).toBeInTheDocument()
  })
})
