// Phase 25 in a real browser: the daily sales email (docs/backend/PHASE25_CONTRACT.md §4).
//
// Runs against the usual servers (the store on :5173, the API on :8000). Needs the BuyNest API (E2E_ACCOUNTS=laravel)
// and its dev mailbox. Nothing reaches an outside service: the test email goes through the configured mailer into the
// dev mailbox (/dev/mailbox).
//
// Checks, as the Owner: Reports → Daily email from the menu (after the money reports); it is off ("Off" as the next
// email); the preview for yesterday (store time zone) in an empty sandbox (sandbox="" and srcdoc) with the store name in
// the subject and the sections Yesterday, Last 7 days, Money in, Cash with couriers, Needs attention today; "Send me a
// test" → "Sent to admin@…" and a "[Test] <store> daily summary" email in the dev mailbox for the admin's address with
// "Yesterday" and "Cash with couriers"; switched on with nobody chosen → "Choose at least one person to send it to."
// (the page, the sign-in service and the API: 422 recipientIds / recipient_ids); the admin ticked, a time set, Save →
// "Daily email settings saved.", "Next email" names that time, the API has the three settings, an audit entry
// daily_summary.updated; axe; 390px with no sideways scroll. A Viewer (reports.view without settings.edit) sees the page
// read-only with its note and no Save, and the sign-in service passes the API's 403 (settings.edit) on.
//
// The suite never runs the scheduled command (unit-tested in the backend), so no daily_summary_runs rows are left.
// Put back (in finally, even on failure): the three settings (daily_summary_enabled, _time, _admin_ids) as read through
// the API at the start; the suite's Viewer admin is deactivated (with any left by an interrupted earlier run). Left
// behind on purpose (like the other suites): the test email in the dev mailbox and the audit entries.
import {
  ADMIN_USER,
  BASE,
  LARAVEL,
  LARAVEL_URL,
  adminSignIn,
  axeViolations,
  launch,
  overflowCulprits,
  reporter,
  sidewaysOverflow,
  visible,
  watchErrors,
} from './lib.mjs'

const report = reporter('daily-summary: Reports → Daily email (settings, preview, test email, next email, read-only)')
const { log } = report
if (!LARAVEL) {
  console.log('(Skipped: needs the BuyNest API, E2E_ACCOUNTS=laravel)')
  report.done()
  process.exit(0)
}

const run = Date.now().toString(36)
const VIEWER_PREFIX = 'viewer.daily.'
const viewer = { email: `${VIEWER_PREFIX}${run}@buynest.test`, password: 'ViewerDaily2026pass', name: 'Vera Daily' }
const NOBODY = 'Choose at least one person to send it to.'
const SECTIONS = ['Yesterday', 'Last 7 days', 'Money in', 'Cash with couriers', 'Needs attention today']
const PREVIEW_FRAME = 'iframe[title^="Preview of the daily email"]'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const squash = (text) => (text ?? '').replace(/\s+/g, ' ').trim()

const api = async (path, { method = 'GET', token, body } = {}) => {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${LARAVEL_URL}${path}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    })
    // A busy run can hit the API's per-minute limit: wait as asked (a short wait only), then retry.
    const wait = Number(response.headers.get('retry-after')) || 5
    if (response.status === 429 && attempt < 4 && wait <= 90) {
      await sleep(wait * 1000)
      continue
    }
    return { status: response.status, body: await response.json().catch(() => null) }
  }
}

/** The newest email to an address in the Laravel test inbox, newer than `after`, or null. */
async function latestMail(email, { after = 0, tries = 20 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const response = await fetch(`${LARAVEL_URL}/dev/mailbox/latest?to=${encodeURIComponent(email.toLowerCase())}`)
    if (response.ok) {
      const { data } = await response.json()
      if (data.id > after) return data
    }
    await sleep(250)
  }
  return null
}
const latestMailId = async (email) => (await latestMail(email, { tries: 1 }))?.id ?? 0

