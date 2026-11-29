# Phase 26 contract: fixing the serious and security bugs (review R1, R2, R4, R5, R11, R20)

**Status: built (2026-11-29).** Asked by the owner ("fix the bugs") after the full project review, [docs/REVIEW_2026-11-29.md](../REVIEW_2026-11-29.md). This phase fixes the five serious bugs that aren't about currency (R3 goes with the currency bugs in phase 27) plus two security bugs (R11, R20). Every fix comes with a test that fails before the fix and passes after it.

## Ground rules (every builder)

- **Fix only what's listed.** No refactors beyond what the fix needs. Existing answers keep their fields; existing tests keep passing (change an existing test only when it asserted the buggy behaviour, and say so).
- **A test first:** write the test that shows the bug, see it fail, then fix.
- No real outside calls. Never read or edit `.env` / `.env.local`. Agents never run state-changing git commands. No 0-byte files. Never change or delete `admin@buynest.test`, `customer@buynest.test` (Ava), `shopper2@buynest.test` (Ben); never enable two-step sign-in.
- Use the project's PHP and Node (`export PATH="/var/www/Buynest/.tools/bin:$PATH"`), run artisan with `env -u AI_AGENT`, and on the shared dev database only forward `migrate`.
- Only the lead runs browser suites.

## R1: one shared limit blocks every sign-in renewal (backend)

`App\Providers\AppServiceProvider` `auth` limiter: the second limit is keyed `'email:'.path.'|'.email`, and renewals (`auth/refresh`, customer and admin) carry no email, so every renewal in the world shares one bucket.

- The per-email limit applies only when the request has an email. A request with a `refresh_token` and no email is limited per refresh token instead (`'refresh:'.path.'|'.sha256(token)`, same per-minute number), so one stolen or junk token can't be hammered and nobody else is affected. The per-visitor (IP) limit stays as it is for all.
- Tests: many renewals with junk tokens (from different addresses) don't stop a real customer's renewal (200); the same for the admin renewal; the per-email limit on sign-in / codes still works (existing tests).

## R2: signing up again overwrites a real, unconfirmed account (backend)

`CustomerAuthController::register` overwrites any unconfirmed customer's name, phone, password and language before the email is proven.

- Only an **abandoned sign-up** may be overwritten: unconfirmed **and** not created by staff, never signed in, no orders (the same test as `MyAccountController::isRealAccount`; move it to one shared place, e.g. `Customer::isRealAccount()`, and use it in both).
- A real but unconfirmed account (staff-created, or email changed by staff): `register` changes nothing and answers like a confirmed account does today (422 on `email`: "An account with this email already exists. Sign in, or reset your password."). Staff-created customers set their password through the existing reset / set-password code flow; check that flow still works for them (test).
- Tests: the takeover path from the review (staff changed the email → register with a new password → the stored password, name and phone are unchanged; the old password still works after the owner confirms); a staff-created account; an abandoned sign-up is still overwritten as today (existing tests).

## R4: Sales staff can't add products to a phone order (backend + check admin)

`GET products` needs `products.view|coupons.view|price_rules.manage` and `GET products/{id}` needs `products.view`; the seeded *Sales staff* role has `orders.create` but none of those.

