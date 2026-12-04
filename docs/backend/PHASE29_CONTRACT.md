# Phase 29 contract: money and data-loss bugs (R41, R42, R43, R44, R48, R49, R54, R64)

**Status: planned (2026-12-04).** Asked by the owner ("resolve all of those step by step"). Group 1 of [docs/REVIEW_2026-12-04.md](../REVIEW_2026-12-04.md#suggested-order): everything that loses money or data, to be fixed before the store switches to taka or goes online. Phase 30 does the security and test-safety bugs, phase 31 the rest.

## Ground rules (every builder)

- **Fix only what's listed**; existing answers keep their fields; change an existing test only when it asserted the buggy behaviour, and say so.
- **A test first:** write the test that shows the bug, see it fail, then fix.
- No real outside calls. Never read or edit `.env` / `.env.local`. Agents never run state-changing git commands. No 0-byte files. Never change or delete the demo accounts; never enable two-step sign-in. Never run the currency conversion against the dev database.
- Use the project's PHP and Node (`export PATH="/var/www/Buynest/.tools/bin:$PATH"`), artisan with `env -u AI_AGENT`, only forward `migrate` on the dev database.
- Builders share the `buynest_test` database: only builder A runs the full backend suite. Only the lead runs browser suites.

## Builder A: backend (and the Railway docs)

### R41: approving a risky cash on delivery advance marks the whole order paid

`Services/Payments/SslCommerzPayments.php:676-690` puts a risky payment on hold (`payment_status = review`) **before** the advance step; staff approve it with the usual *Invoice* (`OrderDocuments::invoice()`), which books `grand_total − paid` and sets `cod_due` to 0.

- In `OrderDocuments::invoice()`: when the order is in `review` and is a cash on delivery order with an advance that isn't recorded yet (`hasAdvance()` and `advance_paid` empty), record the **advance** instead (`recordAdvance`, the amount SSLCommerz took = the order's online amount due, the staff member as the actor, a note saying it was approved after the risk check). The order becomes partly paid (or paid, see R43), `cod_due` stays as it was, and `advance_paid` is set, so a later refund sends the advance back.
- Every other path that approves a held payment (search for `'review'` in `app/`: bulk invoice, the invoice endpoint, the "mark paid" shortcut in `Admin/OrderController::update`) gets the same result: one helper, not copies.
- The history note and the admin notification for a held **advance** say "check it, then create the invoice to record the advance" (wording only for the advance case).
- Tests: risky advance → approve → `advance_paid` = the advance, `cod_due` unchanged, payment `partially_paid`, packing slip / courier booking amount = the rest; a risky full online payment (not COD) is still approved as the full invoice; a refund after approval returns the advance.

### R43: a COD order whose advance covers everything left never becomes paid

`Services/CashOnDelivery.php:86` (`advance = min(due, delivery + fee)`), `Checkout.php:196` (`cod_due` 0), `Order::paidCents()` counts invoices only.

- When the advance is recorded and **nothing is left to collect** (`cod_due` is 0), the order becomes **paid**, with everything that happens for any other paid order (reward points earned, bought gift cards issued, counted in sales reports, *Paid* filters) — find where those are triggered and make sure this path reaches them.
- Refunds of such an order can return the full amount the customer paid (the advance online, and the gift card / points parts as today), not only the advance.
- Tests: goods 1,000 + delivery 60, gift card pays 1,020, advance 40 paid → order `paid`, points earned once, a gift card line in it is issued, a full refund is possible; an order with something left to collect stays `partially_paid` as today.

### R42: after the switch to taka, a refund onto a spent gift card stays in dollars

`Console/Commands/ConvertCurrency.php:298` converts only cards with `balance > 0`; `Pricing.php:301` refuses a card in another currency.

