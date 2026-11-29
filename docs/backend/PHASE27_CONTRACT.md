# Phase 27 contract: the money and currency bugs (review R3, R6, R7, R8, R13, R14, R15, R24, R26)

**Status: built (2026-11-30).** Asked by the owner ("you should start fixing") after phase 26. These are the bugs from [docs/REVIEW_2026-11-29.md](../REVIEW_2026-11-29.md) that touch money, and the ones that must be fixed **before the store switches to taka** (`php artisan buynest:currency:convert`, [docs/CURRENCY.md](../CURRENCY.md)). R26 (the request-limit deadlock) is included because it can fail a "Place order".

## Ground rules (every builder)

- **Fix only what's listed**; existing answers keep their fields; change an existing test only when it asserted the buggy behaviour, and say so.
- **A test first:** write the test that shows the bug, see it fail, then fix.
- **Money in whole cents** through `Pricing`; never add amounts of different currencies.
- No real outside calls (`Http::fake()` + `Http::preventStrayRequests()`). Never read or edit `.env` / `.env.local`. Agents never run state-changing git commands. No 0-byte files. Never change or delete the demo accounts (`admin@buynest.test`, Ava, Ben); never enable two-step sign-in. **Never run the currency conversion against the dev database** (tests only).
- Use the project's PHP and Node (`export PATH="/var/www/Buynest/.tools/bin:$PATH"`), artisan with `env -u AI_AGENT`, only forward `migrate` on the dev database.
- Only the lead runs browser suites.

## Builder A: the currency switch and the request limits

### R3: the switch makes reward points ~110× too generous

`ConvertCurrency` multiplies `rewards_point_value` by the rate but keeps `rewards_earn_rate` (points per 1.00 of the store currency).

- After the switch, **the cashback percentage is the same as before** (earn rate × point value unchanged as a share of the money spent) **and points customers already hold keep their value** (a point worth $0.01 is worth ৳1.10 after `--rate=110`). So the point value is multiplied by the rate (as today) and the earn rate is divided by it.
- Check the stored precision of `rewards_earn_rate` (today `Pricing::toCents`, 2 decimals): 1 ÷ 110 needs more. Store it with enough precision (at least 4 decimals) everywhere it is read, validated (`Settings::rules`), shown (admin Settings → Rewards; the storefront's "earn N points" texts) and used (`RewardPoints`), so the cashback stays within 1% of the old one. If a cleaner equivalent exists (for example keeping points per 100 taka), propose it in the contract's "Changes made while building" and use it only if the owner-visible meaning stays obvious.
- The dry run (`--dry-run`) shows the old and new earn rate and point value, and the cashback percentage before and after.
- Tests: with the defaults and `--rate=110`, a ৳11,000 order earns points worth ৳110 (±1%), not ৳12,100; an existing balance keeps its value; the admin Settings → Rewards answer and validation accept the new precision.

### R15: the switch leaves other money settings in the old currency

- Convert, with `--round` like the shipping prices: `cod_fee`, `cod_max_order_total`, the welcome coupon's fixed value and minimum subtotal (`welcome_coupon_*`), and **every other stored money amount** the command misses: list every setting and table column that holds money in the store currency (grep `Settings::DEFAULTS`, migrations with `decimal(`/`_cents`, gift card limits, cart rules / coupons with fixed amounts and minimums, catalog price rules with fixed amounts, delivery zone prices and free-shipping thresholds, COD advance, shipping rates) and either convert it or write in the contract why not (for example: percentages, points, orders and documents which stay in their own currency).
- Tests: each newly converted amount, in the dry run and the real run.

### R24: a refund on an old return shows in the new currency

`ReturnResource` gives neither the order's nor the credit memo's currency, so the sign-in service's mapper (`frontend/server/shop/customer.js:118`, `credit_memo.currency ?? order.currency`) falls back to the store's current currency.

- Add `currency` to the return answer's `order` block (and the credit memo's, if it has one), for the customer and admin return answers. Proxy test in `frontend/server` that a USD return after the switch keeps USD; backend test of the field.

### R26: request counting can deadlock and fail a request

Laravel's rate limiter on the `database` cache store does `insert ignore into cache … :timer`; two first requests for the same key at the same moment can deadlock in MySQL (SQLSTATE 40001 / 1213), and the request fails with a 500. Seen 13 times in 3 days of test logs; once on a guest's "Place order". Production uses the same store.

