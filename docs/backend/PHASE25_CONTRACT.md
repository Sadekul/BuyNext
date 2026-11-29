# Phase 25 contract: the daily sales email

**Status: built (2026-11-29).** Asked by the owner ("Daily sales email", chosen while waiting for the SSLCommerz sandbox account). It is the "daily email with yesterday's figures" that phase 21 left for later (Q5 there).

Every morning, the staff the owner chooses get one email with **yesterday's figures**: how we sold, what money came in, where the cash is, and what needs attention today. It is **off by default**: nothing is sent, and no existing test or browser suite changes, until the owner switches it on.

## Decisions (proposed; the feature is off until the owner switches it on, so each can be changed later)

| # | Question | Proposed |
|---|---|---|
| Q1 | Who gets it | Staff accounts the owner ticks in **Reports → Daily email**. Only active accounts with the **View and download reports** permission can be ticked, and they are checked again at sending time (an account that lost the permission or was switched off is skipped). Nobody is ticked at first. |
| Q2 | When | A time of day in the **store time zone** (Settings → General → Time zone), default **08:00**. When the time zone is still UTC the page says so ("08:00 UTC is 14:00 in Dhaka"), because "yesterday" follows the store time zone too. |
| Q3 | A day without orders | Still sent ("No orders yesterday"): it shows the email works, and the cash and "needs attention" parts still matter. |
| Q4 | Computer off / server down at that time | Sent when it comes back, the same day (yesterday's figures). Never for older days, never twice for the same day. |
| Q5 | Language | English (the admin is English only). |
| Q6 | What it contains | Below (figures from the existing phase 21 reports, so the email and **Reports** always agree). |

## Ground rules (every builder)

- **Read-only figures from real records**, computed by the existing `Reports` / `CashReports` services for the same day range, so the email matches **Reports → Sales / Money in / Cash on delivery** for that day. Missing data is shown as missing ("Not reported", "—"), never as 0. No estimates, no "trending" language.
- **Phase 12 currency rule:** totals in the store currency only; other currencies listed on their own (as the reports do).
- **Off by default.** With it off, no email, no new notification, and every existing test and browser suite passes unchanged.
- **No real outside calls.** Mail goes through the configured mailer (development: the dev mailbox / log). Tests use `Mail::fake()`.
- Never read or edit `.env` / `.env.local`; agents never run state-changing git commands; no 0-byte files; never change or delete `admin@buynest.test`, `customer@buynest.test` (Ava), `shopper2@buynest.test` (Ben); never enable two-step sign-in.
- Use the project's PHP and Node (`export PATH="/var/www/Buynest/.tools/bin:$PATH"`), run artisan with `env -u AI_AGENT`, and on the shared dev database only forward `migrate` (never `fresh`, `refresh` or `rollback`).
- Only the lead runs browser suites, one at a time.

## 1. Backend (Laravel)

### Settings (stored keys, not a settings group: managed by this phase's own endpoints, like `courier_auto_sync`)

| Key | Default | Rule |
|---|---|---|
| `daily_summary_enabled` | `false` | bool |
| `daily_summary_time` | `"08:00"` | `HH:MM`, 24-hour, 00:00–23:59 |
| `daily_summary_admin_ids` | `[]` | list of admin ids; at most 20; each must exist, be active and have `reports.view` when saved |

Saving with `enabled: true` and no recipients → 422 `{"errors": {"recipient_ids": ["Choose at least one person to send it to."]}}`. Every change is written to the audit log (`daily_summary.updated`, before/after).

### Record of sends: table `daily_summary_runs`

`id`, `report_date` (date, **unique**), `status` (`sending` | `sent` | `failed`), `recipients` (unsigned int, how many it went to), `error` (string 500, nullable), `trigger` (`schedule` | `manual`), timestamps. Only scheduled sends create a row (a test send doesn't). Migration name `2026_11_29_000400_create_daily_summary_runs`.

### The summary: `App\Services\DailySummary`

`build(CarbonImmutable $day): array` (the day in the store time zone) returns:

```
{
  date: "2026-11-28", date_label: "Saturday, 28 November 2026", timezone: "Asia/Dhaka", currency: "BDT",
  sales: { orders, units, gross, refunds, net, average_order },               // Reports::sales(day, day, 'day')->totals
  last_7_days: { from, to, orders, net },                                      // the 7 days ending with that day
  by_payment_method: [{ label, orders, net }],                                  // Reports::sales()->by_payment_method, net > 0 or orders > 0
  money_in: { online, cod_cash, other, refunds },                               // CashReports::payments(day, day, 'day')->totals
  couriers: [{ label, owed, fees_reported, note }],                             // CashReports::balances(): cash still with each courier (all time)
  cod_outstanding: { orders, amount },                                          // CashReports::cod()->outstanding: COD parcels out, cash not collected yet
  attention: {                                                                  // now, when the email is built (each null when the store doesn't use it)
    to_confirm,            // COD orders waiting for phone confirmation (only when cod require_confirmation is on, else null)
    to_ship,               // orders paid / confirmed and not shipped yet ("processing")
    returns_requested,     // return requests waiting for a decision
    reviews_pending,       // reviews waiting for approval
    low_stock, out_of_stock
  },
  other_currencies: [...],                                                       // from Reports::sales(), shown only when not empty
  links: { reports, to_confirm, returns, reviews }                               // admin URLs (STOREFRONT_URL + /admin/...)
}
```

Money values are 2-decimal strings (as everywhere in the API); the email formats them with `Currency::format()`. The builder should look up the exact meaning of `to_ship` / `to_confirm` from the existing order screens (Orders → "To confirm", the order statuses) and use the same queries, not new definitions.

`render(array $summary): array{subject, html, text}`:

- Subject: `"BuyNest daily summary: Saturday 28 November: 12 orders, ৳ 18,450.00"` (store name from settings, the store currency's formatted net), or `"…: no orders"`.
- HTML: inside the existing email layout (`EmailTemplates::wrap()`), plain tables, readable without images, every colour pair ≥ 4.5:1. Sections in this order: **Yesterday** (orders, net, average order, refunds, then by payment method), **Last 7 days**, **Money in**, **Cash with couriers** (each courier's "still owes you", plus "Cash on delivery still to collect: N parcels, amount"), **Needs attention today** (only the non-zero lines, each a link to the admin list; "Nothing waiting." when all are zero), a footer: "Figures for <date> in <timezone>. You get this email because <owner setting>. Change who gets it in Reports → Daily email." with the link.
- Text version from `EmailTemplates::toText()`.
- A `Mailable` `App\Mail\DailySummaryMail` (not queued, like the other admin-triggered mails).

### Sending: command `buynest:reports:daily-summary {--date=} {--force}`

- Scheduled in `routes/console.php`: `everyFiveMinutes()->withoutOverlapping(10)->onOneServer()->when(fn () => (bool) settings('daily_summary_enabled'))`.
- Without `--date`: does nothing until the store-time-zone clock has reached `daily_summary_time`; then reports **yesterday** (store time zone) if no `daily_summary_runs` row for that date exists. It inserts the row first (`status: sending`; a `UniqueConstraintViolationException` means another run got there: stop quietly), sends one email per recipient (each a separate `Mail::to()`, so addresses aren't shared), then sets `sent` + `recipients`, or `failed` + `error` (message only, no stack trace) and an admin notification `daily_summary_failed` (critical, permission `reports.view`, subject `daily_summary:<date>`).
- A day already `sent` or `failed` is not retried automatically. `--force` with `--date` sends again (for the owner after fixing the mail settings); `--date` alone never resends a `sent` day.
- No recipients left at sending time (all removed / lost permission) → `failed` with error "Nobody to send it to (no active staff account with the reports permission is chosen)." + the notification.

### Admin API (`/api/admin/v1`)

| Method and path | Permission | Answer |
|---|---|---|
| `GET daily-summary` | `reports.view` | `{ data: { enabled, time, timezone, recipient_ids, eligible: [{ id, name, email }], recent_runs: [{ report_date, status, recipients, trigger, error, sent_at }] (last 14, newest first), next_send: { report_date, at } or null } }` |
| `PUT daily-summary` | `settings.edit` | body `{ enabled, time, recipient_ids }` → the same shape as GET; 422 messages as above |
| `GET daily-summary/preview?date=YYYY-MM-DD` | `reports.view` | `{ data: { subject, html, summary } }`; `date` optional (default yesterday), not in the future, not before 2020 |
| `POST daily-summary/test` | `reports.view` | sends the preview for `date` (default yesterday) to the **signed-in admin's own email**, subject prefixed `[Test] `; `{ data: { sent_to } }`; throttled 5/hour per admin (429 with a plain message) |

`eligible` = active admins with `reports.view`, by name. `next_send` is null while off. Existing settings and report answers keep their fields.

### Tests (`tests/Feature/DailySummaryTest.php`)

At least: off by default (command sends nothing); figures equal `Reports`/`CashReports` for the same day (an order, a refund, a COD payment, a courier payout); "no orders" subject; store time zone decides "yesterday" and the send time (Asia/Dhaka, `travelTo`); not before the time; once per day (second run sends nothing); unique-row race (row inserted first → quiet stop); catch-up later the same day; skips inactive / no-permission recipients; nobody left → failed + notification; mail failure → failed + notification, no stack trace; `--date --force` resends; PUT validation (time format, unknown / ineligible ids, enabled without recipients, 20 max); permissions (reports.view vs settings.edit, 403s); preview date rules; test send goes only to the signed-in admin, throttle; audit row; other-currency orders not added to totals; email HTML contains no raw HTML from product names (escaped).

### Changes made while building (backend)

- **`to_ship`** is the dashboard's "Orders to ship" (`OverviewController`): orders in `processing` with no shipment yet (this includes COD orders still waiting for the phone call). **`to_confirm`** is the Orders → To confirm query (`OrderConfirmationController::index`). **`low_stock`** / **`out_of_stock`** are the dashboard's product counts (stock 1 to threshold − 1, and stock 0). **`returns_requested`**: returns in `requested`; **`reviews_pending`**: reviews in `pending`.
- **When a count is null:** only when that part is switched off **and** nothing is waiting in it (`to_confirm`: COD phone confirmation off; `returns_requested`: returns off; `reviews_pending`: review approval and review photos both off). Orders left waiting after a switch-off still show. `to_ship`, `low_stock`, `out_of_stock` are always numbers.
- **Extra summary fields** (nothing removed): `store_name`; `by_payment_method` rows also have `method`; `money_in` is the whole `CashReports::payments()->totals` (also `received`, `net_received`); `couriers` rows also have `carrier` and `last_payout_on`; `links` also has `to_ship`, `low_stock` and `settings` (`/admin/reports/daily-email`).
- **The email lists counts only**, no product names. The escaping test uses a store name and a product name with HTML in them.
- **PUT is partial:** `enabled`, `time`, `recipient_ids` are each optional (the BFF may still send all three). "On with nobody" is checked against the saved list when `recipient_ids` isn't sent. Unknown or ineligible ids → one 422 message on `recipient_ids` ("Only active staff accounts with the "View and download reports" permission can get it. Reload the page and choose again."); more than 20 → "Choose at most 20 people."; a bad time → "Enter the time as HH:MM, 24-hour (such as 08:00)." The audit row (`daily_summary.updated`, subject type `settings`) has `before`/`after` of `enabled`, `time`, `recipient_ids`, and is written only when something changed.
- **GET `recipient_ids`** lists only the saved ids that can still receive it (someone switched off or without the permission is left out, and dropped on the next save).
- **`recent_runs[].sent_at`**: when a `sent` row finished (UTC ISO); null for `failed` / `sending`.
- **`next_send.at`** is UTC (ISO, `Z`). When today's time has passed and yesterday's email hasn't been tried yet (just switched on, or the computer was off), `at` is the scheduler's next five-minute run.
- **Preview / test `date`:** today is allowed (the figures so far); 422 messages "Enter the date as YYYY-MM-DD.", "The date can't be before 2020.", "The date can't be in the future.". **Test send** answers `{ message: "Test email sent to …", data: { sent_to } }`; the limit (5 an hour per admin) is counted in the controller for valid requests only; 429 `{ message: "You can send 5 test emails an hour. Try again in N minutes." }`.
- **Command:** does nothing while the email is off, with `--date` too. `--date` alone sends a day with no row or a `failed` row (never a `sent` or `sending` one); `--force` sends again whatever the row says. Manual sends record `trigger: manual` on the day's row. `--date` must be YYYY-MM-DD from 2020 to today (store time zone). Exit codes: 0 done (or nothing to do), 1 the email failed, 2 a bad `--date`.
- **Failure notification:** title "Daily summary email for <date> not sent", body = the error message, link `/reports/daily-email` (the admin page).
- **Subject money** uses `Currency::format()` as everywhere: "৳1,460.00" (no space after the sign).

## 2. Admin (React) + its BFF routes

### BFF (`frontend/server`)

New module `adminPhase25Api.js` (same pattern as `adminPhase21Api.js`): snake→camel allow-lists, mounted in `adminApi.js`, proxy tests `api.adminPhase25.test.js`.

```
GET  /api/admin/daily-summary                → { enabled, time, timezone, recipientIds, eligible: [{ id, name, email }], recentRuns: [{ reportDate, status, recipients, trigger, error, sentAt }], nextSend: { reportDate, at } | null }
PUT  /api/admin/daily-summary   { enabled, time, recipientIds } → same
GET  /api/admin/daily-summary/preview?date  → { subject, html }
POST /api/admin/daily-summary/test { date? }  → { sentTo }
```

### Page: **Reports → Daily email** (`/admin/reports/daily-email`)

Shown to admins with `reports.view` (in the Reports menu, after the money reports). Editing needs `settings.edit`; without it the form is read-only with a note.

- **Send a daily summary email** (checkbox), **Time** (time input, 24-hour), with the time zone beside it ("Asia/Dhaka"); when the time zone is UTC: a note "Your store time zone is UTC: yesterday and this time follow UTC. Change it in Settings → General." with a link.
- **Send it to**: checkboxes of the eligible staff (name and email). Empty list → "No staff account can receive it yet: give someone the 'View and download reports' permission in Roles."
- **Save**; success message; the 422 messages beside their fields.
- **Next email**: "Tomorrow at 08:00 (Asia/Dhaka), with the figures for 29 November" from `nextSend`, or "Off".
- **Preview**: a date picker (default yesterday) and the email shown in a sandboxed `iframe` (`sandbox=""`, `srcDoc`), with its subject above. **Send me a test** sends it to the signed-in admin and says "Sent to you@…" (429 shown as a plain message).
- **Recent emails**: a small table (date, status Sent / Failed / Sending, recipients, the error for failed ones).
- Tests: `admin/src/pages/Phase25.test.jsx`.

## 3. Storefront

No change.

## 4. Browser suite `e2e/daily-summary.mjs` (added to `run-all.mjs`)

As the admin (owner): open Reports → Daily email; it is off; the preview for yesterday shows the store name and sections; **Send me a test** puts a `[Test] BuyNest daily summary` email in the dev mailbox for the admin's address, with "Yesterday" and "Cash with couriers"; switch on with no recipient → the message; tick the admin, set a time, save → "Next email" shows; the read-only view for a role without `settings.edit` (if a demo role fits; otherwise covered by unit tests). Clean-up in `finally`: put the three settings back as they were (read first). The suite never runs the scheduled command (that's unit-tested), so no run rows are left. Also a mobile-width check that the page has no sideways scroll.

## 5. Docs

README progress row (B31), SQA_REPORT "Phase 25" section, LEARNING_LOG entry (scheduled jobs that run "once a day" safely: a time check plus a unique row, catch-up), `docs/BANGLADESH.md` cash reports section: a line about the daily email (set the time zone to Asia/Dhaka first), this contract marked built. No new Bangla.
