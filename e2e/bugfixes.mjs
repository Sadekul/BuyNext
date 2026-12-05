// Phase 26 in a real browser: the serious bugs from the 2026-11-29 review (docs/backend/PHASE26_CONTRACT.md).
//
// Runs against the usual servers (the store on :5173, the API on :8000). Needs the BuyNest API (E2E_ACCOUNTS=laravel).
// Nothing reaches an outside service (cash on delivery needs no gateway; emails go to the dev mailbox).
//
// R5 (a product save put back the old stock number): as the Owner, a product's page is open with stock N; the stock is
// lowered to N−1 through the API (as a sale would); only the name is changed in the open form and saved → the request
// carries the name and no stock, and the API still has N−1; a second save (the name put back) sends only the name.
// R4 (Sales staff couldn't add products to a phone order): a throwaway admin with exactly the seeded Sales staff role
// signs in; Products isn't in its menu; Orders → Create order; finds a throwaway customer (with a Bangladesh address)
// and a product, adds it, cash on delivery, Place order → the order page; the API has the order (source admin, cod, by
// that admin). Through the sign-in service the role can read products (200) but not change one (403). The order is then
// cancelled.
// R11 (staff who manage staff could give themselves more power): a throwaway admin whose role has admins.manage (not
// Owner): editing its own role is refused in the dialog with "You can't change the permissions of your own role…"
// and the role is unchanged; adding a role with a permission it lacks is refused with "You can only give permissions
// you have yourself…" and no role is created.
// R1, R2 and R20 are covered by backend tests (the browser can't send renewals from many addresses or read the database).
//
//
// Phase 28 (docs/backend/PHASE28_CONTRACT.md), the last review bugs:
// R16 (Orders → Export CSV ignored the Delivery status filter): a delivery status that some orders have (and not all)
// is picked through the API; the Orders grid is filtered by it ("Delivery progress"), Export CSV is downloaded, and
// its order numbers are exactly the API's orders with that status.
// R19 ("Delivery zones" missing for view-only staff): a throwaway admin with the seeded Viewer role sees "Delivery
// zones" in the menu; the page opens read-only (no Add zone, no Edit buttons).
// R25 (the printed invoice showed a made-up US phone number): the store's support phone is set to a test number;
// Ava's printable invoice page shows it and no "555" number.
// R27 (gift card amounts capped at 10,000): a throwaway draft gift card product (never a real one, phase 31 R60) gets an
// 11,000 amount through the admin form (saved, the API has it); the product is deleted afterwards.
// R9, R10, R12, R18 and R23 are covered by unit and proxy tests (switching delivery methods off, an hour-old session,
// a host's headers, a session expiring mid-page and a malformed cookie can't be staged safely here).
//
// Phase 29 (docs/backend/PHASE29_CONTRACT.md), money and data-loss bugs:
// R48 ("Refund this return" told staff to pay back by hand when the provider refunds): the Owner places a throwaway
// bank transfer order for a guest, invoices, ships and delivers it through the API; tinker then records the payment as
// SSLCommerz would have (bKash; the one step that can't be made offline); a return of one item is approved and received.
// On the return page "Refund this return" opens the dialog, which says the refund goes back through SSLCommerz and not
// "return the money yourself". The dialog is cancelled: nothing is refunded and SSLCommerz is never called.
// R49 (a product CSV import put back the stock from when the file was exported): Import / Export → Download CSV with the
// product's name; meanwhile its stock goes down by 1 (as a sale would); a file with the exported sku and name and a
// changed stock cell is checked: the "Stock changes" table lists today → in the file, the note says it is ignored, and
// the stock is unchanged; with "Also update stock levels" ticked, the check and "Import now" set the file's stock.
// R64 ("change status" could record payments): a throwaway role with only View orders + Change status and its admin;
// on an unpaid throwaway order the page offers no Invoice and "mark paid" through the sign-in service answers 403.
// R41, R42, R43, R44 and R54 are covered by backend and admin tests (a risky SSLCommerz advance, the currency switch and
// Railway volumes can't be staged offline here).
//
// Phase 31 (docs/backend/PHASE31_CONTRACT.md), the last review bugs:
// R35 (the admin orders grid ignored "Closed (refunded)" and the payment filters): Orders → Status "Closed (refunded)" and
// Payment "On hold (risk check)" are picked in the grid; its "N matching orders" equals what the API counts for the same
// filter (and is fewer than all orders when some order doesn't match; zero is fine).
// R34 (Track order showed a cancelled order under a later "not found"): a throwaway unpaid guest order is found on Track
// order and cancelled there; a second search for an order that doesn't exist shows "not found" and no longer the cancelled order.
// R30 (dollar prices flashed in a taka store): after one visit the store keeps its currency in localStorage
// (buynest.storeLook.v1); that entry is changed to taka as a taka store would have left it, the store settings answer is held
// back for a moment, and the products page's first prices are in ৳; once the answer comes, the store's own currency wins.
// (The usual store is in dollars; taka.mjs's separate taka store has no way to hold the settings answer, so this suite checks with the stored setting.)
// R50 (a role with Delete but not Add and edit products was offered bulk Delete): a throwaway role with View products +
// Create and edit products (no Delete) and its admin: ticking a product shows the bulk bar, whose Action list has no Delete.
// Phase 31 makes: one unpaid guest order (cancelled by the check itself), a throwaway role "Bugfix status only edit …" and
// its admin (status.bugfix.edit.…). Put back in finally: the order cancelled, the product's stock as at the start, the admin
// deactivated and the role deleted; leftovers of an interrupted run are cleaned the same way first (the order by its guest).
//
// Put back (in finally, even on failure): the product's name and stock; the order cancelled; the throwaway customer
// deleted; the throwaway admins moved to the Viewer role and deactivated; the throwaway role deleted; (phase 28) the
// store's support phone and the gift card product's amounts as they were. Leftovers of an interrupted earlier run
// (admins, customers, roles, a renamed product, the test support phone) are cleaned the same way first. Left behind on
// purpose (like the other suites): the cancelled order, emails in the dev mailbox and the audit entries.
// Phase 29 puts back (in finally): the R48 order's payment fields (bank transfer again, so no fake SSLCommerz payment
// stays), its return closed, the R64 order cancelled, both products' stock as at the start, the R64 admin deactivated
// and its role deleted. Leftovers of an interrupted run (an order with the test payment reference, open returns and
// orders of the test guest, the R64 admin and role) are cleaned the same way first; an interrupted run's stock can't
// be known, so it isn't touched. Left on purpose: the delivered R48 order (with its invoice and closed return).
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ADMIN_USER, BASE, LARAVEL, LARAVEL_URL, SHOPPER, adminSignIn, axeViolations, forceSmsTestMode, launch, reporter, storefrontSignIn, visible, watchErrors } from './lib.mjs'

const report = reporter(
  'bugfixes: phases 26, 28 and 29 (product saves keep the stock, Sales staff phone orders, staff managers can’t raise their own power; CSV delivery filter, Delivery zones for viewers, the invoice phone, taka gift cards; provider refunds of returns, imports keep the stock, status-only roles can’t mark paid)',
)
const { log } = report
if (!LARAVEL) {
  console.log('(Skipped: needs the BuyNest API, E2E_ACCOUNTS=laravel)')
  report.done()
  process.exit(0)
}

const run = Date.now().toString(36)
const SALES_PREFIX = 'sales.bugfix.'
const MANAGER_PREFIX = 'staffmgr.bugfix.'
const CUSTOMER_PREFIX = 'phone.bugfix.'
const ROLE_PREFIX = 'Bugfix staff manager'
const GRANT_PREFIX = 'Bugfix grant'
const NAME_MARK = ' (bugfix '
const sales = { email: `${SALES_PREFIX}${run}@buynest.test`, password: 'SalesBugfix2026pass', name: 'Sami Sales' }
const manager = { email: `${MANAGER_PREFIX}${run}@buynest.test`, password: 'ManagerBugfix2026pass', name: 'Mona Manager' }
const customer = { first_name: 'Rafi', last_name: 'Bugfix', email: `${CUSTOMER_PREFIX}${run}@buynest.test`, phone: '+8801712345678' }
// Phase 28.
const VIEWER_PREFIX = 'viewer.bugfix.'
const viewer = { email: `${VIEWER_PREFIX}${run}@buynest.test`, password: 'ViewerBugfix2026pass', name: 'Vera Viewer' }
const TEST_PHONE = '+880 1700-280028' // the support phone R25 sets for a moment (a leftover is recognised by it)
const GIFT_CARD_TEST_AMOUNT = 11_000
const DELIVERY_STATUSES = ['booked', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'partly_delivered', 'on_hold', 'returned', 'cancelled', 'shipped']
const OWN_ROLE = /You can't change the permissions of your own role\. Ask an Owner\./
const NOT_YOURS = /You can only give permissions you have yourself/
// Phase 29.
const BACKEND = join(import.meta.dirname, '..', 'backend')
const REFUND_GUEST_PREFIX = 'refund.bugfix.'
const refundGuest = { first_name: 'Rumi', last_name: 'Bugfix', email: `${REFUND_GUEST_PREFIX}${run}@buynest.test` }
const STATUS_PREFIX = 'status.bugfix.'
const statusOnly = { email: `${STATUS_PREFIX}${run}@buynest.test`, password: 'StatusBugfix2026pass', name: 'Sara Status' }
const STATUS_ROLE_PREFIX = 'Bugfix status only'
// Phase 31.
const EDIT_ONLY_ROLE_PREFIX = `${STATUS_ROLE_PREFIX} edit`
const editOnly = { email: `${STATUS_PREFIX}edit.${run}@buynest.test`, password: 'EditBugfix2026pass', name: 'Edda Edit' }
const PROVIDER_MARK = 'E2E-BUGFIX-' // the payment reference tinker gives the R48 order (a leftover is recognised by it)
/** Phase 29: an order with the test SSLCommerz payment becomes the bank transfer order it was. */
const PUT_BACK_PAYMENT = `App\\Models\\Order::where('payment_reference', 'like', '${PROVIDER_MARK}%')->get()->each(fn ($o) => $o->forceFill(['payment_method' => 'bank_transfer', 'payment_provider' => null, 'payment_reference' => null, 'paid_at' => null, 'payment_details' => null])->save());`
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

