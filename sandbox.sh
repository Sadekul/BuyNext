#!/usr/bin/env bash
# Sandbox mode: a second BuyNest store, in taka, that uses the providers' TEST systems with your own
# sandbox keys (docs/SANDBOX.md). Your usual store (./dev.sh, US dollars) is not changed and never uses
# the keys: ./dev.sh hides them, so browser test runs can't reach a real provider by accident.
#
#   1. Start the store as usual in another terminal:   ./dev.sh
#   2. Put your sandbox keys in backend/.env           (docs/SANDBOX.md says which, for each provider)
#   3. Then run:                                       ./sandbox.sh            (or ./sandbox.sh --tunnel)
#
# It starts an API on http://127.0.0.1:8030 and a store on http://localhost:5195 (admin: /admin/) that share
# the usual database (prices read as taka, like the taka test suite). SSLCommerz and Pathao are forced to
# their sandbox; Steadfast has no sandbox, so it stays off unless you add --with-steadfast (then bookings
# are REAL parcels: cancel them in Steadfast's panel). SMS providers have no sandbox either: a test SMS
# from Settings → SMS is a real (paid) text. --tunnel opens a free Cloudflare quick tunnel to the API, so
# couriers can send their parcel updates (webhooks) to your computer; its address is printed below.
# (SSLCommerz's IPN goes to the store's address and doesn't reach your computer: not needed here, the
# shopper's return trip and the admin's "Check with SSLCommerz" confirm payments.)
# With --tunnel the API is public: it then answers only the store (BFF key), and the dev inboxes are off.
# Ctrl+C stops everything this script started.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
API_PORT=8030
STORE_PORT=5195
[ -d "$ROOT/.tools/bin" ] && export PATH="$ROOT/.tools/bin:$PATH"

TUNNEL=0
STEADFAST=0
for arg in "$@"; do
  case "$arg" in
    --tunnel) TUNNEL=1 ;;
    --with-steadfast) STEADFAST=1 ;;
    -h|--help) sed -n 2,19p "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (use --tunnel and/or --with-steadfast)" >&2; exit 2 ;;
  esac
done

if ! curl -s -o /dev/null -m 3 http://127.0.0.1:8000/api/v1/store; then
  echo "The usual BuyNest store isn't running. Start it first in another terminal: ./dev.sh" >&2
  exit 1
fi
for port in "$API_PORT" "$STORE_PORT"; do
  if ss -ltn "( sport = :$port )" | grep -q ":$port"; then
    echo "Port $port is already in use (an earlier ./sandbox.sh?). Stop it, then run ./sandbox.sh again." >&2
    exit 1
  fi
done
if [ "$TUNNEL" = 1 ] && ! command -v cloudflared >/dev/null 2>&1; then
  echo "--tunnel needs cloudflared: see the install lines at the top of docs/DEMO.md (no Cloudflare account needed)." >&2
  exit 1
fi

PIDS=()
LOG_DIR="$(mktemp -d)"
stop() {
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$LOG_DIR"
  echo
  echo "Sandbox mode stopped."
}
trap stop EXIT INT TERM

API_URL="http://127.0.0.1:$API_PORT"
if [ "$TUNNEL" = 1 ]; then
  echo "Opening the tunnel to the sandbox API…"
  cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$API_PORT" >"$LOG_DIR/tunnel.log" 2>&1 &
  PIDS+=($!)
  for _ in $(seq 1 60); do
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_DIR/tunnel.log" | head -1 || true)"
    [ -n "$URL" ] && break
    sleep 1
  done
  if [ -z "${URL:-}" ]; then
    echo "The tunnel didn't give an address. Its log:" >&2
    cat "$LOG_DIR/tunnel.log" >&2
    exit 1
  fi
  API_URL="$URL" # the courier webhook addresses shown in Settings → Couriers use the public address
fi

# The sandbox store's settings. Values given here win over backend/.env (an empty value hides a key).
SANDBOX_ENV=(
  BUYNEST_CURRENCY=BDT
  SSLCOMMERZ_MODE=sandbox SSLCOMMERZ_API_URL=
  PATHAO_MODE=sandbox PATHAO_API_URL=
  STEADFAST_API_URL= SMS_SSL_WIRELESS_API_URL= SMS_BULKSMSBD_API_URL=
  APP_URL="$API_URL" STOREFRONT_URL="http://localhost:$STORE_PORT"
  PHP_CLI_SERVER_WORKERS=4
)
[ "$STEADFAST" = 1 ] || SANDBOX_ENV+=(STEADFAST_API_KEY= STEADFAST_SECRET_KEY=)

