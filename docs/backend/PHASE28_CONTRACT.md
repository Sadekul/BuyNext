# Phase 28 contract: the remaining review bugs (R9, R10, R12, R16–R19, R21–R23, R25, R27)

**Status: built (2026-11-30).** Asked by the owner ("start phase 28"). The last open bugs of [docs/REVIEW_2026-11-29.md](../REVIEW_2026-11-29.md). After this phase every review bug is fixed and the store can switch to taka (R27 was the last blocker).

## Ground rules (every builder)

- **Fix only what's listed**; existing answers keep their fields; change an existing test only when it asserted the buggy behaviour, and say so.
- **A test first:** write the test that shows the bug, see it fail, then fix.
- No real outside calls. Never read or edit `.env` / `.env.local`. Agents never run state-changing git commands. No 0-byte files. Never change or delete the demo accounts; never enable two-step sign-in. Never run the currency conversion against the dev database.
- Use the project's PHP and Node (`export PATH="/var/www/Buynest/.tools/bin:$PATH"`), artisan with `env -u AI_AGENT`, only forward `migrate` on the dev database.
- Builders share the `buynest_test` database: only builder A runs the full backend suite. Only the lead runs browser suites.

## Builder A: backend

### R27 (backend part): gift card amounts capped at 10,000

- Raise the caps to **1,000,000** (the product price cap) for: a gift card product's amounts, its custom minimum and maximum (`Admin/ProductController.php:220-222`), and issuing / adjusting a gift card by staff (find the gift card admin controller; adjust keeps "not 0", range ±1,000,000). Check every other 10,000 gift-card limit in `backend/` (grep) the same way; the shopper's custom amount is already bounded by the product's own min/max.
- Tests: a ৳11,000 amount and a ৳55,000 maximum are accepted; 1,000,000.01 is refused; issuing ৳15,000 and adjusting by ৳-12,000 work.

### R17: Shipments and Customers date filters use UTC days

`Admin/ShipmentController.php:81-82` and `Admin/CustomerController.php:295` compare `created_at` with `"$from 00:00:00"` / `"$to 23:59:59"`. Use the store time zone's day bounds (`Reports::bounds()` / `Reports::day()`, as phase 21 does) for these and **any other admin list or export date filter** with the same pattern (grep `00:00:00` / `23:59:59` / `whereDate(` in `app/Http/Controllers/Api/Admin`). Tests with Asia/Dhaka: a row created at 03:00 Dhaka (21:00 UTC the day before) is found by that Dhaka day.

### R21: Pathao event names can map to the wrong status