const errors = []
let owner = null
let browser = null
let restoreSms = async () => {}
// product: { id, name, stock }; phase 28: viewerId, supportPhone ({ value } as it was), giftCard ({ id, amounts, min, max } as it was).
// Phase 29: orders (throwaway order numbers), returns, providerOrder (the R48 order with SSLCommerz fields), stock ([{ id, stock }] as at the start), statusRoleId, statusAdminId.
const made = {
  salesId: null, managerId: null, roleId: null, customerId: null, order: null, product: null, viewerId: null, supportPhone: null, giftCard: null, giftCardProductId: null,
  orders: [], returns: [], providerOrder: null, stock: [], statusRoleId: null, statusAdminId: null, editRoleId: null, editAdminId: null,
}
const admin$ = (path, options = {}) => api(`/api/admin/v1${path}`, { token: owner, ...options })
const listAll = async (path) => {
  const found = []
  for (let page = 1; page <= 20; page++) {
    const answer = await admin$(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
    found.push(...(answer.body?.data ?? []))
    if (!answer.body?.meta || page >= (answer.body.meta.last_page ?? 1)) break
  }
  return found
}
const rolesNow = async () => (await admin$('/roles')).body?.data ?? []

try {
  owner = (await api('/api/admin/v1/auth/login', { method: 'POST', body: { email: ADMIN_USER.email, password: ADMIN_USER.password } })).body?.data?.tokens?.access_token
  if (!owner) throw new Error('the demo Owner could not sign in to the API')
  await cleanLeftovers()
  restoreSms = await forceSmsTestMode() // phase 30 (R56): no real text from test orders
  browser = await launch()
  await runChecks()
  await runPhase28Checks()
  await runPhase29Checks()
  await runPhase31Checks()
} catch (error) {
  log(false, `suite stopped early: ${error.message.split('\n')[0]}`)
} finally {
  await cleanup().catch((error) => log(false, `cleanup failed: ${error.message.split('\n')[0]}`))
  await browser?.close().catch(() => {})
  await restoreSms().catch(() => {})
  log(errors.length === 0, `no page errors ${JSON.stringify(errors)}`)
  report.done()
}

// ---------------------------------------------------------------- Checks
async function runChecks() {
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
    await page.getByRole('navigation', { name: 'Admin' }).waitFor({ timeout: 20000 })
    return page
  }
  /** A request from the page, through the sign-in service (the admin's own cookies). */
  const fromPage = (page, path, init = {}) =>
    page.evaluate(
      async ([url, options]) => {
        const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } })
        return { status: response.status, body: await response.json().catch(() => null) }
      },
      [path, init],
    )
  const axe = async (page, name) => {
    const violations = await axeViolations(page)
    log(violations.length === 0, `axe ${name}: ${violations.join(', ') || 'no violations'}`)
  }

  // Products sold one at a time, without options: R5 changes one, R4 orders another.
  const eligible = (await listAll('/products?status=active')).filter(
    (item) => !item.has_variants && (item.type ?? 'simple') === 'simple' && (item.min_order_quantity ?? 1) <= 1 && item.stock_quantity >= 3 && !String(item.name).includes(NAME_MARK),
  )
  if (eligible.length < 2) throw new Error(`need 2 active simple products with stock ≥ 3 (found ${eligible.length})`)
  const forOrder = eligible.find((item) => item.id === 166) ?? eligible[0] // Tartan Dress, as in the customers suite
  const forEdit = eligible.find((item) => item.id !== forOrder.id)

  // ---------- R5: a name-only save keeps a stock number lowered meanwhile ----------
  await part('R5 product save', async () => {
    const before = (await admin$(`/products/${forEdit.id}`)).body?.data
    if (!before) throw new Error(`could not read product ${forEdit.id}`)
    made.product = { id: before.id, name: before.name, stock: before.stock_quantity }
    const page = await adminPage()
    await page.goto(`${BASE}/admin/products/${before.id}`, { waitUntil: 'networkidle' })
    const name = page.getByLabel('Name', { exact: true })
    await name.waitFor()
    log((await name.inputValue()) === before.name && Number(await page.getByLabel('Units in stock', { exact: true }).inputValue()) === before.stock_quantity, `the product form is open: "${before.name}", ${before.stock_quantity} in stock`)

    const sold = await admin$(`/products/${before.id}`, { method: 'PATCH', body: { stock_quantity: before.stock_quantity - 1 } })
    log(sold.status === 200 && sold.body?.data?.stock_quantity === before.stock_quantity - 1, `meanwhile a sale lowers the stock to ${before.stock_quantity - 1} (API PATCH ${sold.status})`)

    const save = async () => {
      const request = page.waitForRequest((item) => item.method() === 'PUT' && new URL(item.url()).pathname === `/api/admin/products/${before.id}`)
      const response = page.waitForResponse((item) => item.request().method() === 'PUT' && new URL(item.url()).pathname === `/api/admin/products/${before.id}`)
      await page.getByRole('button', { name: 'Save changes' }).click()
      const [sent, answer] = await Promise.all([request, response])
      return { body: sent.postDataJSON(), status: answer.status() }
    }
    const renamed = `${before.name}${NAME_MARK}${run})`
    await name.fill(renamed)
    const first = await save()
    log(first.status === 200 && JSON.stringify(first.body) === JSON.stringify({ title: renamed }), `only the name changed: the save sends only the name, no stock (${JSON.stringify(first.body)}, ${first.status})`)
    log(await visible(page.getByText('Changes saved.'), 10000), '"Changes saved."')
    let now = (await admin$(`/products/${before.id}`)).body?.data
    log(now?.name === renamed && now?.stock_quantity === before.stock_quantity - 1, `the API keeps the sale: stock ${now?.stock_quantity} (not ${before.stock_quantity}), name "${now?.name}"`)

    // The saved values are the form's new starting point: the second save sends only the next change.
    log(await page.getByRole('button', { name: 'Save changes' }).isDisabled(), 'after the save, nothing to save until something changes (Save changes disabled)')
    await name.fill(before.name)
    const second = await save()
    log(second.status === 200 && JSON.stringify(second.body) === JSON.stringify({ title: before.name }), `the second save sends only the name put back (${JSON.stringify(second.body)})`)
    now = (await admin$(`/products/${before.id}`)).body?.data
    log(now?.name === before.name && now?.stock_quantity === before.stock_quantity - 1, `the API: name back to "${now?.name}", stock still ${now?.stock_quantity}`)
    await page.context().close()
  })

  // ---------- R4: Sales staff place a phone order with a product ----------
  await part('R4 Sales staff phone order', async () => {
    const role = (await rolesNow()).find((item) => item.name === 'Sales staff')
    if (!role) throw new Error('no Sales staff role')
    const created = await admin$('/admins', { method: 'POST', body: { name: sales.name, email: sales.email, password: sales.password, role_id: role.id } })
    made.salesId = created.body?.data?.id ?? null
    log(created.status === 201 && Boolean(made.salesId), `a Sales staff admin (${sales.email}, ${created.status})`)
    if (!made.salesId) throw new Error('no Sales staff admin')

    // A throwaway customer with a Bangladesh address (Dhaka, Dhanmondi), so cash on delivery can be offered.
    const division = ((await api('/api/v1/places/bd/divisions')).body?.data ?? []).find((item) => item.name_en === 'Dhaka')
    const district = ((await api(`/api/v1/places/bd/districts?division=${division?.id}`)).body?.data ?? []).find((item) => item.name_en === 'Dhaka')
    const area = ((await api(`/api/v1/places/bd/areas?district=${district?.id}`)).body?.data ?? []).find((item) => item.name_en === 'Dhanmondi')
    if (!area) throw new Error('could not find Dhaka › Dhaka › Dhanmondi')
    const person = await admin$('/customers', { method: 'POST', body: customer })
    made.customerId = person.body?.data?.id ?? null
    const address = made.customerId
      ? await admin$(`/customers/${made.customerId}/addresses`, {
          method: 'POST',
          body: {
            first_name: customer.first_name, last_name: customer.last_name, phone: '01712345678', line1: 'House 7, Road 11', city: 'Dhaka', postal_code: area.postcodes?.[0] ?? '1209',
            country: 'Bangladesh', division_id: division.id, district_id: district.id, area_id: area.id, is_default_shipping: true, is_default_billing: true,
          },
        })
      : null
    log(person.status === 201 && address?.status === 201, `a throwaway customer with a Dhanmondi address (${customer.email}; ${person.status}, address ${address?.status} ${address?.status === 201 ? '' : JSON.stringify(address?.body?.errors ?? address?.body?.message ?? '')})`)
    if (!made.customerId) throw new Error('no customer')

    const page = await adminPage(sales)
    const nav = page.getByRole('navigation', { name: 'Admin' })
    log(!(await nav.getByRole('link', { name: 'Products', exact: true }).isVisible().catch(() => false)), 'Sales staff: Products is not in the menu (no products.view)')
    const read = await fromPage(page, `/api/admin/products?q=${encodeURIComponent(forOrder.name)}&status=active&limit=8`)
    const one = await fromPage(page, `/api/admin/products/${forOrder.id}`)
    log(read.status === 200 && (read.body?.products ?? []).some((item) => item.id === forOrder.id) && one.status === 200, `…but can look products up for an order: search ${read.status}, product ${one.status}`)
    const change = await fromPage(page, `/api/admin/products/${forOrder.id}`, { method: 'PUT', body: JSON.stringify({ title: forOrder.name }) })
    log(change.status === 403, `…and can't change a product (PUT ${change.status} ${change.body?.permission ?? ''})`)

    await page.goto(`${BASE}/admin/orders`, { waitUntil: 'networkidle' })
    await page.getByRole('link', { name: 'Create order' }).click()
    await page.waitForURL(/\/admin\/orders\/new/)
    const customerPanel = page.locator('section[aria-labelledby="co-customer"]')
    await customerPanel.getByLabel('Find a customer').fill(customer.email)
    await customerPanel.getByRole('button', { name: 'Search' }).click()
    await customerPanel.getByRole('button', { name: `Choose ${customer.first_name} ${customer.last_name}` }).click()
    const shippingPanel = page.locator('section[aria-labelledby="co-shipping"]')
    const line1 = shippingPanel.getByLabel('House, road, or village')
    let filled = ''
    for (let tries = 0; tries < 40 && filled !== 'House 7, Road 11'; tries++) {
      filled = await line1.inputValue({ timeout: 500 }).catch(() => '')
      if (filled !== 'House 7, Road 11') await page.waitForTimeout(250)
    }
    log(filled === 'House 7, Road 11', `the customer's Bangladesh address fills the shipping form ("${filled}")`)
    const itemsPanel = page.locator('section[aria-labelledby="co-items"]')
    await itemsPanel.getByLabel('Find a product').fill(forOrder.name)
    await itemsPanel.getByRole('button', { name: 'Search' }).click()
    const results = itemsPanel.getByRole('list', { name: 'Matching products' })
    log(await visible(results, 15000), `the product search answers for Sales staff ("${forOrder.name}")`)
    await results.getByRole('button', { name: `Add ${forOrder.name}`, exact: true }).first().click()
    log(await visible(itemsPanel.getByLabel(`Quantity of ${forOrder.name}`)), `"${forOrder.name}" is added to the order`)
    const payment = page.getByLabel('Payment method')
    await payment.locator('option[value="cod"]').waitFor({ state: 'attached', timeout: 15000 })
    await payment.selectOption('cod')
    const notify = page.getByLabel('Email the customer an order confirmation')
    if (await notify.isChecked()) await notify.uncheck()
    await page.getByLabel('Order note (optional)').fill(`Phase 26 phone order ${run}`)
    await page.waitForTimeout(800) // the live totals settle (400 ms) and the quote answers
    await axe(page, 'Create order as Sales staff')
    await page.getByRole('button', { name: 'Place order' }).click()
    await page.waitForURL(/\/admin\/orders\/BN-/, { timeout: 30000 }).catch(() => {})
    const number = new URL(page.url()).pathname.split('/').pop()
    if (/^BN-/.test(number)) made.order = number
    const alert = /^BN-/.test(number) ? '' : squash(await page.locator('[role="alert"]').first().innerText().catch(() => ''))
    log(/^BN-/.test(number) && (await visible(page.getByText(`Order ${number} placed`))), `Place order → the order page (${number}${alert ? `; said: ${alert}` : ''})`)
    if (made.order) {
      const order = (await admin$(`/orders/${made.order}`)).body?.data
      log(
        order?.source === 'admin' && order?.payment_method === 'cod' && order?.created_by_admin?.name === sales.name && (order?.items ?? []).some((item) => item.product_id === forOrder.id),
        `the API has it: source ${order?.source}, ${order?.payment_method}, by ${order?.created_by_admin?.name}, ${order?.items?.length} line(s)`,
      )
      const cancelled = await admin$('/orders/bulk', { method: 'POST', body: { numbers: [made.order], action: 'cancel', notify_customer: false } })
      const status = (await admin$(`/orders/${made.order}`)).body?.data?.status
      log(cancelled.status === 200 && status === 'cancelled', `the test order is cancelled (${cancelled.status}, ${status})`)
    }
    await page.context().close()
  })

  // ---------- R11: a staff manager can't raise its own power ----------
  await part('R11 staff manager', async () => {
    const roleName = `${ROLE_PREFIX} ${run}`
    const role = await admin$('/roles', { method: 'POST', body: { name: roleName, description: 'Phase 26 browser suite', permissions: ['admins.manage', 'orders.view'] } })
    made.roleId = role.body?.data?.id ?? null
    const person = made.roleId ? await admin$('/admins', { method: 'POST', body: { name: manager.name, email: manager.email, password: manager.password, role_id: made.roleId } }) : null
    made.managerId = person?.body?.data?.id ?? null
    log(role.status === 201 && person?.status === 201, `a non-Owner staff manager (role "${roleName}" with admins.manage and orders.view; ${role.status}, admin ${person?.status})`)
    if (!made.managerId) throw new Error('no staff manager')
    const permissionsBefore = [...(role.body.data.permissions ?? [])].sort()

    const page = await adminPage(manager)
    await page.goto(`${BASE}/admin/roles`, { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: `Edit ${roleName}` }).click()
    const own = page.getByRole('dialog', { name: `Edit ${roleName}` })
    await own.getByRole('checkbox', { checked: true }).first().waitFor()
    await own.getByRole('checkbox', { checked: true }).first().uncheck()
    await own.getByRole('button', { name: 'Save' }).click()
    const ownAlert = own.getByRole('alert').filter({ hasText: OWN_ROLE })
    log(await visible(ownAlert, 10000), `editing its own role is refused in the dialog ("${squash(await own.getByRole('alert').first().innerText().catch(() => ''))}")`)
    const after = (await rolesNow()).find((item) => item.id === made.roleId)
    log(JSON.stringify([...(after?.permissions ?? [])].sort()) === JSON.stringify(permissionsBefore), `the role is unchanged (${(after?.permissions ?? []).join(', ')})`)
    await own.getByRole('button', { name: 'Cancel' }).click()

    const grantName = `${GRANT_PREFIX} ${run}`
    await page.getByRole('button', { name: /Add role/ }).click()
    const add = page.getByRole('dialog', { name: 'Add a role' })
    await add.getByLabel('Name', { exact: true }).fill(grantName)
    await add.getByRole('checkbox', { name: 'Delete products' }).check()
    await add.getByRole('button', { name: 'Add role' }).click()
    const grantAlert = add.getByRole('alert').filter({ hasText: NOT_YOURS })
    log(await visible(grantAlert, 10000), `a role with a permission it lacks is refused ("${squash(await add.getByRole('alert').first().innerText().catch(() => ''))}")`)
    log(!(await rolesNow()).some((item) => item.name === grantName), 'no such role was created')
    await axe(page, 'Roles with the refusal')
    await page.context().close()
  })
}