- Add `orders.create` to both routes' permission lists (as was done for `coupons.view`). Check that the admin's Create order page then works with exactly the Sales staff permissions (the product search, the variant picker, and anything else it calls: delivery zones, shipping methods, customer lookup, coupons). Fix any other call on that page that the role can't make, the same way (least access: only the read the page needs).
- The admin must not show product *editing* to that role (it doesn't have `products.edit`); the menu entry "Products" stays hidden (it needs `products.view`).
- Tests: backend: an admin with exactly the seeded Sales staff permissions gets 200 from `GET products?search=` and `GET products/{id}`, and still 403 on `PATCH products/{id}`. Admin unit test: Create order with the Sales staff permission list can search and add a product.

## R5: saving a product puts back the old stock number (admin)

`ProductFormPage` sends every field on save, including `stock` as loaded when the page opened; `ProductVariants` sends each row's `stock` the same way. The API's PATCH writes what it is sent.

- The product form sends **only the fields the staff member changed** (react-hook-form `dirtyFields`, the way `CustomerDetailPage`'s account tab does), plus the parts already sent only when changed (specifications, links, Bangla). A new product still sends everything. Saving with nothing changed sends nothing and says so (or sends an empty PATCH that the API accepts: pick the existing pattern).
- Variant rows: send `stock` (and each other field) only when that row's field changed.
- After a save, the form takes the saved values as its new starting point (so a second save doesn't resend the first change).
- Tests (admin unit): change the name only → the PATCH body has no `stock`; change the stock → it has `stock`; variant row: change the price only → no `stock` for that row; second save after a first one doesn't resend.

## R11: staff who manage staff can give themselves more power (backend + admin messages)

`RoleController::store/update` and `AdminUserController` let a non-Owner with `admins.manage` edit their own role or create roles with any permission; they could also create a new admin account with a strong non-Owner role and sign in as it.

Rules for **non-Owners** (Owners keep full control):

- They can't edit **their own role** (403 with a plain message: "You can't change the permissions of your own role. Ask an Owner.").
- When creating or editing a role, they can only grant permissions they hold themselves (422 on `permissions`: "You can only give permissions you have yourself: <labels>."). Removing permissions is allowed.
- When creating an admin or changing an admin's role, they can only give a role whose permissions are all ones they hold (422 on `role_id`: "You can only give a role whose permissions you have yourself."). The existing Owner-role rule stays.
- The audit log keeps recording role and admin changes as today.
- Admin: the Roles and Admin users pages show these messages beside the field (check the existing 422/403 handling; add only what's missing).
- Tests (backend): each refusal; an Owner can still do all of it; a non-Owner can still create a role with a subset of their own permissions and give it to a new admin.

## R20: the SMS log shows working confirm links (backend)

The one-tap confirm link (`{store}/c/{token}`) is saved in full in `sms_messages.body`, shown at `GET sms/messages` (`orders.view`) and kept in backups.

- Send the real text, but **store** it with the token masked: `{store}/c/••••••` (the last 4 characters of the token may stay, to tell links apart, but nothing usable). The retry job (`buynest:sms:retry`) must still send a working link: it builds the text again from the order (a new token, hash replaced on the order, as a new link would be) instead of resending the stored body, **or** the token is kept elsewhere encrypted. Pick the simpler correct one and say which.
- A forward migration masks the links in existing `sms_messages` rows (only the `/c/<token>` part).
- Tests: the sent text has a working link; the stored body and the API answer don't; a retried text still has a working link; the migration's masking function on sample bodies (English and Bangla).

## Browser suite `e2e/bugfixes.mjs` (added to `run-all.mjs`)

- R4: a throwaway admin with the **Sales staff** role signs in, opens Create order, searches a product, adds it, and places a cash on delivery phone order for a throwaway customer (or Ben's addresses only if no throwaway is possible); then it is cancelled. Clean-up deactivates the throwaway admin and removes what it created the way other suites do.
- R5: as the admin, open a product with stock N; change its stock through the API to N−1 (as a sale would); change only the product's name in the open form and save; the stock is still N−1 (API). Clean-up puts the name and stock back.
- R11: a throwaway admin whose role has `admins.manage` but isn't Owner: editing its own role is refused with the message; giving a new role a permission it lacks is refused.
- R1 and R2 and R20 are covered by backend tests (the browser can't send renewals from many addresses or read the database safely).

## Docs

README progress row (B32), SQA_REPORT "Phase 26" section, LEARNING_LOG entry, this contract marked built, and the Status column in `docs/REVIEW_2026-11-29.md` (R1, R2, R4, R5, R11, R20 → "fixed in phase 26").

## Changes made while building (backend)

- **R1:** a request with neither an email nor a refresh token (e.g. `orders/{number}/pay` by a signed-in customer) keeps the old second key (`email:<path>|`), which is per order because the path holds the order number. Only renewals moved to the per-token key.
- **R2:** `Customer::isRealAccount()` is the shared test (MyAccountController uses it too). Sign-up for a real account sends no code and changes nothing.
- **R11:** the 403 for editing your own role also carries `code: "own_role"`, and it covers any change to that role (name and description too), not only its permissions. One more way up was closed the same way: a non-Owner can't **reset the password** of an admin who has permissions they lack (422 on `admin`: "You can only reset the password of an admin whose permissions you have yourself."), because a new password lets them sign in as that admin. One existing test asserted the old behaviour and was changed (`AdminUsersTest::test_only_an_owner_can_make_owners_or_change_them`: a manager holding only `admins.manage` could give someone the Marketing role).
- **R20:** retries **build the confirmation text again** from the order (a new token, its hash and 72-hour expiry replaced on the order, the row's text, segments and encoding updated, masked). Nothing secret is kept anywhere. Segments and encoding are measured on the text as sent (the masked "•" would otherwise make an English text Unicode). The dev SMS inbox (`/dev/sms`, `/dev/sms/latest`, local and testing only) shows the text as sent from a one-day cache copy (the cache store, `database` in development), so `e2e/sms.mjs` can still read the link. The `sms_messages` row never holds it.
- **R4:** the Create order page reads Settings only with `settings.view` (existing admin behaviour), so for Sales staff the country isn't pre-filled with the store's default and is a free-text field. That isn't a 403, so the backend has no change for it (see the report to the lead).
