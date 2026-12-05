# Testing with real sandbox accounts

BuyNest's payment, courier and SMS connections were built from the providers' published documents and are tested against **stand-ins** (pretend servers on your computer). Before real customers use them, each one should be tried once against the provider's real **test system** (a "sandbox": real software, no real money and no real parcels). This guide says how, one provider at a time.

**Start with SSLCommerz**: it is free, self-service, and the most important (bKash, Nagad and cards).

## How it stays safe

- **Your usual store never uses these keys.** `./dev.sh` hides every SSLCommerz, courier and SMS key from it, so normal work and the browser test runs (`node e2e/run-all.mjs`) can never reach a real provider, whatever is in `backend/.env`.
- **The keys are used only by sandbox mode, `./sandbox.sh`.** It starts a second store next to the usual one:
  - store: <http://localhost:5195>, priced in **taka** (SSLCommerz and the couriers need taka; the usual store stays in US dollars);
  - admin: <http://localhost:5195/admin/>;
  - API: port 8030.

  Both stores share the same database, so products, orders and settings are the same (prices read as taka). This is how the taka test suite works.
- **SSLCommerz and Pathao are forced to their sandbox** in sandbox mode, whatever `backend/.env` says.
- **Two providers have no sandbox, so they are handled differently:**
  - **Steadfast:** it stays off unless you add `--with-steadfast`. Then a booking is a **real parcel**: cancel test parcels in Steadfast's panel.
  - **SMS providers:** a test SMS is a real, paid text (a few taka).