// ---------------------------------------------------------------- Phase 28 checks
async function runPhase28Checks() {
  async function part(name, body) {
    try {
      await body()
    } catch (error) {
      log(false, `${name} stopped early: ${error.message.split('\n')[0]}`)
    }
  }
  async function adminPage(account = ADMIN_USER) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: true, acceptDownloads: true })
    context.setDefaultTimeout(15000)
    const page = watchErrors(await context.newPage(), errors)
    await adminSignIn(page, account)
    await page.getByRole('navigation', { name: 'Admin' }).waitFor({ timeout: 20000 })
    return page
  }
  const axe = async (page, name) => {
    const violations = await axeViolations(page)
    log(violations.length === 0, `axe ${name}: ${violations.join(', ') || 'no violations'}`)
  }
  const totalOf = async (query) => (await admin$(`/orders?${query}${query ? '&' : ''}per_page=1`)).body?.meta?.total ?? 0

  // ---------- R16: Orders → Export CSV keeps the Delivery status filter ----------
  await part('R16 orders CSV', async () => {
    const all = await totalOf('')
    let status = null
    let count = 0
    for (const candidate of DELIVERY_STATUSES) {
      const found = await totalOf(`delivery_status=${candidate}`)
      if (found > 0 && found < all && (status === null || found < count)) [status, count] = [candidate, found]
    }
    if (!status) {
      console.log(`(R16 skipped: no delivery status that some, but not all, of the ${all} orders have)`)
      return
    }
    const expected = (await listAll(`/orders?delivery_status=${status}`)).map((order) => order.number).sort()
    const page = await adminPage()
    await page.goto(`${BASE}/admin/orders`, { waitUntil: 'networkidle' })
    await page.getByLabel('Delivery progress').selectOption(status)
    await page.waitForURL((url) => url.searchParams.get('delivery') === status)
    await page.waitForLoadState('networkidle')
    const link = page.getByRole('link', { name: 'Export CSV' })
    const href = new URL(await link.getAttribute('href'), BASE)
    log(href.searchParams.get('delivery') === status, `Export CSV carries the filter (${href.pathname}${href.search})`)
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), link.click()])
    const path = await file.path()
    const text = path ? readFileSync(path, 'utf8').replace(/^\uFEFF/, '') : ''
    const numbers = text
      .split(/\r?\n/)
      .slice(1)
      .filter(Boolean)
      .map((line) => line.split(',')[0].replace(/^"|"$/g, ''))
      .sort()
    log(
      numbers.length === expected.length && numbers.every((number, index) => number === expected[index]) && numbers.length < all,
      `the CSV has only the ${count} order(s) with delivery status "${status}" (CSV ${numbers.length} rows, API ${expected.length}, all orders ${all})`,
    )
    await page.context().close()
  })

  // ---------- R19: Delivery zones for view-only staff ----------
  await part('R19 Delivery zones for viewers', async () => {
    const role = (await rolesNow()).find((item) => item.name === 'Viewer')
    if (!role) throw new Error('no Viewer role')
    const created = await admin$('/admins', { method: 'POST', body: { name: viewer.name, email: viewer.email, password: viewer.password, role_id: role.id } })
    made.viewerId = created.body?.data?.id ?? null
    log(created.status === 201 && Boolean(made.viewerId), `a view-only admin with the Viewer role (${viewer.email}, ${created.status})`)
    if (!made.viewerId) throw new Error('no viewer admin')
    const page = await adminPage(viewer)
    const entry = page.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'Delivery zones', exact: true })
    log(await visible(entry, 10000), '"Delivery zones" is in the Viewer’s menu')
    await entry.click()
    await page.waitForURL(/\/admin\/settings\/delivery-zones/)
    log(await visible(page.getByRole('heading', { name: 'Delivery zones', level: 1 })), 'the Delivery zones page opens for the Viewer')
    await page.waitForLoadState('networkidle')
    const addZone = await page.getByRole('button', { name: 'Add zone' }).count()
    const editButtons = await page.getByRole('button', { name: /^Edit / }).count()
    log(addZone === 0 && editButtons === 0, `read-only: no Add zone (${addZone}), no Edit buttons (${editButtons})`)
    await axe(page, 'Delivery zones for a Viewer')
    await page.context().close()
  })

  // ---------- R25: the printed invoice shows the store's own phone ----------
  await part('R25 invoice phone', async () => {
    const settings = (await admin$('/settings')).body?.data?.general
    if (!settings) throw new Error('could not read the store settings')
    // Ava's orders with an invoice (the documents and launch suites make them).
    let target = null
    for (const order of (await admin$(`/orders?search=${encodeURIComponent(SHOPPER.email)}&per_page=50`)).body?.data ?? []) {
      const detail = (await admin$(`/orders/${order.number}`)).body?.data
      const invoice = detail?.invoices?.[0]
      if (invoice && String(detail.email).toLowerCase() === SHOPPER.email) {
        target = { order: order.number, invoice: invoice.number }
        break
      }
    }
    if (!target) {
      console.log(`(R25 skipped: ${SHOPPER.email} has no invoiced order yet; the documents suite makes one)`)
      return
    }
    made.supportPhone = { value: settings.support_phone ?? null }
    const set = await admin$('/settings', { method: 'PATCH', body: { general: { support_phone: TEST_PHONE } } })
    log(set.status === 200, `the store's support phone is set to ${TEST_PHONE} for this check (${set.status})`)
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true })
    context.setDefaultTimeout(15000)
    const shop = watchErrors(await context.newPage(), errors)
    await storefrontSignIn(shop, SHOPPER)
    await shop.goto(`${BASE}/account/orders/${target.order}/invoices/${target.invoice}`, { waitUntil: 'networkidle' })
    await shop.getByRole('heading', { name: new RegExp(target.invoice) }).first().waitFor()
    const article = squash(await shop.locator('article.invoice').innerText())
    log(article.includes(TEST_PHONE) && !/555/.test(article), `the invoice ${target.invoice} shows the store's phone ${TEST_PHONE}, no made-up 555 number`)
    await context.close()
  })

  // ---------- R27: an 11,000 gift card amount through the admin form ----------
  await part('R27 gift card amount', async () => {
    // Always a throwaway draft gift card product (deleted in the clean-up): the test amount never touches a real product (R60).
    const created = await admin$('/products', {
      method: 'POST',
      body: { name: `Gift card${NAME_MARK}${run})`, category: 'home-decoration', price: 50, stock_quantity: 0, status: 'draft', type: 'gift_card', gift_card_amounts: [25, 50, 100] },
    })
    log(created.status === 201, `a throwaway draft gift card product made (#${created.body?.data?.id}, ${created.status})`)
    if (created.status !== 201) return
    const card = created.body.data
    made.giftCardProductId = card.id
    const before = (await admin$(`/products/${card.id}`)).body?.data
    const amounts = (before?.gift_card?.amounts ?? []).map(Number)
    const page = await adminPage()
    await page.goto(`${BASE}/admin/products/${card.id}`, { waitUntil: 'networkidle' })
    const field = page.getByLabel(/^Amount choices/)
    await field.waitFor()
    // 11,000 (a $100 card in taka); one more if the product already offers it (the save must change something).
    const testAmount = amounts.includes(GIFT_CARD_TEST_AMOUNT) ? GIFT_CARD_TEST_AMOUNT + 1 : GIFT_CARD_TEST_AMOUNT
    const next = [...new Set([...amounts, testAmount])].sort((a, b) => a - b).slice(-10)
    await field.fill(next.join(', '))
    const answer = page.waitForResponse((item) => item.request().method() === 'PUT' && new URL(item.url()).pathname === `/api/admin/products/${card.id}`)
    await page.getByRole('button', { name: 'Save changes' }).click()
    const status = (await answer).status()
    log(status === 200 && (await visible(page.getByText('Changes saved.'), 10000)), `the form saves amounts with ${testAmount.toLocaleString('en-US')} (PUT ${status})`)
    const saved = ((await admin$(`/products/${card.id}`)).body?.data?.gift_card?.amounts ?? []).map(Number)
    log(saved.includes(testAmount), `the API has the amounts ${saved.join(', ')}`)
    await page.context().close()
  })
}

