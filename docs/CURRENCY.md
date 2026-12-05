# Store currency: charging in taka (BDT)

BuyNest charges in **one store currency**, set by the deployment, not by an admin
switch. Prices in the database have no currency of their own: `19.99` simply means
"19.99 in the store currency". So changing the currency also means changing every
stored price, and the two must happen together. This page explains how.

## What the setting does

| Variable | Meaning |
| --- | --- |
| `BUYNEST_CURRENCY` | ISO 4217 code, default `USD`. Known formats: `USD $`, `BDT ৳`, `EUR €`, `GBP £`, `INR ₹`, `CAD CA$`, `AUD A$` (2 decimals, symbol before the amount: `৳1,250.00`). |

With `BUYNEST_CURRENCY=BDT`:

- The storefront, the admin, emails, PDFs and reports write money as `৳1,250.00`
  (`GET /api/v1/store` → `currency: { code, symbol, decimals }`).
- **Stripe** charges in taka (Stripe supports BDT). `STRIPE_CURRENCY` no longer exists.
- **PayPal** is unavailable (PayPal doesn't accept BDT): hidden in the store, refused at checkout.
- Try SSLCommerz with a free sandbox store first: [SANDBOX.md](SANDBOX.md#1-sslcommerz-bkash-nagad-cards-free-sandbox).
- **SSLCommerz** (bKash, Nagad, Rocket, Upay, cards) works once `SSLCOMMERZ_STORE_ID` and
  `SSLCOMMERZ_STORE_PASSWORD` are set and staff turn it on in Settings → Checkout → payment methods.
- Display currencies (Settings → Currencies) are relative to taka.

**Orders keep their own currency** (`orders.currency`). An order placed in dollars stays in
dollars on its page, invoice, credit memo, PDF and emails after the switch, and reports add
up money per currency (the store currency first, the rest listed separately). Gift cards
keep theirs too: a dollar card can't pay for a taka order.

## Switching an existing store from dollars to taka

You need a maintenance window of a few minutes. Shoppers shouldn't be checking out while
prices change.

1. **Back up the database.**
   ```bash
   php artisan buynest:backup
   ```
   Check that it finished (Admin → System → Backups, or the command's output).

2. **Choose the rate and the rounding.** The rate is how many taka one dollar is worth
   (say `110`). Prices are rounded to whole taka by default; `--round=5` or `--round=10`
   gives tidier prices, `--round=0.01` keeps the paisa. Gift card balances are always
   converted to the paisa, so no customer loses money to rounding.

3. **Set the currency** in the environment (`.env` locally, the service's variables on
   Railway) and reload the configuration:
   ```bash
   BUYNEST_CURRENCY=BDT
   php artisan config:clear   # or config:cache in production
   ```
   From here until step 5 the shop shows dollar amounts with a taka sign, so do steps 3 to 5
   together.

4. **Rehearse with a dry run.** Nothing is saved; it prints how many rows would change and
   a few before/after examples:
   ```bash
   php artisan buynest:currency:convert BDT --rate=110 --dry-run
   ```

5. **Convert for real.**
   ```bash
   php artisan buynest:currency:convert BDT --rate=110 --round=1
   ```
   Everything happens in one database transaction, is recorded in the `currency_conversions`
   table, and appears in the admin's audit log (`currency.converted`).

6. **Clear the caches** so nothing serves old prices:
   ```bash
   php artisan optimize:clear
   ```

7. **Check the shop**: a product page, the cart (free-shipping progress), checkout (shipping
   prices, SSLCommerz offered, PayPal gone, the COD fee), a coupon with a fixed amount, Settings →
   Shipping, Payment methods → Cash on delivery, Marketing → Welcome coupon and Settings → Reward
   points in the admin, and an old order (still in dollars).

## What the command converts

Multiplied by the rate and rounded to `--round`:

- products: price; gift card products: their fixed amounts and the custom minimum/maximum
- product variants: price (where a variant has its own)
- catalog price rules with a **fixed** amount (percentages stay)
- coupons and cart price rules: fixed amounts and minimum subtotals
- shipping table rates: price and subtotal bands (the delivery zones' charges are table rates too)
- settings: standard / express / next-day shipping prices, the free-shipping threshold
- settings (since phase 27): the cash on delivery fee and order limit (an empty limit stays
  empty), and the welcome coupon's amount when it is a fixed amount (a percentage stays) and its
  minimum subtotal (an empty minimum stays empty). Welcome codes already sent are coupons, so
  they are converted with the coupons above.

Reward points (since phase 27): customers keep the same cashback and their points keep their value.

- the **value of a point** is multiplied by the rate (4 decimals, not rounded to `--round`):
  `0.0100` dollars → `1.1000` taka, so a balance of 500 points stays worth $5 = ৳550;
- the **earn rate** (points per 1.00 spent) is divided by the rate, kept to 6 decimals:
  `1.00` point per dollar → `0.009091` points per taka. A ৳11,000 order (was $100) still earns
  100 points, worth ৳110: 1% back before and after. An earn rate of 0 stays 0; a rate that
  would round to 0 becomes the smallest one (`0.000001`), so earning stays on.
- the dry run prints both settings before and after, and the cashback before and after
  ("Reward points give back 1.00% of the money spent before and 1.00% after.").
- Settings → Reward points accepts up to 6 decimals for the earn rate; the storefront says a
  small rate as "1 pt for every ৳110.00".
- points themselves (balances, history, the sign-up and review bonuses, the fewest points to
  use) and the share of an order points may pay don't change.

Also changed:

- every gift card in the old currency, also spent ones (since phase 29, R42: a refund onto a
  spent card then lands in taka): balance and initial amount become taka, to the paisa, with a
  transaction note on each card ("Currency changed: 25.50 USD → 2805.00 BDT (rate 110)."). A
  card an older switch left in dollars is converted the same way the next time money goes
  onto it (a refund, a cancelled order, a staff adjustment)
- saved carts' subtotals (used by cart reminder emails)
- display currency rates (divided by the rate, so they stay right relative to taka); a
  display currency equal to the new store currency is switched off

**Never touched:** orders, their items, invoices, credit memos, refunds, payment records,
gift card and reward point history, reports. They are history and keep their own currency
(a return's refund too: since phase 27 the return answers carry the order's currency).

**Not money, so not converted:** percentages (tax rates, percent coupons and price rules,
product and customer group discounts, the share of an order points may pay), points, the COD
advance setting (it is a choice, "none" or "the delivery charge"; the amount comes from the
converted delivery charges and fee). Courier payouts have their own currency.

**Check by hand after the switch:** amounts typed into texts (home page, content pages, email and
SMS templates, product descriptions, e.g. "free delivery over $50") can't be converted
automatically. Gift card products accept amounts up to 1,000,000 in the admin, so a converted
amount (a $100 card becomes ৳11,000) saves as it is; only an amount above ৳1,000,000 would have to
be lowered before that product can be saved again.

## Safety rules

- The command refuses to run unless `BUYNEST_CURRENCY` already equals the target, so the code
  and the data always change together.
- It refuses a second run for the same target currency (the prices would be multiplied
  twice). If a conversion went wrong, restore the backup from step 1 instead of converting back.
- `--from` names the currency the prices are in now. By default it is the last conversion's
  target, or `USD` when there was none.

## Development

The local development database stays in dollars (the browser suites expect it). The tests
cover taka with their own data (`tests/Feature/StoreCurrencyTest.php`,
`tests/Feature/SslCommerzPaymentTest.php`). The browser suite `e2e/taka.mjs` runs its own API
with `BUYNEST_CURRENCY=BDT` and a stand-in SSLCommerz.