- **Sandbox keys go in `backend/.env` only.** That file is never committed and never shown in the admin. Never paste a key into a chat, a screenshot or a document. Never put **live** keys in while testing.
- **Every step below is done by you.** Claude never sees your keys. If something goes wrong, tell Claude what the screen said; Claude reads the logs and fixes the connection (each provider's details sit in one file).

## Before each session

> **Warning: `--tunnel` puts your sandbox API on the internet.**
> - **What is exposed:** anyone who learns the `….trycloudflare.com` address can reach the API. Since phase 30 it then answers only the store (the shared BFF key), the dev inboxes (`/dev/mailbox`, `/dev/sms`) are switched off and error details are hidden. The couriers' webhook addresses stay open on purpose (their own secret protects them).
> - **The demo passwords are public** (they are in the README), and the sandbox shares the usual database: do not leave a tunnel open with the demo accounts or real customer data behind it.
> - **Stop the tunnel when you are done** (Ctrl+C in the `./sandbox.sh` terminal). The address changes every time.
> - It needs `BFF_SHARED_KEY` in `backend/.env` (`./setup.sh` makes it); without it the script refuses to open the tunnel.

1. Start the usual store as always: `./dev.sh` (and leave it running).
2. Add or change the provider's keys in `backend/.env` (each section below lists them).
3. In a second terminal: `./sandbox.sh`, or `./sandbox.sh --tunnel` for couriers (see Pathao below).
4. It prints which providers it sees as **set up** (names only, never a key), for example:

   ```
   SSLCommerz:   set up (sandbox)
   Pathao:       not set up (sandbox)
   ```

5. Ctrl+C stops sandbox mode. The usual store keeps running.

Don't run the browser test suites while sandbox mode is open: they share the database.

## 1. SSLCommerz (bKash, Nagad, cards): free sandbox

1. **Register a sandbox store** at <https://developer.sslcommerz.com/registration/>. It's free and needs no company papers.
   - SSLCommerz emails you a **Store ID** and a **Store Password** (the store's API password, not your login password).
   - A second email gives you the sandbox report panel.
2. **Add the keys** to `backend/.env`:

   ```
   SSLCOMMERZ_STORE_ID=…your sandbox store id…
   SSLCOMMERZ_STORE_PASSWORD=…your sandbox store password…
   SSLCOMMERZ_MODE=sandbox
   ```

3. **Start sandbox mode** with `./sandbox.sh` and check that it says `SSLCommerz: set up (sandbox)`.
4. **Turn the payment method on** in the sandbox admin (<http://localhost:5195/admin/>): **Settings → Checkout → Payment methods offered**, tick **bKash, Nagad, cards (SSLCommerz)** and save. The usual store is unaffected, because without keys and in dollars it never offers SSLCommerz.
5. **Pay for an order** in the sandbox store (<http://localhost:5195>): sign in as Ava, add something to the cart, check out with **bKash, Nagad, cards**.
   - You land on SSLCommerz's sandbox payment page. Pick a method there and complete the test payment with the test details that page or SSLCommerz's developer documents give you.
   - You come back to BuyNest's order confirmation.
6. **Check:**
   - [ ] The order shows as **paid** on the customer's order page and in the admin (Orders → the order → Payment), with SSLCommerz's transaction details.
   - [ ] **Reports → Money in** lists the payment under its method (bKash, Nagad or card).
   - [ ] A second order where you **cancel** on SSLCommerz's page comes back as not paid, with a way to try again.
   - [ ] A third order where the payment **fails** (if the sandbox page offers a "fail" option) is not paid.
   - [ ] On an unpaid SSLCommerz order, **Check payment** on the order page asks SSLCommerz and answers sensibly.
   - [ ] A **refund** (Orders → the order → Credit memo, refund online) reaches SSLCommerz: the sandbox panel shows it.
7. **Tell Claude** what happened at each tick, and any message you saw. Even "it worked" helps.

SSLCommerz also sends a background notice (the IPN) to the store's address. It can't reach your computer, and that's fine here: the return trip and **Check payment** do the same job. It is checked once the store runs on a real server.

## 2. Pathao: sandbox, credentials on request

1. **Get sandbox API credentials** from Pathao: in the Pathao Merchant panel look for the developer / API section, or ask Pathao merchant support for "merchant API sandbox credentials". You need:
   - a client id and client secret;
   - a username and password (the merchant login the API uses);
   - your pickup store's id.
2. **Add them** to `backend/.env`:

   ```
   PATHAO_CLIENT_ID=…
   PATHAO_CLIENT_SECRET=…
   PATHAO_USERNAME=…
   PATHAO_PASSWORD=…
   PATHAO_STORE_ID=…
   PATHAO_MODE=sandbox
   PATHAO_WEBHOOK_SECRET=…a long random value you make up (30+ characters)…
   ```

3. **Start with the tunnel:** `./sandbox.sh --tunnel`. It prints a public `https://….trycloudflare.com` address, so Pathao can send parcel updates to your computer.
   - The tunnel needs `cloudflared` once; the install lines are at the top of [DEMO.md](DEMO.md).
   - The address changes every time you start it.
4. **Sandbox admin → Settings → Couriers:**
   - Pathao shows **Set up** (sandbox), along with the **webhook URL**. Copy it into Pathao's webhook settings, with the same secret.
   - Choose Pathao's item type and delivery type.
5. **Book a parcel:** place a cash on delivery order in the sandbox store, open it in the sandbox admin, then **Book courier → Pathao**, choosing the city, zone and area.
6. **Check:**
   - [ ] The booking succeeds and the order shows Pathao's consignment id and tracking.
   - [ ] **Refresh status** on the order fetches Pathao's status.
   - [ ] If the sandbox lets you change a parcel's status, the change arrives by itself (webhook) and appears in the order's timeline. A **Delivered** cash on delivery parcel marks the order paid.
7. **Tell Claude** the results and any refusal message (for example a field Pathao says is wrong).

## 3. Steadfast: no sandbox (real parcels)

Steadfast doesn't publish a sandbox. Ask Steadfast support first whether they can give you **test credentials**. If not, test with your live merchant account, carefully:

1. **Add the keys** to `backend/.env`:
   - `STEADFAST_API_KEY` and `STEADFAST_SECRET_KEY` (from the Steadfast merchant panel);
   - `STEADFAST_WEBHOOK_TOKEN` (a long random value you make up).
2. **Start with both switches:** `./sandbox.sh --tunnel --with-steadfast`. It warns that bookings are real.
3. **Sandbox admin → Settings → Couriers:**
   - Steadfast shows **Set up** and your **balance**: that alone proves the keys work.
   - Copy the webhook URL and token into Steadfast's panel.
4. **Book exactly one test parcel**, to yourself, and **cancel it in Steadfast's panel before pickup**.
5. **Check:** the booking succeeded, the tracking code shows, **Refresh status** works, and the cancellation arrives (the order gets a staff notification).
6. **Tell Claude** the results.

## 4. SMS (SSL Wireless or BulkSMSBD): paid, sender ID needed

Neither provider offers a free sandbox. You need an account with a little credit and an **approved sender ID**, which Bangladesh's rules (BTRC) require and which takes some days. Each test text costs a few taka.

1. **Add the keys** to `backend/.env`:
   - **SSL Wireless:** `SMS_SSL_WIRELESS_API_TOKEN`, `SMS_SSL_WIRELESS_SID`;
   - **or BulkSMSBD:** `SMS_BULKSMSBD_API_KEY`, `SMS_BULKSMSBD_SENDER_ID`.
2. **Start sandbox mode:** `./sandbox.sh`.
3. **Sandbox admin → Settings → SMS:**
   - choose the provider (it must show as set up);
   - **send a test SMS to your own phone**, once in English and once in Bangla.
4. **Check:**
   - [ ] Both arrive.
   - [ ] The Bangla reads correctly.
   - [ ] The SMS log shows **sent**.
5. **Afterwards, set the provider back to "Test mode (log)"** and leave SMS switched off. Settings are shared with the usual store, which has no SMS keys: its texts would only fail, never send, but the log keeps things tidy.
6. **Tell Claude** the results.

## After the tests

- **The keys can stay in `backend/.env`.** The usual store never uses them.
- **When everything has passed,** Claude updates [BANGLADESH.md](BANGLADESH.md) (the "Not verified yet" notes) and records the results in the test report.
- **Going live is a separate step:**
  - live keys on the real server;
  - `SSLCOMMERZ_MODE=live` and `PATHAO_MODE=live`;
  - the webhook addresses of the real server;
  - the steps under "Launch steps" in [BANGLADESH.md](BANGLADESH.md).