// ---------------------------------------------------------------- Phase 31 checks
async function runPhase31Checks() {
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
    await page.getByRole('navigation', { name: 'Admin' }).waitFor({ timeout: 20000 })
    return page
  }
  const totalOf = async (query) => (await admin$(`/orders?${query}${query ? '&' : ''}per_page=1`)).body?.meta?.total ?? 0
  /** The grid's "N matching orders" / "N orders" line, once it shows `expected` (or what it shows at the end). */
  async function gridTotal(page, expected) {
    let shown = null
    for (let attempt = 0; attempt < 40; attempt++) {
      const text = await page.getByText(/^[\d,]+ (matching )?orders$/).first().innerText().catch(() => '')
      shown = text ? Number(text.replace(/[^\d]/g, '')) : null
      if (shown === expected) break
      await sleep(250)
    }
    return shown
  }

  // ---------- R35: the orders grid's Closed (refunded) and On hold filters ----------
  await part('R35 orders filters', async () => {
    const all = await totalOf('')
    const page = await adminPage()
    await page.goto(`${BASE}/admin/orders`, { waitUntil: 'networkidle' })
    log((await gridTotal(page, all)) === all, `the unfiltered grid shows all ${all} orders`)
    for (const [label, control, param, apiQuery] of [
      ['Closed (refunded)', 'Status', 'status', 'status=closed'],
      ['On hold (risk check)', 'Payment', 'paymentStatus', 'payment_status=review'],
    ]) {
      const expected = await totalOf(apiQuery)
      const filter = page.locator('label.toolbar__select').filter({ has: page.locator('span', { hasText: new RegExp(`^${control}$`) }) }).locator('select')
      await filter.selectOption({ label })
      await page.waitForURL((url) => url.searchParams.has(param))
      await page.waitForLoadState('networkidle')
      const shown = await gridTotal(page, expected)
      log(shown === expected && (expected < all || all === 0), `${control} "${label}" narrows the grid: ${shown} shown, the API counts ${expected} of ${all} orders`)
      await filter.selectOption({ index: 0 })
      await page.waitForURL((url) => !url.searchParams.has(param))
    }
    await page.context().close()
  })

  // Active simple products with stock (their stock is put back in the clean-up, whatever the orders do).
  const product = (await listAll('/products?status=active')).find(
    (item) => !item.has_variants && (item.type ?? 'simple') === 'simple' && (item.min_order_quantity ?? 1) <= 1 && item.stock_quantity >= 3 && !String(item.name).includes(NAME_MARK) && item.id !== made.product?.id,
  )

  // ---------- R34: Track order forgets a cancelled order when the next search finds nothing ----------
  await part('R34 track order', async () => {
    if (!product) throw new Error('need an active simple product with stock ≥ 3')
    const division = ((await api('/api/v1/places/bd/divisions')).body?.data ?? []).find((item) => item.name_en === 'Dhaka')
    const district = ((await api(`/api/v1/places/bd/districts?division=${division?.id}`)).body?.data ?? []).find((item) => item.name_en === 'Dhaka')
    const area = ((await api(`/api/v1/places/bd/areas?district=${district?.id}`)).body?.data ?? []).find((item) => item.name_en === 'Dhanmondi')
    if (!area) throw new Error('could not find Dhaka › Dhaka › Dhanmondi')
    if (!made.stock.some((item) => item.id === product.id)) made.stock.push({ id: product.id, stock: product.stock_quantity })
    const placed = await admin$('/orders', {
      method: 'POST',
      body: {
        guest: { email: refundGuest.email, phone: '01712345678', first_name: refundGuest.first_name, last_name: refundGuest.last_name },
        items: [{ product_id: product.id, quantity: 1 }],
        shipping_address: {
          first_name: refundGuest.first_name, last_name: refundGuest.last_name, phone: '01712345678', line1: 'House 9, Road 29', city: 'Dhaka', postal_code: area.postcodes?.[0] ?? '1209',
          country: 'Bangladesh', division_id: division.id, district_id: district.id, area_id: area.id,
        },
        same_as_shipping: true, shipping_method: 'standard', payment_method: 'bank_transfer', notify_customer: false, note: `Phase 31 browser suite ${run}`,
      },
    })
    const number = placed.body?.data?.number
    if (number) made.orders.push(number)
    log(Boolean(number), `a throwaway unpaid guest order (${number ?? JSON.stringify(placed.body?.errors ?? placed.body?.message ?? placed.status)})`)
    if (!number) return
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true })
    context.setDefaultTimeout(15000)
    const guest = watchErrors(await context.newPage(), errors)
    const find = async (orderNumber) => {
      await guest.getByLabel('Order number').fill(orderNumber)
      await guest.getByLabel('Email').fill(refundGuest.email)
      await guest.getByRole('button', { name: 'Find my order' }).click()
    }
    await guest.goto(`${BASE}/track-order`, { waitUntil: 'networkidle' })
    await find(number)
    await guest.getByRole('heading', { name: `Order ${number}` }).waitFor()
    await guest.getByRole('button', { name: 'Cancel order' }).click()
    await guest.getByRole('dialog').getByRole('button', { name: 'Yes, cancel it' }).click()
    log(await visible(guest.getByText(`Order ${number} was cancelled.`)), `${number} is found on Track order and cancelled there`)
    await find('BN-999999')
    const notFound = guest.getByRole('alert').filter({ hasText: /./ })
    log(await visible(notFound), `a search for an order that doesn't exist shows a message ("${squash(await notFound.first().innerText().catch(() => '')).slice(0, 60)}")`)
    await sleep(500)
    log((await guest.getByRole('heading', { name: `Order ${number}` }).count()) === 0 && (await guest.getByText(`Order ${number} was cancelled.`).count()) === 0, `the earlier cancelled order ${number} is no longer shown under it`)
    await context.close()
  })

  // ---------- R30: a taka store's first paint is in taka, not dollars ----------
  await part('R30 first paint currency', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true })
    context.setDefaultTimeout(20000)
    const page = watchErrors(await context.newPage(), errors)
    await page.goto(`${BASE}/products`, { waitUntil: 'networkidle' })
    // The entry the visit left (frontend/src/constants/storageKeys.js: storeLook), holding the store's currency.
    const found = await page.evaluate((key) => {
      const value = localStorage.getItem(key)
      return value && /"USD"/.test(value) && /"\$"/.test(value) ? { key, value } : null
    }, 'buynest.storeLook.v1')
    log(found !== null, `one visit leaves the store's currency in localStorage (${found ? found.key : 'nothing found'})`)
    if (!found) return
    // As a taka store would have left it.
    const taka = found.value.replace(/"USD"/g, '"BDT"').replace(/"\$"/g, '"৳"')
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [found.key, taka])
    // Hold the settings answer back, so what shows first is what the page remembered.
    let release = () => {}
    const held = new Promise((resolve) => (release = resolve))
    await page.route('**/api/catalog/store*', async (route) => {
      await held
      await route.continue().catch(() => {})
    })
    await page.goto(`${BASE}/products`, { waitUntil: 'domcontentloaded' })
    let firstPaint = false
    for (let attempt = 0; attempt < 60 && !firstPaint; attempt++) {
      const text = await page.locator('body').innerText().catch(() => '')
      firstPaint = /৳\s?\d/.test(text) && !/\$\s?\d/.test(text)
      if (!firstPaint) await sleep(250)
    }
    log(firstPaint, 'with the settings answer still held back, the prices are already in ৳ (no $ prices)')
    release()
    await page.waitForLoadState('networkidle')
    let own = false
    for (let attempt = 0; attempt < 40 && !own; attempt++) {
      own = /\$\s?\d/.test(await page.locator('body').innerText().catch(() => ''))
      if (!own) await sleep(250)
    }
    log(own, "then the store's own currency from the settings answer wins ($ again)")
    await context.close()
  })

  // ---------- R50: no bulk Delete without Create and edit products ----------
  await part('R50 bulk bar', async () => {
    const role = await admin$('/roles', { method: 'POST', body: { name: `${EDIT_ONLY_ROLE_PREFIX} ${run}`, description: 'Phase 31 browser suite', permissions: ['products.view', 'products.edit'] } })
    made.editRoleId = role.body?.data?.id ?? null
    const person = made.editRoleId ? await admin$('/admins', { method: 'POST', body: { name: editOnly.name, email: editOnly.email, password: editOnly.password, role_id: made.editRoleId } }) : null
    made.editAdminId = person?.body?.data?.id ?? null
    log(role.status === 201 && person?.status === 201, `a throwaway role with View products + Create and edit products (no Delete), and its admin (${role.status}, ${person?.status})`)
    if (!made.editAdminId) return
    const page = await adminPage(editOnly)
    await page.goto(`${BASE}/admin/products`, { waitUntil: 'networkidle' })
    await page.getByRole('checkbox', { name: /^Select (?!all)/ }).first().check()
    // The select sits inside its label, so its name is "Action Choose…": found by the label's own text.
    const actionSelect = page.locator('form.bulk-bar label.toolbar__select').filter({ has: page.locator('span', { hasText: /^Action$/ }) }).locator('select')
    await actionSelect.waitFor()
    const options = await actionSelect.locator('option').allInnerTexts()
    log(options.some((option) => /Enable/.test(option)) && !options.includes('Delete'), `the bulk bar offers ${options.filter(Boolean).length} actions and no Delete (${options.filter(Boolean).join(' / ')})`)
    await page.context().close()
  })
}