`Couriers/PathaoGateway.php:49-70, 192-196, 225-226`. Explicit entries: `order.created` / `order.updated` / `order.paid` (and any other event that isn't a delivery status) **keep the parcel's current status** (they may still record an event in the timeline); add `exchanged`; an **unknown** status keeps the current status and logs a warning (never moves a parcel to "in transit"). A `paid` after `partly_delivered` doesn't move it back. Tests for each. (Pathao's real messages are still checked in the owner's sandbox test.)

### R22: order and customer CSV exports load everything into memory

`Admin/OrderController.php:48` and `Admin/CustomerController.php:42`: stream the CSV (`response()->streamDownload` / `StreamedResponse`, rows read with `lazy()` / `chunkById()`), same columns, same BOM, same `Csv::safeCell`, same filters, same file name. Check the other admin CSV exports for the same pattern and fix the ones that load whole tables. Tests: the output is byte-identical to before for a small data set (compare with a fixture built from the old code path or the existing tests' expectations); a larger set (e.g. 3,000 orders) exports with bounded memory (assert peak memory growth stays under a limit, or at least that rows are read in chunks).

### R16 (backend check)

The orders export already accepts `delivery_status` (`OrderController::filters`): add a test that the CSV respects it, so builder B's fix is covered end to end.

## Builder B: storefront, sign-in service and admin

### R27 (admin + sign-in service part)

The same 1,000,000 cap in `admin/src/utils/giftCards.js:26`, `admin/src/utils/productSchema.js:50-61` (messages say "from 1 to 1,000,000"), `frontend/server/adminPhase10Api.js:150,171`, `frontend/server/adminApi.js:200`, and any other 10,000 gift card limit (grep). Tests for each.

### R9: saved carts break when "Standard" delivery is switched off

`frontend/server/shop/cart.js:43` and `frontend/server/shop/laravel.js:520` hard-code `shipping_method: 'standard'`. Send **no** `shipping_method` when the client didn't choose one (the API's own default picks the first enabled method), keeping `null` for gift-card-only carts. Proxy tests: with the API refusing `standard` (mock 422 for it), the saved cart loads and an emptied cart is cleared on the server.

### R10: after an hour, a signed-in customer's cart is priced as a guest's

The cart / checkout pricing request isn't sent through `authorizedRequest` (`frontend/src/queries/orderQueries.js:75-80`), and the sign-in service silently falls back to guest pricing on a 401 (`frontend/server/shop/laravel.js:533-537`).

- Signed-in customers' pricing goes through `authorizedRequest` (renews the session and retries once).
- The sign-in service answers **401** instead of falling back to guest pricing when the browser says it is signed in (e.g. a header the client sends, or the presence of the session cookie: pick the existing pattern), and falls back to guest pricing only for real guests.
- The saved-cart bookkeeping (`useSavedCartSync`) only records "saved on the server" when the answer was priced for the customer (a flag from the sign-in service, e.g. `pricedFor: 'customer' | 'guest'`).
- Tests: an expired access token + a valid refresh token → the cart is priced as the customer (group discount and points kept), no "prices changed" at checkout; a guest still gets guest pricing.

### R12: on Vercel, a visitor can fake their address

`frontend/server/http.js:64` `clientIp()` trusts the Netlify-only header first. Choose the header **by host**: on Vercel (`process.env.VERCEL`) `x-real-ip` (then the first `x-forwarded-for` entry Vercel sets), on Netlify (`process.env.NETLIFY`) `x-nf-client-connection-ip`, otherwise the socket address (the dev/preview servers already strip these headers). Tests for each host, including a forged `x-nf-client-connection-ip` on Vercel being ignored.

### R16: Orders → Export CSV ignores the Delivery status filter

`admin/src/pages/OrdersPage.jsx:185` (`ordersCsvUrl` without `delivery`) and `frontend/server/adminSalesApi.js:372` (`orderFilters` without `delivery_status`, see `adminPhase18Api.js:62` for the grid's mapping). Pass it through. Admin and proxy tests.

### R18: an expired staff session never goes back to sign-in

`admin/src/api/client.js:84-95`, `admin/src/auth/AdminAuthProvider.jsx`: when renewing fails with 401, switch the session to signed out (a small event the provider listens to), keep the current path, and after signing in return to it. Tests.

### R19: "Delivery zones" missing from the menu for view-only staff

`admin/src/utils/permissions.js`: the menu entry needs `settings.view` (the page already has a read-only mode). Test.

### R23: one malformed cookie breaks every store request

`frontend/server/http.js:20-25` `readCookies`: a value that can't be decoded is kept raw (or skipped), never thrown (`requestLanguage` in `i18n.js` has the pattern). Test with `cookie: other=50%; buynest_lang=bn`.

### R25: the printed invoice shows a made-up US phone number

`frontend/src/pages/InvoicePage.jsx:115` uses `SITE.supportPhone` (`constants/site.js:14`, "+1 (555) 010-2030"); use the store's support phone and email from the store settings, as the footer does (check the footer's source). Check every other place that prints `SITE.supportPhone` / `SITE.supportEmail` to shoppers and fix them the same way. Test.

### Browser checks

Add a "phase 28" part to `e2e/bugfixes.mjs` (don't run it; `node --check`): R16 (filter the orders grid by a delivery status, export, the CSV has only those rows), R19 (a throwaway view-only admin sees "Delivery zones" in the menu and the page is read-only), R25 (the invoice page shows the store's phone from settings), R27 (a gift card product saved with a 11,000 amount through the admin form, then put back). Clean-up in `finally`, as the existing parts do.

## Docs

README progress row (B34), SQA_REPORT "Phase 28" section, LEARNING_LOG entry, this contract marked built, the Status column in `docs/REVIEW_2026-11-29.md` (every R row fixed), CLAUDE.md "Ideas" (bugs done; next features F1, F2).

## Changes made while building (builder B)

- **R10, "signed in" on the sign-in service:** the existing pattern, the customer session cookie (`buynest_at`): with it, the API's 401 is passed on (no guest retry); without it, guest prices. Every priced cart carries `pricedFor: 'customer' | 'guest'`. In the browser, the cart and checkout pricing go through `authorizedRequest` only when signed in, and **wait while the session is still being checked** at page load: that check may be renewing the session itself, and refresh tokens are single-use (two renewals at once would sign the customer out).
- **R12, Netlify:** `NETLIFY` may not be set inside Netlify Functions at run time, so the Netlify runtime's global `Netlify` object counts too. "Otherwise the socket address" = `x-real-ip`, which the dev and preview servers fill from the connection after removing every address header the browser sent.
- **R25, more than the invoice:** the footer also leaves out a support email or phone the store hasn't set (it fell back to the placeholder), and with BuyNest's API the settings' loading default has no placeholder contact details (the demo keeps them). The invoice's "Questions? Write to …" line is left out when the store has no support email. Not changed: the two checkout messages that name an email ("contact us at …") still fall back to the placeholder email when the store has none (no phone; a wording change would need new Bangla text).
- **R18:** only a refused renewal (400/401/403: the session is over) signs the admin out; a server or network problem keeps the session, like the storefront. The way back after signing in keeps the page's filters (`/orders?delivery=…`), not only the path.
- **Existing tests changed because they asserted the old behaviour:** `frontend/server/api.test.js` (a cart without a chosen method sent `shipping_method: 'standard'`; an expired session was priced again as a guest), `frontend/server/api.phase11.test.js` (the guest retry without points), `frontend/src/hooks/useSavedCartSync.test.jsx` (its mocked answer now carries `pricedFor: 'customer'`).
- **Browser checks:** the grid's filter is labelled "Delivery progress". R16 picks a delivery status that some (not all) orders have, through the API, and R25 needs one of Ava's orders with an invoice; each part prints a "skipped" note instead of failing when the data isn't there. R27 uses 11,001 if the product already offers 11,000. R25 sets the support phone to `+880 1700-280028` for a moment (put back in `finally`; an interrupted run's leftover is recognised by that number and emptied).

