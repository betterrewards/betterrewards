#!/usr/bin/env bash
# One-shot Stripe end-to-end run: builds the image, gets a webhook secret from the Stripe CLI,
# starts the compose stack and the webhook forwarder, runs the Playwright Test suite in scripts/e2e-stripe, prints
# logs on failure and removes everything. Needs a test-mode key in STRIPE_API_KEY.
#
#   STRIPE_API_KEY=rk_test_… \
#     CHROMIUM=<chrome binary> scripts/e2e-stripe/ci.sh
#
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running. RECORD_FIXTURE=<path> also
# records a replay fixture of the run (apps/app/test/recorded), which needs `pnpm install`.
set -euo pipefail

case "${STRIPE_API_KEY:-}" in
  sk_test_* | rk_test_*) ;;
  *) echo "STRIPE_API_KEY must be a Stripe test-mode key" >&2; exit 1 ;;
esac

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
STRIPE_CLI=stripe/stripe-cli:v1.55.14
LISTENER=br-e2e-stripe-listen
COMPOSE=(docker compose -p br-e2e -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" --env-file "$WORK/instance.env" --profile dev-mail)

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::group::stack logs"
    "${COMPOSE[@]}" logs --no-color --tail 200 || true
    docker logs --tail 100 "$LISTENER" 2>&1 | grep -v whsec_ || true
    echo "::endgroup::"
  fi
  [ -f "$WORK/proxy.pid" ] && kill "$(cat "$WORK/proxy.pid")" 2>/dev/null || true
  if [ "${KEEP:-0}" != "1" ]; then
    docker rm -f "$LISTENER" >/dev/null 2>&1 || true
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  echo "== building the image"
  docker build -q -t betterrewards:local "$ROOT" >/dev/null
fi

echo "== webhook secret from the Stripe CLI"
webhook_secret=$(docker run --rm -e STRIPE_API_KEY "$STRIPE_CLI" listen --print-secret 2>/dev/null | tr -d '[:space:]')
case "$webhook_secret" in whsec_*) ;; *) echo "no webhook secret from the Stripe CLI" >&2; exit 1 ;; esac

umask 077
cat > "$WORK/instance.env" <<ENV
AUTH_SECRET=$(openssl rand -base64 32)
APP_URL=http://localhost:3200
APP_PORT=3200
POSTGRES_PORT=55441
SMTP_HOST=mailpit
SMTP_PORT=1025
EMAIL_FROM=Rewards <rewards@example.com>
MAILPIT_UI_PORT=8225
MAILPIT_SMTP_PORT=1225
STRIPE_API_KEY=$STRIPE_API_KEY
STRIPE_WEBHOOK_SECRET=$webhook_secret
APPROVE_CRON=* * * * *
ENV

echo "== starting the stack and the webhook forwarder"
"${COMPOSE[@]}" up -d --quiet-pull
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null http://localhost:3200/api/health && break
  sleep 2
done
curl -fsS -o /dev/null http://localhost:3200/api/health
"${COMPOSE[@]}" exec -T app node worker/index.mjs create-owner owner@acme.example.com

# With RECORD_FIXTURE, webhooks go through a proxy that records each delivery.
forward_to=http://localhost:3200
if [ -n "${RECORD_FIXTURE:-}" ]; then
  : > "$WORK/events.jsonl"
  node "$ROOT/scripts/e2e-record/proxy.mjs" 3290 http://localhost:3200 "$WORK/events.jsonl" &
  echo $! > "$WORK/proxy.pid"
  forward_to=http://localhost:3290
fi

docker rm -f "$LISTENER" >/dev/null 2>&1 || true
# Host network: the app port is published on loopback only (APP_BIND defaults to 127.0.0.1).
docker run -d --name "$LISTENER" --network host -e STRIPE_API_KEY "$STRIPE_CLI" listen \
  --forward-to "$forward_to/api/webhooks/billing/stripe" \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,invoice.paid,charge.refunded,charge.refund.updated,charge.dispute.created,charge.dispute.closed,customer.subscription.updated,customer.subscription.deleted \
  >/dev/null
for _ in $(seq 1 30); do
  docker logs "$LISTENER" 2>&1 | grep -q "Ready" && break
  sleep 2
done

echo "== running the money path"
TEST_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55441/betterrewards \
RECORD_EVENTS="$WORK/events.jsonl" \
  RECORD_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55441/betterrewards \
  "$ROOT/node_modules/.bin/playwright" test --config "$ROOT/scripts/e2e-stripe/playwright.config.mjs"