// ---------------------------------------------------------------- Phase 29 checks
async function runPhase29Checks() {
  async function part(name, body) {
    try {
      await body()
    } catch (error) {
      log(false, `${name} stopped early: ${error.message.split('\n')[0]}`)
    }
  }
  async function adminPage(account = ADMIN_USER) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: true, acceptDownloads: true })
    context.setDefaultTimeout(15000)
    const page = watchErrors(await context.newPage(), errors)
    await adminSignIn(page, account)
    await page.getByRole('navigation', { name: 'Admin' }).waitFor({ timeout: 20000 })
    return page
  }
  const fromPage = (page, path, init = {}) =>
    page.evaluate(
      async ([url, options]) => {
        const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } })
        return { status: response.status, body: await response.json().catch(() => null) }
      },
      [path, init],
    )
  const axe = async (page, name) => {
    const violations = await axeViolations(page)
    log(violations.length === 0, `axe ${name}: ${violations.join(', ') || 'no violations'}`)
  }
  const remember = (product) => {
    if (!made.stock.some((item) => item.id === product.id)) made.stock.push({ id: product.id, stock: product.stock_quantity })
  }

  // Active simple products with stock, whose name a CSV keeps as it is (no formula-looking first letter).
  const eligible = (await listAll('/products?status=active')).filter(
    (item) => !item.has_variants && (item.type ?? 'simple') === 'simple' && (item.min_order_quantity ?? 1) <= 1 && item.stock_quantity >= 3 && !String(item.name).includes(NAME_MARK) && !/^[=+\-@]/.test(String(item.name)) && item.sku &&
      item.id !== made.product?.id, // phase 26's R5 product: its own clean-up puts its stock back
  )
  if (eligible.length < 2) throw new Error(`need 2 active simple products with stock ≥ 3 (found ${eligible.length})`)
  const [forOrders, forImport] = eligible

  /** A throwaway guest order placed by the Owner (bank transfer: no gateway), with a Dhanmondi address. */
  async function guestOrder(product) {
    const division = ((await api('/api/v1/places/bd/divisions')).body?.data ?? []).find((item) => item.name_en === 'Dhaka')
    const district = ((await api(`/api/v1/places/bd/districts?division=${division?.id}`)).body?.data ?? []).find((item) => item.name_en === 'Dhaka')
    const area = ((await api(`/api/v1/places/bd/areas?district=${district?.id}`)).body?.data ?? []).find((item) => item.name_en === 'Dhanmondi')
    if (!area) throw new Error('could not find Dhaka › Dhaka › Dhanmondi')
    remember(product)
    const placed = await admin$('/orders', {
      method: 'POST',
      body: {
        guest: { email: refundGuest.email, phone: '01712345678', first_name: refundGuest.first_name, last_name: refundGuest.last_name },
        items: [{ product_id: product.id, quantity: 1 }],
        shipping_address: {
          first_name: refundGuest.first_name, last_name: refundGuest.last_name, phone: '01712345678', line1: 'House 9, Road 29', city: 'Dhaka', postal_code: area.postcodes?.[0] ?? '1209',
          country: 'Bangladesh', division_id: division.id, district_id: district.id, area_id: area.id,
        },
        same_as_shipping: true, shipping_method: 'standard', payment_method: 'bank_transfer', notify_customer: false, note: `Phase 29 browser suite ${run}`,
      },
    })
    const number = placed.body?.data?.number ?? null
    if (number) made.orders.push(number)
    return { number, status: placed.status, problem: number ? '' : JSON.stringify(placed.body?.errors ?? placed.body?.message ?? '') }
  }

  // ---------- R48: "Refund this return" on an order a provider (SSLCommerz) was paid through ----------
  await part('R48 refund wording', async () => {
    const order = await guestOrder(forOrders)
    log(Boolean(order.number), `a throwaway bank transfer order for a guest (${order.number ?? order.problem}, ${order.status})`)
    if (!order.number) return
    const invoiced = await admin$(`/orders/${order.number}/invoices`, { method: 'POST', body: { notify_customer: false } })
    const shipped = await admin$(`/orders/${order.number}/shipments`, { method: 'POST', body: { carrier: 'other', notify_customer: false } })
    const delivered = await admin$(`/orders/${order.number}`, { method: 'PATCH', body: { status: 'delivered', notify_customer: false } })
    log([invoiced.status, shipped.status, delivered.status].every((status) => status === 200 || status === 201), `invoiced, shipped and delivered (${invoiced.status}, ${shipped.status}, ${delivered.status})`)
    // The one step the browser can't make offline: the payment as SSLCommerz would have recorded it (bKash). Put back in the clean-up.
    tinker(
      `$o = App\\Models\\Order::where('number', '${order.number}')->firstOrFail(); $o->forceFill(['payment_method' => 'sslcommerz', 'payment_provider' => 'sslcommerz', 'payment_reference' => '${PROVIDER_MARK}${run}', 'paid_at' => now(),` +
        ` 'payment_details' => ['tran_id' => '${PROVIDER_MARK}${run}', 'bank_tran_id' => '${PROVIDER_MARK}${run}', 'card_type' => 'BKASH-BKash']])->save();`,
    )
    made.providerOrder = order.number
    const lines = (await admin$(`/orders/${order.number}/refundable`)).body?.data?.items ?? []
    const line = lines[0]
    const opened = line ? await admin$(`/orders/${order.number}/returns`, { method: 'POST', body: { items: [{ order_item_id: line.order_item_id, quantity: 1 }], reason: 'Damaged', notify_customer: false } }) : null
    const rma = opened?.body?.data
    if (rma?.number) made.returns.push(rma.number)
    const approved = rma ? await admin$(`/returns/${rma.number}`, { method: 'PATCH', body: { status: 'approved', notify_customer: false } }) : null
    const received = rma
      ? await admin$(`/returns/${rma.number}`, { method: 'PATCH', body: { status: 'received', items: rma.items.map((item) => ({ return_item_id: item.id, condition: 'unopened' })), restock: false, notify_customer: false } })
      : null
    log(received?.status === 200, `a return of 1 × "${forOrders.name}", approved and received (${rma?.number ?? JSON.stringify(opened?.body?.errors ?? opened?.body?.message ?? '')}; ${opened?.status}, ${approved?.status}, ${received?.status})`)
    if (received?.status !== 200) return

    const page = await adminPage()
    await page.goto(`${BASE}/admin/returns/${rma.number}`, { waitUntil: 'networkidle' })
    const button = page.getByRole('button', { name: 'Refund this return' })
    log(await visible(button, 20000), '"Refund this return" is offered once the order is loaded')
    await button.click()
    const dialog = page.getByRole('dialog', { name: `Refund return ${rma.number}` })
    await dialog.getByRole('button', { name: /^Refund / }).waitFor({ timeout: 20000 })
    const text = squash(await dialog.innerText())
    log(/goes back through SSLCommerz/.test(text) && !/return the money yourself/i.test(text), `the dialog says SSLCommerz refunds it, not "return the money yourself" ("${text.slice(0, 160)}…")`)
    await axe(page, 'Refund this return (SSLCommerz order)')
    // Nothing is refunded: SSLCommerz is never called.
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await page.context().close()
  })

  // ---------- R49: an import keeps today's stock unless "Also update stock levels" is ticked ----------
  await part('R49 import stock', async () => {
    const before = (await admin$(`/products/${forImport.id}`)).body?.data
    if (!before) throw new Error(`could not read product ${forImport.id}`)
    remember(before)
    const page = await adminPage()
    await page.goto(`${BASE}/admin/import-export`, { waitUntil: 'networkidle' })
    const exportPanel = page.locator('section[aria-labelledby="export-title"]')
    await exportPanel.getByLabel('Search', { exact: true }).fill(before.name)
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), exportPanel.getByRole('link', { name: /Download CSV/ }).click()])
    const path = await file.path()
    const rows = parseCsv(path ? readFileSync(path, 'utf8').replace(/^﻿/, '') : '')
    const header = rows[0] ?? []
    const at = (column) => header.indexOf(column)
    const row = rows.slice(1).find((cells) => cells[at('sku')] === before.sku)
    log(Boolean(row) && Number(row?.[at('stock_quantity')]) === before.stock_quantity, `the export has "${before.name}" (${before.sku}) with stock ${row?.[at('stock_quantity')]}`)
    if (!row) return

    // Meanwhile a sale lowers the stock; the file still has the morning's number, and someone typed a new one in it.
    const today = before.stock_quantity - 1
    const sold = await admin$(`/products/${before.id}`, { method: 'PATCH', body: { stock_quantity: today } })
    const inFile = before.stock_quantity + 5
    log(sold.status === 200, `meanwhile the stock goes down to ${today} (PATCH ${sold.status}); the file's cell is changed to ${inFile}`)
    // Only the columns needed: sku and name as exported, and the changed stock cell.
    const csv = toCsv([['sku', 'name', 'stock_quantity'], [row[at('sku')], row[at('name')], String(inFile)]])
    const upload = () => page.getByLabel('CSV file').setInputFiles({ name: `stock-${run}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') })

    const box = page.getByRole('checkbox', { name: 'Also update stock levels' })
    log(!(await box.isChecked()), '"Also update stock levels" is off by default')
    await upload()
    await page.getByRole('button', { name: /Check file/ }).click()
    const table = page.getByRole('table', { name: /Stock changes/ })
    log(await visible(table, 20000), 'the check lists the stock changes')
    const cells = squash(await table.innerText().catch(() => ''))
    const count = (value) => value.toLocaleString('en-US')
    log(cells.includes(before.sku) && cells.includes(count(today)) && cells.includes(count(inFile)), `…with ${before.sku}: today ${today} → in the file ${inFile} ("${cells.slice(0, 160)}")`)
    log(await visible(page.getByText(/Stock in the file is ignored unless you tick/)), '…and says the stock in the file is ignored unless the box is ticked')
    let now = (await admin$(`/products/${before.id}`)).body?.data?.stock_quantity
    log(now === today && !(await page.getByRole('button', { name: /Import now/ }).isVisible().catch(() => false)), `nothing else changes, so nothing to import; the stock stays ${now}`)
    await axe(page, 'Import check with stock changes')

    await box.check()
    await page.getByRole('button', { name: /Check file/ }).click()
    log(await visible(page.getByText(/will be set from the file/), 20000), 'with the box ticked the check says the stock will be set from the file')
    await page.getByRole('button', { name: /Import now/ }).click()
    log(await visible(page.getByText(/Import finished\./), 20000), '"Import finished."')
    now = (await admin$(`/products/${before.id}`)).body?.data?.stock_quantity
    log(now === inFile, `the API has the file's stock now (${now})`)
    await page.context().close()
  })

  // ---------- R64: "Change status" alone can't mark an order paid ----------
  await part('R64 mark paid needs Create invoices', async () => {
    const roleName = `${STATUS_ROLE_PREFIX} ${run}`
    const role = await admin$('/roles', { method: 'POST', body: { name: roleName, description: 'Phase 29 browser suite', permissions: ['orders.view', 'orders.edit'] } })
    made.statusRoleId = role.body?.data?.id ?? null
    const person = made.statusRoleId ? await admin$('/admins', { method: 'POST', body: { name: statusOnly.name, email: statusOnly.email, password: statusOnly.password, role_id: made.statusRoleId } }) : null
    made.statusAdminId = person?.body?.data?.id ?? null
    log(role.status === 201 && person?.status === 201, `a throwaway role with only View orders + Change status, and its admin (${role.status}, ${person?.status})`)
    if (!made.statusAdminId) return
    const order = await guestOrder(forOrders)
    log(Boolean(order.number), `an unpaid throwaway order (${order.number ?? order.problem})`)
    if (!order.number) return

    const page = await adminPage(statusOnly)
    await page.goto(`${BASE}/admin/orders/${order.number}`, { waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: `Order ${order.number}` }).waitFor()
    log((await page.getByRole('button', { name: 'Invoice', exact: true }).count()) === 0, 'the order page offers no Invoice to this role')
    const refused = await fromPage(page, `/api/admin/orders/${order.number}`, { method: 'PATCH', body: JSON.stringify({ paymentStatus: 'paid', notifyCustomer: false }) })
    log(refused.status === 403, `"mark paid" through the sign-in service is refused (${refused.status} ${refused.body?.permission ?? refused.body?.message ?? ''})`)
    const after = (await admin$(`/orders/${order.number}`)).body?.data
    log(after?.payment_status === 'unpaid' && (after?.invoices ?? []).length === 0, `the order is still unpaid, without an invoice (${after?.payment_status})`)
    await page.context().close()
  })
}