## Changes made while building (builder A)

- **R27, the real caps:** issuing a card by staff was capped at 100,000 (not 10,000) and adjusting at 999,999.99 (a 6-digit pattern); both are now 1,000,000 (adjust: ±1,000,000, still "not 0", own message "The change can be at most 1,000,000 up or down."). One shared constant, `GiftCards::MAX_AMOUNT`. Also raised: the cart's own bound on a shopper's gift card amount (`items.*.gift_card.amount`, was 100,000), which refused a custom amount the product's range allowed (e.g. ৳150,000 on a card with a ৳1,000,000 maximum).
- **R17, more filters:** the audit log's from / to and the gift card report's from / to (its default "last 30 days" now ends today in the store time zone) had the same UTC-day pattern and use the store's days too. New helper `Reports::dayBounds('YYYY-MM-DD')`. Left as it is: the courier payouts filter (`received_on` is a date column staff type, not a time).
- **R21, how "keep the status" works:** `CourierGateway::normalise()` may now return `null` = "not a delivery status / not known: keep the parcel's status" (Steadfast never does). `order.created`, `order.updated`, `order.paid` keep the status **whatever `order_status` they carry**. They add no timeline event (only "last checked" moves), and neither does an unknown status: the timeline is shown to customers, so a raw unknown text stays out of it; the warning log names the text. `exchanged` → returned, like `exchange`. The existing mapping test row "Something New → in_transit" asserted the bug and now expects `null`.
- **R22, all the exports that read whole tables:** `Csv::stream()` (same columns, BOM, `safeCell`, headers and file name as `Csv::download()`). Orders and customers read 500 at a time (`lazyByIdDesc`, newest first as before; the customers' lifetime spent is summed per chunk). Also streamed: the **products** export (200 at a time with `lazy()`, which keeps the list's own sort order) and the **newsletter subscribers** export (500 at a time). Left as they are: the courier CSV (already at most 5,000 orders, or the numbers chosen), shipping rates (a small table), and the report CSVs (one row per period or per courier; "COD to collect" lists only unpaid COD orders). The byte-identical fixtures in `Phase28BackendFixesTest` were checked against the old code before the change. Existing tests that read the CSV with `getContent()` now use `streamedContent()` (a streamed answer has no ready body): `OrderGridTest`, `AdminCustomerTest`, `ProductTransferTest`, `ProductLinksTest`, `BanglaCatalogTest`, `NewsletterTest`; their assertions are unchanged. Note for the sign-in service: `laravelFile()` still reads the whole file into memory with `response.text()` before answering (fine for now; it could pipe the body later).
