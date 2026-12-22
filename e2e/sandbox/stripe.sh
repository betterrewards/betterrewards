#!/usr/bin/env bash
# The Stripe sandbox suite (Playwright project "stripe"): a fresh compose stack, Stripe's
# webhooks forwarded by the Stripe CLI, e2e/sandbox/stripe.spec.ts against a test-mode account.
#
#   STRIPE_API_KEY=rk_test_… e2e/sandbox/stripe.sh [playwright args...]
#
# TASK=check stops after the core money path (default: lifecycle). SKIP_BUILD=1 reuses the image;
# KEEP=1 leaves the stack running. RECORD_FIXTURE=<path> also records a replay fixture of a
# lifecycle run (apps/app/test/recorded).
set -euo pipefail
case "${STRIPE_API_KEY:-}" in
  sk_test_* | rk_test_*) ;;
  *) echo "STRIPE_API_KEY must be a Stripe test-mode key" >&2; exit 1 ;;
esac
source "$(dirname "$0")/../stack.sh"

STRIPE_CLI=stripe/stripe-cli:v1.55.14
LISTENER=br-e2e-stripe-listen

stack_init br-e2e-stripe 3200 55441 8225 1225
echo "== webhook secret from the Stripe CLI"
webhook_secret=$(docker run --rm -e STRIPE_API_KEY "$STRIPE_CLI" listen --print-secret 2>/dev/null | tr -d '[:space:]')
case "$webhook_secret" in whsec_*) ;; *) echo "no webhook secret from the Stripe CLI" >&2; exit 1 ;; esac
stack_env "STRIPE_API_KEY=$STRIPE_API_KEY" "STRIPE_WEBHOOK_SECRET=$webhook_secret"
stack_on_exit "docker rm -f $LISTENER"
stack_logs_on_failure "docker logs --tail 100 $LISTENER 2>&1 | grep -v whsec_"
stack_up

# With RECORD_FIXTURE, webhooks go through a proxy that records each delivery.
forward_to=$APP_URL
if [ -n "${RECORD_FIXTURE:-}" ]; then
  export RECORD_EVENTS="$STACK_WORK/events.jsonl"
  : > "$RECORD_EVENTS"
  node "$STACK_ROOT/scripts/e2e-record/proxy.mjs" 3290 "$APP_URL" "$RECORD_EVENTS" &
  stack_on_exit "kill $!"
  forward_to=http://localhost:3290
fi

echo "== forwarding Stripe's webhooks"
docker rm -f "$LISTENER" >/dev/null 2>&1 || true
# Host network: the app port is published on loopback only (APP_BIND defaults to 127.0.0.1).
docker run -d --name "$LISTENER" --network host -e STRIPE_API_KEY "$STRIPE_CLI" listen \
  --forward-to "$forward_to/api/webhooks/billing/stripe" \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,invoice.paid,payment_intent.succeeded,charge.refunded,charge.refund.updated,charge.dispute.created,charge.dispute.closed,customer.subscription.updated,customer.subscription.deleted \
  >/dev/null
for _ in $(seq 1 120); do
  docker logs "$LISTENER" 2>&1 | grep -q "Ready" && break
  sleep 0.5
done

echo "== running the Stripe suite"
stack_playwright stripe "$@"