/** A small CSV reader (quotes, doubled quotes, commas and line breaks inside quotes). */
function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"'
        index++
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += char
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell])
  return rows
}
/** Rows → CSV text, every cell quoted. */
function toCsv(rows) {
  return `${rows.map((cells) => cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n')}\n`
}

// ---------------------------------------------------------------- Cleanup
/** Runs PHP in the backend (local development only): the R48 payment fields, which no endpoint sets. */
function tinker(code) {
  const result = spawnSync('php', ['artisan', 'tinker', `--execute=${code}`], { cwd: BACKEND, encoding: 'utf8', timeout: 60_000 })
  if (result.status !== 0) throw new Error(`tinker failed: ${(result.stderr || result.stdout).trim().slice(0, 200)}`)
  return result.stdout.trim()
}
/** Phase 29: closes a test return that is still open (a received one is closed, not refunded). */
async function closeReturn(number) {
  const status = (await admin$(`/returns/${number}`)).body?.data?.status
  if (!status || ['closed', 'refunded', 'rejected'].includes(status)) return
  if (status === 'requested') await admin$(`/returns/${number}`, { method: 'PATCH', body: { status: 'rejected', admin_note: 'Phase 29 browser suite clean-up', notify_customer: false } })
  else await admin$(`/returns/${number}`, { method: 'PATCH', body: { status: 'closed', notify_customer: false } })
}
/** Moves an admin to the Viewer role (so a throwaway role can go) and deactivates it. */
async function retireAdmin(id) {
  const viewer = (await rolesNow()).find((item) => item.name === 'Viewer')
  const answer = await admin$(`/admins/${id}`, { method: 'PATCH', body: { ...(viewer && { role_id: viewer.id }), is_active: false } })
  if (answer.status !== 200) throw new Error(`PATCH admins/${id} answered ${answer.status}`)
}
/** Cancels a customer's orders that are still open, then deletes the customer. */
async function removeCustomer(person) {
  for (const order of (await admin$(`/orders?search=${encodeURIComponent(person.email)}&per_page=50`)).body?.data ?? []) {
    if (!['cancelled', 'refunded', 'closed', 'delivered'].includes(order.status)) await admin$('/orders/bulk', { method: 'POST', body: { numbers: [order.number], action: 'cancel', notify_customer: false } })
  }
  const answer = await admin$(`/customers/${person.id}`, { method: 'DELETE' })
  if (![200, 204, 404].includes(answer.status)) throw new Error(`DELETE customers/${person.id} answered ${answer.status} ${answer.body?.message ?? ''}`)
}
function ours(person, prefixes) {
  return prefixes.some((prefix) => (person.email ?? '').startsWith(prefix))
}