const errors = []
let owner = null
let browser = null
let saved = null // the three settings as read at the start: { enabled, time, recipient_ids }
const made = { viewerId: null }
const admin$ = (path, options = {}) => api(`/api/admin/v1${path}`, { token: owner, ...options })
const dailySummary = async () => (await admin$('/daily-summary')).body?.data ?? null
const sameIds = (a = [], b = []) => JSON.stringify([...a].sort((x, y) => x - y)) === JSON.stringify([...b].sort((x, y) => x - y))
/** Active admins left by an interrupted earlier run of this suite (they would be ticked or listed as eligible). */
async function leftoverViewers() {
  const found = []
  for (let page = 1; page <= 10; page++) {
    const answer = await admin$(`/admins?per_page=100&page=${page}`)
    for (const person of answer.body?.data ?? []) if ((person.email ?? '').startsWith(VIEWER_PREFIX) && person.is_active !== false) found.push(person)
    if (!answer.body?.meta || page >= (answer.body.meta.last_page ?? 1)) break
  }
  return found
}

try {
  owner = (await api('/api/admin/v1/auth/login', { method: 'POST', body: { email: ADMIN_USER.email, password: ADMIN_USER.password } })).body?.data?.tokens?.access_token
  if (!owner) throw new Error('the demo Owner could not sign in to the API')
  // Before anything can change them: what to put back.
  const first = await admin$('/daily-summary')
  if (first.status === 404 || first.status === 405) throw new Error(`GET /api/admin/v1/daily-summary answered ${first.status} (phase 25 API not built yet?)`)
  const data = first.body?.data
  if (!data || typeof data.enabled !== 'boolean' || typeof data.time !== 'string' || !Array.isArray(data.recipient_ids)) throw new Error(`could not read the daily email settings: ${first.status} ${JSON.stringify(first.body).slice(0, 200)}`)
  saved = { enabled: data.enabled, time: data.time.slice(0, 5), recipient_ids: data.recipient_ids }
  for (const person of await leftoverViewers()) await admin$(`/admins/${person.id}`, { method: 'PATCH', body: { is_active: false } })
  // The suite checks "it is off": when someone switched it on, off for the run (put back at the end).
  if (saved.enabled) {
    const off = await admin$('/daily-summary', { method: 'PUT', body: { ...saved, enabled: false } })
    log(off.status === 200, `the daily email was on at the start: switched off for the run (PUT ${off.status}; put back at the end)`)
  }
  browser = await launch()
  await runChecks()
} catch (error) {
  log(false, `suite stopped early: ${error.message.split('\n')[0]}`)
} finally {
  await cleanup().catch((error) => log(false, `cleanup failed: ${error.message.split('\n')[0]}`))
  await browser?.close().catch(() => {})
  log(errors.length === 0, `no page errors ${JSON.stringify(errors)}`)
  report.done()
}