- The switch converts **every** card in the old currency, including spent ones (balance 0 stays 0, `initial_balance` converted, the card's currency becomes the new one; a transaction note only when the balance changed, or a note for all: pick one and test it).
- Crediting a card (refund onto a gift card, staff adjustment): when the card's currency isn't the store currency and the switch recorded a rate for that pair (`currency_conversions`), convert the card first (balance and initial balance at that rate, with a transaction note), then credit. The refunded amount itself is in the **order's** currency: convert it at the same recorded rate before crediting. When no rate is recorded, refuse with a clear message (no silent dollars).
- One helper for "convert an amount between two currencies at the recorded switch rate" (e.g. `Currency::convertAtSwitchRate(int $cents, string $from, string $to): ?int`), used here and in R44.
- Tests: switch with a spent card → card in BDT; a $20 order paid with a $20 card, refunded after the switch → the card holds ৳2,200 (rate 110) and pays for a new BDT order; a card left in USD by an older switch is converted on refund.

### R44: orders placed in dollars but paid after the switch

`Services/GiftCards.php:109` (`'currency' => Currency::store()` with the order line's dollar amount); `RewardPoints::earnFor()` uses today's per-taka rate on dollar amounts.

- Issuing a bought gift card: the amount is converted from the order's currency to the store currency with the R42 helper. With no recorded rate: don't issue, log a warning and raise an admin notification ("couldn't issue gift card for order X: no exchange rate").
- Earning points: the eligible spend is converted to the store currency first (same helper; with no rate, earn nothing and log).
- Tests: a USD order with a $50 gift card line, paid after a switch at 110 → a ৳5,500.00 card; points for a USD order paid after the switch match a BDT order of the converted amount; a same-currency order is unchanged.

### R49: importing a product CSV puts back the stock from when the file was exported

`Admin/ProductTransferController.php:78` exports `stock_quantity`; `:320-327` applies it whenever it differs.

- `POST products/import` accepts **`update_stock`** (`0/1/true/false`, default **false**).
- For **existing** products, the `stock_quantity` cell is ignored unless `update_stock` is true (no "this product has variants" error either when it is ignored). **New** products still take their stock from the cell.
- The answer adds **`stock_changes: [{ row, sku, name, from, to }]`** (existing products whose cell differs from today's stock), in the dry run and the real import, and **`update_stock`** (echo). A row whose only difference is stock counts as `unchanged` when `update_stock` is false.
- Tests: export → stock sells → import without `update_stock` keeps today's stock and lists the change; with `update_stock=1` applies it; new product takes the cell; variant product with a different stock cell and `update_stock` off imports without an error.

### R64: "change order status" can record payments and shipments

`PATCH orders/{number}` needs only `orders.edit`; `Admin/OrderController.php:158-179` invoices on `payment_status=paid`, records cash on `collected_amount`, and `:208` ships on `status=shipped`.

- In `update()`: `payment_status=paid` and `collected_amount` also need `invoices.create`; `status=shipped` also needs `shipments.create`. Answer **403** with the same message shape as `OrderBulkController` uses for a missing permission.
- Tests for each with a custom role that has only `orders.view` + `orders.edit`; Sales staff (has all three) still works.

### R54: on Railway, review photos are lost at every redeploy

`Services/ReviewWriter.php:196-197` saves review photos on the `local` disk (`storage/app/private`); `docs/DEPLOY_RAILWAY.md:172` mounts the only volume at `storage/app/public`.

- Mount the volume at `/var/www/html/storage/app` (covers `public`, `private` and backups), and update `docs/DEPLOY_RAILWAY.md`, `docs/DEPLOYMENT.md:66`, `backend/README.md:369` and any Docker / start script that creates or links the folders (`storage:link`, `mkdir`) so the public link still works with the new mount. Check every other disk in `config/filesystems.php` that holds data (backups, invoices, imports) is under the same mount, and say so in the docs.
- No code test needed unless a script changes; if one does, test it.

## Builder B: admin, sign-in service and the browser suite

### R48: "Refund this return" tells staff to pay back by hand when the provider refunds

`admin/src/pages/ReturnsPages.jsx:317` passes only `{ number }` to `RefundDialog`; the dialog needs the full order (`components/OrderActionDialogs.jsx:277-321`: payment provider, currency, gift card and points).

- The return page loads the order (`getOrder`, needs only `orders.view`) and passes it to the dialog; while it loads, the *Refund this return* button waits (disabled with a short label); if loading fails, an error with a retry, never the dialog with a partial order.
- Check every other place that opens `RefundDialog` (or any dialog in `OrderActionDialogs.jsx`) with a partial order, and fix it the same way.
- Tests: a return on an SSLCommerz order shows the provider text, not "return the money yourself"; a gift card / points split shows; an old USD order shows `$`.

### R49 (admin + sign-in service part)

- Products → Import: an **"Also update stock levels"** checkbox (off by default) sent as `update_stock`; the dry-run result lists **stock changes** (SKU, name, today → in file) with a note: "Stock in the file is ignored unless you tick *Also update stock levels*". Bangla wording in the i18n files (add to `docs/I18N.md`).
- The sign-in service passes `update_stock` through and returns `stock_changes` / `update_stock` (allow-lists, proxy test).
- Admin tests.

### R41 (admin check)

On an order on hold (`payment_status: review`) that is cash on delivery with an advance, the *Invoice* dialog must not say it records the whole order total: show the advance amount (use the fields the order answer already has; if it has none for this, ask the lead before adding one).

### Browser suite

Extend `e2e/bugfixes.mjs` with a **phase 29** part (same clean-up rules: everything made is removed, an interrupted run's leftovers are found and removed at the next start):

- R48: a return on an order paid through a provider (use an order the suite can make offline, e.g. the stand-in path other suites use, or set the order's provider fields with tinker as other suites do) → *Refund this return* shows the provider wording.
- R49: export → change a stock cell → import dry run lists the stock change and keeps stock; ticking the box applies it; the product's stock is put back at the end.
- R64: a throwaway role with only *View orders* + *Change status* gets the refusal on *mark paid*; the role and its test admin are removed at the end.

## Docs (lead)

README progress row (B35), an SQA_REPORT section, LEARNING_LOG, this contract marked built, `docs/I18N.md` for new Bangla words, REVIEW_2026-12-04 statuses for the eight rows.