/** What an interrupted earlier run left: throwaway admins, customers, roles, a renamed product. */
async function cleanLeftovers() {
  for (const person of await listAll('/admins')) if (ours(person, [SALES_PREFIX, MANAGER_PREFIX]) && (person.is_active !== false || person.role?.name?.startsWith(ROLE_PREFIX))) await retireAdmin(person.id)
  for (const person of await listAll(`/customers?search=${encodeURIComponent(CUSTOMER_PREFIX)}`)) if (ours(person, [CUSTOMER_PREFIX])) await removeCustomer(person)
  for (const role of await rolesNow()) if (role.name.startsWith(ROLE_PREFIX) || role.name.startsWith(GRANT_PREFIX)) await admin$(`/roles/${role.id}`, { method: 'DELETE' })
  for (const product of await listAll(`/products?search=${encodeURIComponent(NAME_MARK.trim())}`)) {
    // Phase 28: a throwaway gift card product an interrupted run made is deleted, not renamed.
    if (String(product.name).startsWith(`Gift card${NAME_MARK}`) && product.type === 'gift_card') {
      await admin$(`/products/${product.id}`, { method: 'DELETE' })
      continue
    }
    const at = String(product.name).indexOf(NAME_MARK)
    if (at > 0) await admin$(`/products/${product.id}`, { method: 'PATCH', body: { name: product.name.slice(0, at) } })
  }
  // R60: the test gift card amounts (11,000 / 11,001) on any gift card product, even a real one (an older run's save).
  for (const product of await listAll('/products?type=gift_card')) {
    if (product.type !== 'gift_card' || String(product.name).startsWith(`Gift card${NAME_MARK}`)) continue
    const amounts = ((await admin$(`/products/${product.id}`)).body?.data?.gift_card?.amounts ?? []).map(Number)
    const kept = amounts.filter((amount) => amount !== GIFT_CARD_TEST_AMOUNT && amount !== GIFT_CARD_TEST_AMOUNT + 1)
    if (kept.length > 0 && kept.length !== amounts.length) await admin$(`/products/${product.id}`, { method: 'PATCH', body: { gift_card_amounts: kept } })
  }
  // Phase 28: a throwaway viewer, and the test support phone (an interrupted run can't know the old one: emptied).
  for (const person of await listAll('/admins')) if (ours(person, [VIEWER_PREFIX]) && person.is_active !== false) await retireAdmin(person.id)
  if ((await admin$('/settings')).body?.data?.general?.support_phone === TEST_PHONE) await admin$('/settings', { method: 'PATCH', body: { general: { support_phone: null } } })
  // Phase 29: the test SSLCommerz payment, the test guest's open returns and orders, the status-only admin and role.
  tinker(PUT_BACK_PAYMENT)
  for (const rma of (await admin$(`/returns?search=${encodeURIComponent(REFUND_GUEST_PREFIX)}&per_page=100`)).body?.data ?? []) await closeReturn(rma.number)
  for (const order of (await admin$(`/orders?search=${encodeURIComponent(REFUND_GUEST_PREFIX)}&per_page=100`)).body?.data ?? []) {
    if (order.status === 'pending_payment') await admin$('/orders/bulk', { method: 'POST', body: { numbers: [order.number], action: 'cancel', notify_customer: false } })
  }
  for (const person of await listAll('/admins')) if (ours(person, [STATUS_PREFIX]) && (person.is_active !== false || person.role?.name?.startsWith(STATUS_ROLE_PREFIX))) await retireAdmin(person.id)
  for (const role of await rolesNow()) if (role.name.startsWith(STATUS_ROLE_PREFIX)) await admin$(`/roles/${role.id}`, { method: 'DELETE' })
  // Phase 31 (the edit-only admin has the STATUS_PREFIX e-mail and its role the STATUS_ROLE_PREFIX name: cleaned above; its orders are the test guest's: cleaned in phase 29's part).
}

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
  await attempt('the product', async () => {
    if (!made.product) return
    const answer = await admin$(`/products/${made.product.id}`, { method: 'PATCH', body: { name: made.product.name, stock_quantity: made.product.stock } })
    if (answer.status !== 200) throw new Error(`PATCH products/${made.product.id} answered ${answer.status}`)
  })
  await attempt('the order', async () => {
    if (!made.order) return
    const status = (await admin$(`/orders/${made.order}`)).body?.data?.status
    if (status !== 'cancelled') await admin$('/orders/bulk', { method: 'POST', body: { numbers: [made.order], action: 'cancel', notify_customer: false } })
  })
  await attempt('the customer', async () => {
    if (made.customerId) await removeCustomer({ id: made.customerId, email: customer.email })
  })
  await attempt('the admins', async () => {
    for (const id of [made.salesId, made.managerId, made.viewerId].filter(Boolean)) await retireAdmin(id)
  })
  // Phase 28.
  await attempt('the support phone', async () => {
    if (!made.supportPhone) return
    const answer = await admin$('/settings', { method: 'PATCH', body: { general: { support_phone: made.supportPhone.value } } })
    if (answer.status !== 200) throw new Error(`PATCH settings answered ${answer.status}`)
  })
  await attempt('the throwaway gift card product', async () => {
    if (!made.giftCardProductId) return
    const answer = await admin$(`/products/${made.giftCardProductId}`, { method: 'DELETE' })
    if (![200, 204, 404].includes(answer.status)) throw new Error(`DELETE products/${made.giftCardProductId} answered ${answer.status}`)
    made.giftCard = null // nothing to put back: the product is gone
  })
  await attempt('the gift card amounts', async () => {
    if (!made.giftCard) return
    const { id, amounts, min, max } = made.giftCard
    const answer = await admin$(`/products/${id}`, { method: 'PATCH', body: { gift_card_amounts: amounts, gift_card_min_amount: min, gift_card_max_amount: max } })
    if (answer.status !== 200) throw new Error(`PATCH products/${id} answered ${answer.status} ${JSON.stringify(answer.body?.errors ?? answer.body?.message ?? '')}`)
  })
  // Phase 29.
  await attempt('the SSLCommerz test payment', async () => {
    if (made.providerOrder) tinker(PUT_BACK_PAYMENT)
  })
  await attempt('the returns', async () => {
    for (const number of made.returns) await closeReturn(number)
  })
  await attempt('the phase 29 orders', async () => {
    for (const number of made.orders) {
      const status = (await admin$(`/orders/${number}`)).body?.data?.status
      if (status === 'pending_payment' || status === 'processing') await admin$('/orders/bulk', { method: 'POST', body: { numbers: [number], action: 'cancel', notify_customer: false } })
    }
  })
  await attempt('the stock', async () => {
    for (const { id, stock } of made.stock) {
      const answer = await admin$(`/products/${id}`, { method: 'PATCH', body: { stock_quantity: stock } })
      if (answer.status !== 200) throw new Error(`PATCH products/${id} answered ${answer.status}`)
    }
  })
  await attempt('the status-only admin and role', async () => {
    if (made.statusAdminId) await retireAdmin(made.statusAdminId)
    if (!made.statusRoleId) return
    const answer = await admin$(`/roles/${made.statusRoleId}`, { method: 'DELETE' })
    if (![200, 204, 404].includes(answer.status)) throw new Error(`DELETE roles/${made.statusRoleId} answered ${answer.status} ${answer.body?.message ?? ''}`)
  })
  await attempt('the edit-only admin and role', async () => {
    if (made.editAdminId) await retireAdmin(made.editAdminId)
    if (!made.editRoleId) return
    const answer = await admin$(`/roles/${made.editRoleId}`, { method: 'DELETE' })
    if (![200, 204, 404].includes(answer.status)) throw new Error(`DELETE roles/${made.editRoleId} answered ${answer.status} ${answer.body?.message ?? ''}`)
  })
  await attempt('the role', async () => {
    if (!made.roleId) return
    const answer = await admin$(`/roles/${made.roleId}`, { method: 'DELETE' })
    if (![200, 204, 404].includes(answer.status)) throw new Error(`DELETE roles/${made.roleId} answered ${answer.status} ${answer.body?.message ?? ''}`)
  })

  const product = made.product ? (await admin$(`/products/${made.product.id}`)).body?.data : null
  const productBack = !made.product || (product?.name === made.product.name && product?.stock_quantity === made.product.stock)
  const orderStatus = made.order ? (await admin$(`/orders/${made.order}`)).body?.data?.status : 'cancelled'
  const customerGone = !made.customerId || (await admin$(`/customers/${made.customerId}`)).status === 404
  const admins = await listAll('/admins')
  const adminsOff = [made.salesId, made.managerId, made.viewerId].filter(Boolean).every((id) => admins.find((item) => item.id === id)?.is_active === false)
  const rolesLeft = (await rolesNow()).filter((role) => role.name.startsWith(ROLE_PREFIX) || role.name.startsWith(GRANT_PREFIX)).map((role) => role.name)
  // Phase 28: the support phone and the gift card amounts as they were.
  const phoneNow = made.supportPhone ? ((await admin$('/settings')).body?.data?.general?.support_phone ?? null) : null
  const phoneBack = !made.supportPhone || phoneNow === made.supportPhone.value
  const amountsNow = made.giftCard ? ((await admin$(`/products/${made.giftCard.id}`)).body?.data?.gift_card?.amounts ?? []).map(Number) : []
  const amountsBack = !made.giftCard || JSON.stringify([...amountsNow].sort((a, b) => a - b)) === JSON.stringify([...made.giftCard.amounts].sort((a, b) => a - b))
  const giftProductGone = !made.giftCardProductId || (await admin$(`/products/${made.giftCardProductId}`)).status === 404
  // Phase 29.
  const stockLeft = []
  for (const { id, stock } of made.stock) {
    const now = (await admin$(`/products/${id}`)).body?.data?.stock_quantity
    if (now !== stock) stockLeft.push({ id, now, was: stock })
  }
  const providerLeft = made.providerOrder ? (await admin$(`/orders/${made.providerOrder}`)).body?.data?.payment?.provider ?? null : null
  const openReturns = []
  for (const number of made.returns) {
    const status = (await admin$(`/returns/${number}`)).body?.data?.status
    if (!['closed', 'refunded', 'rejected'].includes(status)) openReturns.push(`${number} ${status}`)
  }
  const openOrders = []
  for (const number of made.orders) {
    const status = (await admin$(`/orders/${number}`)).body?.data?.status
    if (['pending_payment', 'processing'].includes(status)) openOrders.push(`${number} ${status}`)
  }
  const statusRoleLeft = made.statusRoleId ? (await rolesNow()).some((role) => role.id === made.statusRoleId) : false
  const statusAdminOn = made.statusAdminId ? admins.find((item) => item.id === made.statusAdminId)?.is_active !== false : false
  const editRoleLeft = made.editRoleId ? (await rolesNow()).some((role) => role.id === made.editRoleId) : false
  const editAdminOn = made.editAdminId ? admins.find((item) => item.id === made.editAdminId)?.is_active !== false : false
  const phase29Back = !editRoleLeft && !editAdminOn && stockLeft.length === 0 && providerLeft !== 'sslcommerz' && openReturns.length === 0 && openOrders.length === 0 && !statusRoleLeft && !statusAdminOn
  const allBack = phase29Back && giftProductGone && problems.length === 0 && productBack && orderStatus === 'cancelled' && customerGone && adminsOff && rolesLeft.length === 0 && phoneBack && amountsBack
  log(
    allBack,
    `cleanup: the product's name and stock as at the start, the order cancelled, the customer deleted, the admins deactivated, the role deleted, the support phone and gift card amounts as they were; phase 29: the test payment put back, returns closed, open orders cancelled, stock as at the start, the status-only admin deactivated and its role deleted${
      allBack
        ? ''
        : ` — left: ${JSON.stringify({ problems, product: product && { name: product.name, stock: product.stock_quantity }, orderStatus, customerGone, adminsOff, rolesLeft, phoneNow, amountsNow, stockLeft, providerLeft, openReturns, openOrders, statusRoleLeft, statusAdminOn, editRoleLeft, editAdminOn })}`
    }`,
  )
}