// ---------------------------------------------------------------- Checks
async function runChecks() {
  const axe = async (page, name) => {
    const violations = await axeViolations(page)
    log(violations.length === 0, `axe ${name}: ${violations.join(', ') || 'no violations'}`)
  }
  /** One part of the suite: a failure is reported and the next part still runs. */
  async function part(name, body) {
    try {
      await body()
    } catch (error) {
      log(false, `${name} stopped early: ${error.message.split('\n')[0]}`)
    }
  }
  async function adminPage(account = ADMIN_USER) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: true })
    context.setDefaultTimeout(15000)
    const page = watchErrors(await context.newPage(), errors)
    await adminSignIn(page, account)
    await page.getByRole('heading', { name: 'Overview' }).waitFor()
    return page
  }
  const fits = async (page, name) => {
    const size = page.viewportSize()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(300)
    const overflow = await sidewaysOverflow(page)
    log(overflow <= 0, `390px ${name}: no sideways scroll (${overflow}px)${overflow > 0 ? ` — sticks out: ${await overflowCulprits(page)}` : ''}`)
    await page.setViewportSize(size)
  }
  const settingsForm = (page) => page.getByRole('form', { name: 'Settings' })
  const sectionOf = (page, name) => page.locator('section').filter({ has: page.getByRole('heading', { name, level: 2, exact: true }) }).first()
  /** A request from the page, through the sign-in service (the admin's own cookies). */
  const fromPage = (page, path, init = {}) =>
    page.evaluate(
      async ([url, options]) => {
        const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } })
        return { status: response.status, body: await response.json().catch(() => null) }
      },
      [path, init],
    )

  const storeName = (await admin$('/settings')).body?.data?.general?.store_name ?? 'BuyNest'
  const ownerId = (await admin$('/me')).body?.data?.id ?? null
  log(Number.isInteger(ownerId), `the Owner's admin id from the API (${ownerId})`)

  let page = null
  // ---------- 1. Off, the preview, a test email ----------
  await part('off and preview', async () => {
    page = await adminPage()
    const reports = page.getByRole('navigation', { name: 'Admin' }).getByRole('list', { name: 'Reports' })
    const links = (await reports.getByRole('link').allInnerTexts()).map(squash)
    log(JSON.stringify(links) === JSON.stringify(['Sales and products', 'Money in', 'Cash on delivery', 'Courier payments', 'Daily email']), `the Reports menu ends with Daily email, after the money reports (${links.join(', ')})`)
    await reports.getByRole('link', { name: 'Daily email', exact: true }).click()
    await page.getByRole('heading', { name: 'Daily email', level: 1 }).waitFor()
    log(new URL(page.url()).pathname === '/admin/reports/daily-email', `the page is at /admin/reports/daily-email (${new URL(page.url()).pathname})`)
    const form = settingsForm(page)
    const toggle = form.getByRole('checkbox', { name: 'Send a daily summary email' })
    await toggle.waitFor()
    log(!(await toggle.isChecked()), 'it is off: "Send a daily summary email" is not ticked')
    const next = squash(await sectionOf(page, 'Next email').innerText())
    log(/Next email\s*Off$/.test(next), `Next email says "Off" (${next})`)

    const frame = page.locator(PREVIEW_FRAME)
    await frame.waitFor({ timeout: 20000 })
    const attrs = await frame.evaluate((element) => ({ sandbox: element.getAttribute('sandbox'), srcdoc: element.getAttribute('srcdoc') ?? '', title: element.getAttribute('title') }))
    log(attrs.sandbox === '' && attrs.srcdoc.length > 200, `the preview is an empty sandbox with the email in srcdoc ("${attrs.title}", ${attrs.srcdoc.length} characters)`)
    const day = await sectionOf(page, 'Preview').getByLabel('Figures for').inputValue()
    log(/^\d{4}-\d{2}-\d{2}$/.test(day), `the preview is for yesterday in the store time zone by default (${day})`)
    const subject = squash(await sectionOf(page, 'Preview').locator('.email-preview__subject').innerText())
    log(subject.includes(storeName) && /daily summary/.test(subject), `the subject names the store ("${subject}")`)
    // The email itself, as shown in the frame.
    const inside = squash(await page.frameLocator(PREVIEW_FRAME).locator('body').innerText().catch(() => ''))
    const shown = inside || squash(attrs.srcdoc.replace(/<[^>]+>/g, ' '))
    const missing = SECTIONS.filter((name) => !shown.includes(name))
    log(missing.length === 0 && shown.includes(storeName), `the preview shows the store name and the sections ${SECTIONS.join(', ')}${missing.length ? ` — missing: ${missing.join(', ')}` : ''}`)

    // Send me a test → the signed-in admin's own address only.
    const before = await latestMailId(ADMIN_USER.email)
    await page.getByRole('button', { name: 'Send me a test' }).click()
    const result = sectionOf(page, 'Preview').locator('.notice--success, [role="alert"] .form-error').first()
    await result.waitFor({ timeout: 20000 })
    const said = squash(await result.innerText())
    log(said === `Sent to ${ADMIN_USER.email}.`, `"Send me a test" says where it went ("${said}")`)
    const mail = await latestMail(ADMIN_USER.email, { after: before })
    log(
      Boolean(mail) && mail.subject.startsWith(`[Test] ${storeName} daily summary`) && mail.text.includes('Yesterday') && mail.text.includes('Cash with couriers'),
      `a "[Test] ${storeName} daily summary" email in the dev mailbox for ${ADMIN_USER.email}, with "Yesterday" and "Cash with couriers" ("${mail?.subject ?? 'none'}")`,
    )
  })

  // ---------- 2. On with nobody chosen, then the admin ticked and a time set ----------
  await part('settings', async () => {
    if (!page) throw new Error('no admin page')
    const form = settingsForm(page)
    const people = form.getByRole('group', { name: 'Send it to' })
    for (const box of await people.getByRole('checkbox').all()) if (await box.isChecked()) await box.uncheck()
    await form.getByRole('checkbox', { name: 'Send a daily summary email' }).check()
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    log(await visible(people.getByText(NOBODY), 5000), `switched on with nobody chosen: "${NOBODY}" beside the list`)
    // The same rule in the sign-in service and the API.
    const bff = await fromPage(page, '/api/admin/daily-summary', { method: 'PUT', body: JSON.stringify({ enabled: true, time: '08:00', recipientIds: [] }) })
    const direct = await admin$('/daily-summary', { method: 'PUT', body: { enabled: true, time: '08:00', recipient_ids: [] } })
    log(
      bff.status === 422 && bff.body?.errors?.recipientIds?.[0] === NOBODY && direct.status === 422 && direct.body?.errors?.recipient_ids?.[0] === NOBODY,
      `…and refused with the same words by the sign-in service (${bff.status} recipientIds) and the API (${direct.status} recipient_ids)`,
    )
    log((await dailySummary())?.enabled === false, 'nothing was saved: still off')

    const newestAudit = async () => Math.max(0, ...((await admin$('/audit?action=daily_summary.updated&per_page=20')).body?.data ?? []).filter((entry) => entry.action === 'daily_summary.updated').map((entry) => entry.id))
    const auditsBefore = await newestAudit()
    await people.getByRole('checkbox', { name: new RegExp(ADMIN_USER.email.replace(/[.@]/g, '\\$&')) }).check()
    await form.getByLabel('Time').fill('07:45')
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    log(await visible(form.getByText('Daily email settings saved.'), 10000), 'ticked the admin, set 07:45, Save: "Daily email settings saved."')
    const next = squash(await sectionOf(page, 'Next email').innerText())
    // The page shows the API's next_send in the store time zone. That is 07:45 unless 07:45 has already passed today
    // and yesterday's email hasn't gone: then it is a catch-up at the next 5-minute check (contract Q4), e.g. 08:10.
    const saved = await dailySummary()
    const at = saved?.next_send?.at ? new Date(saved.next_send.at) : null
    const clock = at && new Intl.DateTimeFormat('en-GB', { timeZone: saved.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
    const figures = saved?.next_send && new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(new Date(`${saved.next_send.report_date}T00:00:00Z`))
    log(
      Boolean(clock) && new RegExp(`^Next email (Today|Tomorrow|On \\d{1,2} \\w+) at ${clock} \\(${saved.timezone.replace(/[/+]/g, '\\$&')}\\), with the figures for ${figures}$`).test(next)
        && (clock === '07:45' || saved.next_send.report_date < new Intl.DateTimeFormat('en-CA', { timeZone: saved.timezone }).format(new Date())),
      `Next email names the time and the day, as the API plans it ("${next}"; API ${saved?.next_send?.at} for ${saved?.next_send?.report_date})`,
    )
    const after = await dailySummary()
    log(after?.enabled === true && after.time?.slice(0, 5) === '07:45' && after.recipient_ids?.includes(ownerId) && Boolean(after.next_send), `the API has it: on, 07:45, the Owner (${JSON.stringify({ enabled: after?.enabled, time: after?.time, recipient_ids: after?.recipient_ids, next_send: after?.next_send })})`)
    const auditsAfter = await newestAudit()
    log(auditsAfter > auditsBefore, `a new audit entry daily_summary.updated (newest id ${auditsBefore} → ${auditsAfter})`)
    log(await visible(page.getByRole('heading', { name: 'Recent emails', level: 2 })), 'the Recent emails section is there')
    await axe(page, 'Reports → Daily email')
    await fits(page, 'Reports → Daily email')
    await page.context().close()
    page = null
  })

  // ---------- 3. A Viewer: read-only ----------
  await part('viewer', async () => {
    const role = ((await admin$('/roles')).body?.data ?? []).find((item) => item.name === 'Viewer')
    if (!role) throw new Error('no Viewer role')
    const created = await admin$('/admins', { method: 'POST', body: { name: viewer.name, email: viewer.email, password: viewer.password, role_id: role.id } })
    made.viewerId = created.body?.data?.id ?? null
    log(created.status === 201 && Boolean(made.viewerId), `a Viewer admin (${viewer.email}, ${created.status})`)
    if (!made.viewerId) throw new Error('no Viewer admin')
    const view = await adminPage(viewer)
    await view.goto(`${BASE}/admin/reports/daily-email`, { waitUntil: 'networkidle' })
    await view.getByRole('heading', { name: 'Daily email', level: 1 }).waitFor()
    const form = settingsForm(view)
    const note = await visible(form.getByText(/Your role can see the daily email settings but not change them/), 10000)
    const disabled = await form.getByRole('checkbox', { name: 'Send a daily summary email' }).isDisabled()
    const saveButtons = await form.getByRole('button', { name: 'Save', exact: true }).count()
    log(note && disabled && saveButtons === 0, `the Viewer sees it read-only: the note, the switch disabled, no Save (${saveButtons})`)
    const refused = await fromPage(view, '/api/admin/daily-summary', { method: 'PUT', body: JSON.stringify({ enabled: false, time: '08:00', recipientIds: [] }) })
    log(refused.status === 403 && refused.body?.code === 'permission_denied' && refused.body?.permission === 'settings.edit', `the API refuses the Viewer's save: ${refused.status} ${refused.body?.code} (${refused.body?.permission})`)
    await view.context().close()
  })
}

// ---------------------------------------------------------------- Cleanup
async function cleanup() {
  if (!owner) return
  const problems = []
  const attempt = async (name, body) => {
    try {
      await body()
    } catch (error) {
      problems.push(`${name}: ${error.message.split('\n')[0]}`)
    }
  }
  await attempt('the Viewer', async () => {
    const ids = new Set([made.viewerId, ...(await leftoverViewers()).map((person) => person.id)].filter(Boolean))
    for (const id of ids) {
      const answer = await admin$(`/admins/${id}`, { method: 'PATCH', body: { is_active: false } })
      if (answer.status !== 200) throw new Error(`PATCH admins/${id} answered ${answer.status}`)
    }
  })
  await attempt('daily email settings', async () => {
    if (!saved) return
    const answer = await admin$('/daily-summary', { method: 'PUT', body: saved })
    if (answer.status !== 200) throw new Error(`PUT daily-summary answered ${answer.status} ${JSON.stringify(answer.body?.errors ?? answer.body?.message ?? '')}`)
  })
  const now = saved ? await dailySummary() : null
  const back = !saved || (now?.enabled === saved.enabled && now?.time?.slice(0, 5) === saved.time && sameIds(now?.recipient_ids, saved.recipient_ids))
  log(
    problems.length === 0 && back,
    `cleanup: the daily email settings as at the start (${JSON.stringify(saved)}), the Viewer deactivated${problems.length || !back ? ` — left: ${[...problems, `settings ${JSON.stringify({ enabled: now?.enabled, time: now?.time, recipient_ids: now?.recipient_ids })}`].join('; ')}` : ''}`,
  )
}