- Make a deadlock in the limiter's cache writes **retry** (a few times, with a short random wait) instead of failing the request. Keep the database store (production needs a shared store; Redis isn't free hosting). Choose the smallest correct place: e.g. a `DatabaseStore` subclass registered as the `database` driver whose `add` / `increment` / `put` retry on 40001, or a `RateLimiter` binding that retries `hit`. It must not hide other database errors.
- Tests: a store whose first `add` throws a 40001 `QueryException` → the request still answers normally; a non-deadlock error still fails.

## Builder B: checkout, payments and refunds

### R6: gift card money and points stuck on a refused COD order with an advance

Once a COD order's online advance is invoiced, the order can't be cancelled ("has been invoiced") and refunds are capped at the money invoiced; the gift card amount and points used are never invoiced, so they can't come back.

- A cash on delivery order whose only invoices are **advances**, all **fully refunded** (credit memos), can be **cancelled** by staff: the cancel then releases the gift card amount and points exactly as cancelling an unpaid order does (stock back, coupon use back), once. Cancelling such an order **with** an unrefunded advance is refused with a plain message ("Refund the advance first, then cancel the order."). Orders with a non-advance invoice keep today's rules.
- Admin: the order page offers **Cancel order** in that case (check how the button is hidden today; show it with the same rule, from a field in the order answer if needed, e.g. `can_cancel`). The browser check for this can be added to `e2e/bugfixes.mjs` (a "phase 27" part) if the admin page changes.
- Tests: the review's scenario (৳1000, gift card ৳500, advance ৳120 paid through SSLCommerz, refused parcel): refund the advance → cancel → gift card balance back to its full ৳500 more, points back, stock back, the order cancelled; cancel before refunding → refused; doing it twice changes nothing.

### R7: an order waits for payment forever when the payment page can't be opened

`startCheckout` counts the attempt (and for SSLCommerz/PayPal records the provider) before calling the provider; if the provider refuses or can't be reached, `payment_expires_at` stays null and no expiry job ever cancels the order, so it keeps its stock.

