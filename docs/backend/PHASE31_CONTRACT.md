# Phase 31 contract: the remaining review bugs (R28, R29, R30–R35, R37, R39, R40, R45–R47, R50–R52, R60, R61, R65–R68)

**Status: planned (2026-12-04).** Asked by the owner ("resolve all of those step by step"). Group 4 of [docs/REVIEW_2026-12-04.md](../REVIEW_2026-12-04.md#suggested-order), plus the admin test that times out under load and the two rows still open in [REVIEW_2026-11-29.md](../REVIEW_2026-11-29.md) (R28, R29). After this phase every R1–R69 row is fixed.

## Ground rules (every builder)

Same as [phase 29](PHASE29_CONTRACT.md#ground-rules-every-builder).

## Builder A: backend

- **R37 (API part): two tabs renewing at once sign the customer out.** `Services/TokenPairs.php:86-101`: a refresh token that was swapped **in the last 30 seconds** may be used once more and gets a new pair (logged); after that, or a second reuse, it is refused as today (reuse after the grace still revokes, if that is today's rule). Tests: reuse at 10 s works once; at 31 s or a third use is refused.
- **R45: cancelling a refused COD parcel after a restocking advance refund restocks twice.** `Services/OrderDocuments.php:52-55`: `cancel()` subtracts, per order line, the units this order's credit memos already restocked. Test.
- **R46: dollar sign hard-coded in money messages.** `Models/Coupon.php:133`, `Services/Refunds.php:154,164,167`, `Admin/CouponController.php:190`, `Admin/CatalogRuleController.php:182`, and any other `'$'.` / `"\$` money text in `app/` (grep): format with `Currency::formatCents(...)` (or the order's currency where it is about an order). Tests with BDT.
- **R47: a huge gift card cart crashes Place order.** Cap each line and the order total in the price quote at what the order columns hold (99,999,999.99): the cart and checkout show a clear message ("This order is too large: …"), and Place order answers 422, never 500. Tests.
- **R50 (API part): bulk Delete with only "Delete products".** The products bulk endpoint (`routes/api.php:299`) checks permission **per action**: `delete` needs `products.delete`, the other actions `products.edit`. Tests.
- **R51: the Delivery status filter matches any parcel, not the latest.** `Admin/OrderController.php:333` and the CSV export: filter on each order's **newest** shipment. Test with a cancelled-then-delivered order.
- **R65: invoices, credit notes and packing slips show the UTC date.** `Services/DocumentPdfs.php:67-73` (used at `:163,170,188,227`), `PackingSlips.php:36`, `Support/Locale.php:123-129`: convert to `Settings::timezone()` before formatting; SMS "sent today" (`Sms.php:174`) uses the store's today. Tests with Asia/Dhaka at 01:30 Dhaka.
- **R66: long Bangla texts are silently cut off.** `Services/HtmlSanitizer.php:25,48` cuts at 100,000 bytes; validation allows 100,000 characters. Validate the **byte** length (a rule used by every field that goes through the sanitizer: pages, page translations, email templates, newsletter campaigns) and answer 422 with "This text is too long (… KB, at most 100 KB)"; the sanitizer never cuts silently (if it would, it throws). Tests with a 40,000-character Bangla text.
- **R67: a Pathao fee update without a status change is thrown away.** `Couriers/PathaoGateway.php:228-232`, `Couriers.php:413-418`: a different fee (or collected amount) counts as a change worth saving. Test.
- **R68: SMS Retry can send twice, and resends stale "please confirm" texts.** `Services/Sms/Sms.php:540-572`: claim the row atomically (`failed` → `sending`, only one claimer wins) before delivering; skip confirm-request retries unless the order is still waiting for confirmation; skip every text for a cancelled order (mark it skipped with a reason). Tests.

## Builder B: storefront and sign-in service

- **R30: dollar prices flash in a taka store.** `frontend/src/utils/displayCurrency.js:45`, `services/contentService.js:29`, `reducers/cartReducer.js:184`: remember the last store currency and digit setting in `localStorage` and use it at start (the settings answer still wins); the cart's "price changed" note is saved as a key plus numbers and formatted when shown (old saved notes still display). Tests.
- **R31: the cart price check is cached without saying who is signed in.** `queries/orderQueries.js:56-72`: put the user id (or `guest`) in `cartPricingKey`; sign-in and sign-out drop every `cart-pricing` entry. Test.
- **R32: a gift card in the wishlist loses its "Choose options" button.** `reducers/wishlistReducer.js:43,69-70`: on refresh keep `hasVariants` for gift cards (check `fresh.type`). Test.
- **R33: checkout shows a made-up support email.** `pages/CheckoutPage.jsx:159,659`: when the store has no support email, wording without an email with a link to the Contact page. Check every other `SITE.supportEmail` / `SITE.supportPhone` shown to shoppers. Test.
- **R34: Track order shows a cancelled order under a later "not found".** `pages/TrackOrderPage.jsx:32-35`: clear `cancelled` when a new search starts. Test.
- **R35: the admin orders grid ignores five filters.** `frontend/server/adminApi.js:137` (`closed` missing), `:473-474` and `adminSalesApi.js:380` (payment only `paid`/`unpaid`): allow `closed` and every payment status the API accepts (`Order::PAYMENT_STATUSES`) in the grid and the export. A proxy test for each value.
- **R37 (sign-in service part).** `frontend/server/authBff.js:48-57`, `adminApi.js:754-763`: with the API's 30-second grace (builder A) the second tab gets its own pair; also, when a renewal is refused, clear the cookies only if the refresh cookie sent is still the one in the request's jar (no extra cookies are deleted when another tab already renewed: check what the request can see and document the rule). Tests: two renewals with the same refresh token → both answers carry cookies, neither clears them.
- **R39: an expired session cookie stops a guest from checking out.** `frontend/server/shop/laravel.js:545-550`: when the API refuses the token and there is **no** refresh cookie, clear the customer cookies in that answer and price as a guest. Test.
- **R28: the sign-in service still reads big CSV exports into memory.** `frontend/server/http.js` (`laravelFile`, `response.text()`, 30-second limit): pass the API's streamed answer through to the admin as it arrives (same headers: type, file name; the time limit applies to the first byte, not the whole file). Proxy test: a large streamed answer reaches the client in pieces, and an API error still answers as today.
- **R29: Google Fonts can hold up the whole page.** `frontend/index.html:15-20`, `admin/index.html:10-15`: serve the fonts from the store itself (font files in the repository under their own licence, `@font-face` in the CSS, no request to fonts.googleapis.com / fonts.gstatic.com), or, if that isn't possible, load the stylesheet without blocking. Check the Bangla font too. Test: no `fonts.googleapis.com` in either `index.html`; the build includes the font files.
- **R40: on the Cloudflare demo, every visitor counts as the same address.** `frontend/vite.config.js:113-114`, `http.js clientIp()`: only when `demo.sh` says it is behind its tunnel (an environment flag it sets), take the address from `CF-Connecting-IP`; never otherwise. Tests for both.

## Builder C: admin, browser suite and docs

- **R50 (admin part).** `admin/src/pages/ProductsPage.jsx:66`: the bulk bar offers only the actions the role has (Delete with `products.delete`, the others with `products.edit`). Test.
- **R52: Create order can't work out totals while "Standard" delivery is off.** `admin/src/pages/CreateOrderPage.jsx:63`: send no method until staff choose one; when the quote's offered methods don't include the current one, switch to the first offered. Test.
- **Slow admin test.** The HomeSlider test *switches to the slider … Bangla title* times out under load: make it lighter (as was done for "8 slides": query by role/name in a smaller scope) or give it a longer limit; it must stay well under its limit in the full run.
- **R60: the bug-fix suite can leave a test amount on a real gift card product.** `e2e/bugfixes.mjs:452-462, 498-505`: always use a throwaway gift card product, and the leftover clean-up also removes 11,000 / 11,001 from any gift card product.
- **R61: `docs/CURRENCY.md` still says gift card amounts stop at 10,000.** `docs/CURRENCY.md:127-128`: say 1,000,000.
- **Browser suite:** a **phase 31** part in `e2e/bugfixes.mjs`: the orders grid's *On hold* and *Closed (refunded)* filters narrow the list (R35); Track order clears the old result (R34); a taka store's first paint shows ৳ after one visit (R30, if a suite already switches to taka, reuse its pattern; otherwise check with the stored setting only).

## Docs (lead)

README progress row (B37), SQA_REPORT section, LEARNING_LOG, contract marked built, I18N, REVIEW_2026-12-04 statuses for the remaining rows, and R28 / R29 in REVIEW_2026-11-29.
