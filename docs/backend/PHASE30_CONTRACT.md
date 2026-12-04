# Phase 30 contract: security and test-safety bugs (R36, R38, R53, R55–R59, R62, R63, R69)

**Status: planned (2026-12-04).** Asked by the owner ("resolve all of those step by step"). Groups 2 and 3 of [docs/REVIEW_2026-12-04.md](../REVIEW_2026-12-04.md#suggested-order): security, and making sure a test run can never cost money or wipe data.

## Ground rules (every builder)

Same as [phase 29](PHASE29_CONTRACT.md#ground-rules-every-builder). Builder C changes scripts that start servers: it may run them only with `--help` / syntax checks (`bash -n`), never start a second API, MySQL or tunnel.

## Builder A: backend

### R62: someone can take over a new account while its owner is signing up

`Api/V1/CustomerAuthController.php:48-52` replaces a pending (never confirmed) sign-up's details and password; `:63-90` confirms with email + code only, so the account gets whatever password was written last.

- When `register` replaces an existing pending sign-up, it: deletes every live sign-up code for that email, marks the account as replaced (a new nullable column, e.g. `customers.signup_replaced_at`), and sends a new code (the usual resend wait applies: within it, answer **422** "Wait N seconds before signing up again with this email" and change nothing).
- `verify-email` accepts an optional **`password`**. For an account that was never confirmed: if `password` is given it must match (else 422 on `password`: "This sign-up was changed after you started. Sign up again."); if the account was **replaced** and no `password` is given, answer 422 on `password` ("Enter the password you chose when signing up."). A confirmed account (email change, etc.) is unchanged.
- Confirming clears `signup_replaced_at`.
- Tests: victim signs up (P1) → attacker signs up again (P2, after the wait) → victim's old code is refused; victim's new code with P1 → refused with the "changed" message; with P2 only the inbox owner has the code; attacker signs up first, victim signs up → victim confirms with code + P1 → signed in, password is P1; a fresh sign-up still confirms without `password` (older suites do this).

### R63: staff two-step codes can be guessed once the password is known

`Services/TwoFactor.php:38` (5 tries per challenge) and `:256-270`; each password sign-in makes a new challenge.

- Count **wrong two-step codes per staff member** over a rolling hour (cache, like the other limiters). At **10**, two-step sign-in for that account is refused for an hour ("Too many wrong codes. Try again in N minutes"), even with a right code, also for recovery codes.
- On reaching the limit, once per lock: an audit entry, an admin notification for Owners ("Many wrong sign-in codes for {name}"), and an email to that staff member if the project has a security-email pattern (otherwise skip the email and say so in the report).
- Tests: 10 wrong codes over several challenges → the 11th (right) code refused; after the hour (travel time) it works; the notification is made once.

### R69: customer password-reset codes can be guessed slowly

`Services/OneTimeCodes.php` (5 tries per code, a new code every 60 s).

- Count wrong codes **per email and purpose** over 24 hours; at **20**, no new codes are sent and codes are refused for 6 hours (the answers stay the same as for an unknown email where the endpoint already hides that, e.g. resend is always 200).
- Tests: 20 wrong reset codes across several codes → the next right code is refused and no email is sent; after 6 hours it works.

### R57: backend tests depend on the local `.env`

`backend/phpunit.xml:21-59`, `tests/TestCase.php`.

- Pin in `phpunit.xml` with `force="true"`: empty `PAYPAL_*`, `SSLCOMMERZ_*`, `STEADFAST_*`, `PATHAO_*`, `SMS_*` keys (every provider key `dev.sh` hides, plus PayPal and Stripe), `BUYNEST_CURRENCY=USD`, `APP_ENV=testing`, `DB_DATABASE=buynest_test`, an empty `DB_URL`, and the other values already there.
- `TestCase::setUp()` calls `Http::preventStrayRequests()`; fix any test that then fails because it really reached out (it shouldn't: give it a fake).
- Test: a test that asserts the pinned values (currency USD, provider keys empty, database `buynest_test`).

## Builder B: storefront and sign-in service

### R62 (storefront part)

- The sign-up confirmation screen (`frontend/src/pages/VerifyEmailPage.jsx`, `RegisterPage.jsx`, `AuthProvider`, `authService.js`) sends the password with the code when it has it (kept in memory only, never in storage). When the API answers 422 on `password`, the screen shows a password field (or the "Sign up again" message with a link). The sign-in service passes `password` through (`frontend/server/authBff.js`, `accounts/laravel.js`, the dummy provider ignores it) and never logs it. Bangla wording (I18N.md). Tests.

### R36: a broken `buynest_lang` cookie breaks sign-in and shop requests

`frontend/server/i18n.js:21` decodes without a guard; `frontend/vite.config.js`'s middleware has no try/catch around `await handler(request)`.

- `requestLanguage` uses the guarded cookie reader from `http.js` (phase 28, R23).
- The vite middleware (dev and preview) catches errors from the handler and answers a JSON 500, so one bad request can't stop the server; same for `demo.sh`'s server path if it has its own.
- Tests: `cookie: buynest_lang=%` → normal answer in the default language; a handler that throws → 500 and the next request works.

### R38: signing out after an hour doesn't end the session on the server

`frontend/server/accounts/laravel.js:141-143` ignores the logout answer; the API's logout needs a valid access token.

- Customer and staff sign out: when the API answers 401 to logout and there is a refresh cookie, renew once and log out with the new access token. Cookies are cleared in every case.
- Tests (customer and admin): an expired access token + a valid refresh token → the API receives a refresh and then a logout; the refresh token no longer works.

## Builder C: scripts, browser-suite helpers and git ignore

### R53: `./sandbox.sh --tunnel` puts the local API on the internet

`sandbox.sh:65,81-88`; `backend/routes/web.php:11,21`.

- With `--tunnel`: add `BUYNEST_REQUIRE_BFF_KEY=true DEV_MAILBOX=false APP_DEBUG=false` to the sandbox API's environment (courier webhooks stay reachable: they are in `RequireBffKey::DIRECT_PATHS`, check), and the store started by sandbox mode gets the matching BFF key so it still works.
- `/dev/sms` behind the same `DEV_MAILBOX` switch as `/dev/mailbox` (backend route; add a backend test, builder A runs it).
- `docs/SANDBOX.md`: a warning box for `--tunnel` (what is exposed, the demo passwords are public, stop the tunnel when done).

### R55: `setup.sh` accepts a PHP too old for the packages

`setup.sh:32-39`, `README.md:41`, `backend/composer.json` (`"php": "^8.3"`). Check for PHP **8.4.1** or newer (`PHP_VERSION_ID >= 80401`), try `php8.5` / `php8.4`, not `php8.3`, update the install hints, the README and `composer.json` (`^8.4.1`; only the `require.php` line: do not run `composer update`; `composer validate` must still pass, and the lock file's `platform` / hash note is checked).

### R56: browser suites that start their own API don't hide the provider keys

`e2e/payments.mjs:333`, `extras.mjs:391`, `taka.mjs:68`, `delivery.mjs:79`, `courier.mjs:71`, `reports.mjs:79`.

- One helper in `e2e/lib.mjs` (e.g. `apiEnv(extra)`) that returns `process.env` with **every provider key blanked** (the same list as `dev.sh`'s `HIDE_PROVIDER_KEYS`, plus PayPal / Stripe where the suite doesn't set its own stand-in), then the suite's own stand-in values on top. All six suites use it. Keep the list in one place (a comment in `dev.sh` points to it, or `dev.sh` reads the same list).
- Every suite that places orders forces SMS to **test mode** at its start (through the admin settings API, put back at the end like other settings).
- `node --check` every changed suite; the lead runs them.

### R58: the private MySQL's socket is open to every account on the computer

`setup.sh:112`. After creating `.tools/mysql`, `chmod 700` it (and fix the existing folder when `setup.sh` runs again); correct the "socket only" message to say only this account can connect. Check `dev.sh` / `sandbox.sh` / `demo.sh` still reach the socket (same user).

### R59: `backend/.gitignore` ignores only three `.env` names

Use `.env`, `.env.*` and `!.env.example` (as the storefront does). Check `git status` shows no new untracked `.env*` file and `.env.example` is still tracked.

## Docs (lead)

README progress row (B36), SQA_REPORT section, LEARNING_LOG, contract marked built, I18N for the new Bangla words, REVIEW_2026-12-04 statuses for the eleven rows.