- Set the payment window (`payment_expires_at`) **before** calling the provider (or also on failure), for Stripe, PayPal and SSLCommerz, so the existing expiry jobs pick such an order up. Stripe has no expiry job today (it relies on Stripe's `checkout.session.expired` webhook): add the smallest sweeper that cancels a Stripe order still waiting for payment with **no checkout session** after its window (asking Stripe first only if a session id exists, like the others do), scheduled like the PayPal / SSLCommerz ones.
- Tests: for each provider, the provider refuses the session (`Http::fake` 4xx/5xx) → the order has an expiry; after it, the job cancels it and the stock comes back; an order with a live session is not touched before its window.

### R8: gift card refunds mix currencies after the switch

`GiftCards::release` and `refundTo` add the order's `gift_card_amount` (order currency) straight onto the card balance (card currency, converted by the switch).

- When the order's currency differs from the card's: convert with the rate the switch recorded (the currency conversion log / `currency_rates`, or the card's conversion transaction note; find what exists) and round to the cent; record the conversion in the card's transaction note. If no rate can be found, refuse with a staff notification instead of guessing.
- Tests: a USD order paid partly with a card that was then converted to BDT at 110 → refund / cancel adds ৳1,100.00 for $10.00; same currency → unchanged behaviour.

### R13: "once per customer" coupons can be used twice

`Coupon` counts a signed-in customer's uses by `customer_id` only (guest uses with the same email don't count), and the count is a plain read (two checkouts at once can both pass).

- Count uses by `customer_id` **or** the order email (lower-cased), for guests too; and read the count **after** locking the coupon row (`lockForUpdate` is already taken in checkout: make sure the count runs inside that lock with a locking read, or add a unique guard for limit-1-per-customer codes). Same for the "first order only" check.
- Tests: guest use then signed-in use with the same email → refused; two checkouts at the same moment (simulated with the lock order) → only one succeeds.

### R14: the COD fee stays on an order paid in full by gift card or points

- When checkout switches the payment method away from `cod` (gift card or points cover everything), the order is priced **without** the COD fee (and without the COD advance). The cart quote the shopper sees must agree (no "prices changed" on submit).
- Tests: a COD cart fully covered by a gift card → order total has no COD fee, `cod_fee` 0/null, the quote equals the order.

## Storefront / admin

Only what the fixes need: the R24 proxy test; the R6 Cancel button; the R3 earn-rate field precision in Settings → Rewards and any storefront text that prints the earn rate. Each with unit tests.

## Docs

README progress row (B33), SQA_REPORT "Phase 27" section, LEARNING_LOG entry, `docs/CURRENCY.md` (what the switch now converts, the earn rate), this contract marked built, the Status column in `docs/REVIEW_2026-11-29.md`.

## Changes made while building (builder A)

- **R3, the earn rate's precision: 6 decimals**, kept in millionths (`RewardPoints::earnRateMicros()`, points = floor(cents × millionths ÷ 10^8), whole numbers, no overflow). 4 decimals weren't enough: 1 ÷ 110 = 0.0091 gives 1.001% instead of 1%, and a rate of 0.50 ÷ 110 = 0.0045 is already 1% off; with 6 decimals (0.009091, 0.004545) the cashback stays within 0.01%. The API writes it with at least 2 decimals and trailing zeros removed (`"1.00"`, `"1.50"`, `"0.009091"`), so every existing answer is unchanged. The "points per 100 taka" idea was not used: it would change the meaning of the setting and its API name. Instead the storefront says a rate below 1 as "1 pt for every ৳110.00" (`earnRule()`, the account's Reward points page), and the admin's example spends enough for about 100 points ("৳11,000.00 of eligible spend earns 100 points, worth ৳110.00 on a later order (1.00% back)"). The product page's "Earn about N points" counts like the server (whole numbers). Validation: `rewards.earn_rate` `decimal:0,6` (API, sign-in service, admin form).
- **R3, the switch:** point value × rate (4 decimals, as before), earn rate ÷ rate (6 decimals, halves up); 0 stays 0, a rate above 0 never becomes 0 (at least 0.000001). The dry run and the real run print both, and "Reward points give back 1.00% of the money spent before and 1.00% after.". Every setting the switch changes is now listed in the report (before: three examples).
- **R15, the inventory of stored money and what the switch does with it:**

  | Where | What | Done |
  | --- | --- | --- |
  | `products` | `price`, `gift_card_amounts`, `gift_card_min_amount`, `gift_card_max_amount` (deleted products too) | converted, `--round` (already) |
  | `product_variants` | `price` | converted (already) |
  | `catalog_rules` | `amount` of **fixed** rules | converted (already); percent rules: a percentage |
  | `coupons` (cart rules, staff codes, welcome codes already sent) | `value` of **fixed** coupons, `min_subtotal` of all | converted (already); percent / free shipping / buy X get Y values aren't money |
  | `shipping_rates` (table rates and the delivery zones' charges) | `price`, `min_subtotal`, `max_subtotal` | converted (already) |
  | settings | `standard_price`, `express_price`, `next_day_price`, `free_shipping_threshold` | converted (already) |
  | settings | `cod_fee` | **converted now**, `--round` |
  | settings | `cod_max_order_total` | **converted now** when set (empty = no limit stays empty) |
  | settings | `welcome_coupon_value` | **converted now** when `welcome_coupon_type` is `fixed`; a percentage stays |
  | settings | `welcome_coupon_min_subtotal` | **converted now** when set |
  | settings | `rewards_point_value` | × rate, 4 decimals (already) |
  | settings | `rewards_earn_rate` | **÷ rate now**, 6 decimals (R3) |
  | `gift_cards` | `balance`, `initial_balance` (cards with a balance in the old currency) | converted to the cent, `currency` changed, a note in the card's history (already) |
  | `customer_carts` | `subtotal` (cart reminders) | converted to the cent (already) |
  | `currency_rates` | `rate` (display currencies) | ÷ rate (already) |
  | settings | `cod_advance` (`none` / `delivery_charge`), `cod_zones`, `rewards_min_redeem`, `rewards_signup_bonus`, `rewards_review_bonus`, `rewards_max_percent`, `tax_rates`, `welcome_coupon_valid_days` | not money (a choice, points, percentages, days) |
  | `products.discount_percent`, `customer_groups.discount_percent`, `order_items.discount_percent` / `group_discount_percent` | percentages | not money |
  | `customers.reward_points`, `reward_transactions` | points | not money (the point value keeps their worth) |
  | `orders` (totals, `gift_card_amount`, `reward_points_amount`, `cod_fee`, `advance_*`, `cod_due`, `cod_collected`, courier `*_cents`, `applied_rules`, `payment_details`), `order_items` (prices, `discount_amount`, `gift_card`), `invoices`, `credit_memos`, `credit_memo_items`, `coupon_redemptions.discount`, `gift_card_transactions`, `payment_events` | history | never converted: in the order's (or the card's) own currency |
  | `courier_payouts` | `amount`, `fees` | have their own `currency` column |
  | `currency_conversions` | `rate`, `rounding` | the switch's own log |

  Not stored amounts, but found on the way (not changed, for the lead / owner): the admin accepts gift card product amounts only up to 10,000 (`ProductController` rules `gift_card_amounts.*`, `gift_card_min_amount`, `gift_card_max_amount`): after the switch a $100 card (৳11,000) or a $500 custom maximum (৳55,000) must be lowered before the product can be saved. Other caps (product price 1,000,000, staff gift cards and the money settings 100,000, the welcome coupon 100,000) are wide enough for taka. Amounts typed into texts (home page, pages, email / SMS templates) can't be converted: CURRENCY.md asks to check them by hand.
- **R24:** `currency` added to the return answer's `order` block and to its `credit_memo` (the order's currency, like `CreditMemoResource`), for customers and staff. The sign-in service already preferred them; its proxy test now covers a dollar refund after the switch. The admin's return page shows no refund amount, so it needed nothing.
- **R26:** `App\Cache\RetryingDatabaseStore` (a `DatabaseStore` subclass) is registered as the `database` cache driver (`AppServiceProvider::register`, `Cache::extend`); `add`, `put`/`putMany` and `increment`/`decrement` try a write again up to 3 times in all, after 5–25 ms × the try number, only for SQLSTATE 40001 / MySQL 1213 and only outside an open transaction (MySQL rolls the whole transaction back, so its owner must see the error). Every other error is thrown at once. The limiter itself is unchanged; the settings and other database-cache writes get the same protection.

## Changes made while building (builder B, recorded by the lead)

- **R6, where an advance refund goes:** on an order whose only invoices are advances, a refund goes back through the provider that took the advance (SSLCommerz), not to points or the gift card first; the refund form offers nothing to the gift card or points there. The gift card and points come back when the order is cancelled.
- **R6, the order stays open after the advance is refunded:** payment status becomes "refunded" but the order status is kept, so staff can then cancel it (a closed order can't be cancelled).
- **R6, cancelling a refused parcel:** a shipped cash on delivery order whose latest parcel the courier reported **returned or cancelled** can be cancelled, under the same money rule (this also covers such orders without an advance, which could never be cancelled before). A shipped order whose parcel hasn't come back keeps today's message. One rule decides everywhere: `Order::cancelProblem()` (null when staff may cancel); the order answer has `can_cancel` (admin: `canCancel`), and the order page says "Refund the advance first, then cancel the order." when that's what's missing. No browser check: an advance needs SSLCommerz, whose keys browser runs keep empty; backend and admin unit tests cover it.
- **R7:** each provider sets the payment deadline and clears the old payment page link before calling the provider. New command `buynest:payments:expire-stripe` (every 5 minutes): no session → cancelled; a session → Stripe is asked first (paid → recorded; open → left; expired or not found → cancelled; Stripe unreachable → next run).
- **R8:** the rate comes from the `currency_conversions` table the switch writes (or 1 ÷ the reverse rate), rounded to the cent; the card's transaction note records it. No recorded rate: a refund is refused with a message before any provider is called; a cancel goes through without crediting the card and staff get a `payment_problem` notification.
- **R13:** uses are counted by account, order email or account email (lower-cased), as locking reads after the coupon row is locked (the first-order check as two locking reads, by customer and by email, each on its own index). `Checkout::place` retries its database transaction up to 3 times on a deadlock (emails and texts are sent after it).
- **R14:** `Pricing::quote` prices points and the gift card again without the COD fee; when they cover everything, that version is used (cart and checkout agree).