# Phase 30 (R53): with --tunnel the API is on the internet, so it only answers the store (which holds the shared
# key), the test inboxes are off and errors show no details. The couriers' webhooks stay open
# (RequireBffKey::DIRECT_PATHS; their own shared secret protects them). The key is read from backend/.env here and
# handed to the sandbox store too, so both always match; it is never printed.
STORE_ENV=()
if [ "$TUNNEL" = 1 ]; then
  BFF_KEY="$(grep -m1 '^BFF_SHARED_KEY=' "$ROOT/backend/.env" 2>/dev/null | cut -d= -f2- | tr -d '\r"' || true)"
  if [ -z "$BFF_KEY" ]; then
    echo "--tunnel needs BFF_SHARED_KEY in backend/.env (run ./setup.sh): without it the open API could not tell the store from a stranger." >&2
    exit 1
  fi
  SANDBOX_ENV+=(BUYNEST_REQUIRE_BFF_KEY=true DEV_MAILBOX=false APP_DEBUG=false "BFF_SHARED_KEY=$BFF_KEY")
  STORE_ENV=("BUYNEST_BFF_KEY=$BFF_KEY")
fi

echo "Starting the sandbox API on :$API_PORT (taka, SSLCommerz and Pathao in sandbox)…"
(cd "$ROOT/backend" && exec env -u AI_AGENT "${SANDBOX_ENV[@]}" \
  PHP_INI_SCAN_DIR=":$ROOT/backend/docker/php-dev" php artisan serve --host=127.0.0.1 --port="$API_PORT" --no-reload \
  >"$LOG_DIR/api.log" 2>&1) &
PIDS+=($!)
for _ in $(seq 1 60); do curl -s -o /dev/null -m 2 "http://127.0.0.1:$API_PORT/api/v1/store" && break; sleep 1; done

echo "Starting the sandbox store on :$STORE_PORT…"
(cd "$ROOT/frontend" && exec env BUYNEST_LARAVEL_URL="http://127.0.0.1:$API_PORT" ${STORE_ENV[@]+"${STORE_ENV[@]}"} \
  node node_modules/vite/bin/vite.js --port "$STORE_PORT" --strictPort >"$LOG_DIR/store.log" 2>&1) &
PIDS+=($!)
for _ in $(seq 1 60); do curl -s -o /dev/null -m 2 "http://localhost:$STORE_PORT/" && break; sleep 1; done

# What the sandbox API sees: names and on/off only, never a key.
STATUS="$(cd "$ROOT/backend" && env -u AI_AGENT "${SANDBOX_ENV[@]}" php artisan tinker --execute '
  $on = fn ($v) => filled($v) ? "set up" : "not set up";
  echo "  Currency:     ", config("buynest.store.currency"), "\n";
  echo "  SSLCommerz:   ", $on(config("buynest.sslcommerz.store_id")), " (sandbox)\n";
  echo "  Pathao:       ", $on(config("buynest.couriers.pathao.client_id")), " (sandbox)\n";
  echo "  Steadfast:    ", $on(config("buynest.couriers.steadfast.api_key")), "\n";
  echo "  SSL Wireless: ", $on(config("buynest.sms.ssl_wireless.api_token")), "\n";
  echo "  BulkSMSBD:    ", $on(config("buynest.sms.bulksmsbd.api_key")), "\n";
' 2>/dev/null || true)"

cat <<EOF

Sandbox mode is running (Ctrl+C stops it):
  Store:  http://localhost:$STORE_PORT        (prices in taka)
  Admin:  http://localhost:$STORE_PORT/admin/
  API:    $API_URL

What the sandbox store sees in backend/.env:
$STATUS

Next: follow docs/SANDBOX.md for the provider you are testing.
EOF
if [ "$STEADFAST" = 1 ]; then
  echo "WARNING: Steadfast is ON. Steadfast has no sandbox: a booking is a REAL parcel. Cancel test parcels in its panel."
fi
wait
