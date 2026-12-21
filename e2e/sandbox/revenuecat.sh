#!/usr/bin/env bash
# The RevenueCat sandbox suite (Playwright project "revenuecat"): a fresh compose stack, a public
# tunnel so RevenueCat can reach it, and e2e/sandbox/revenuecat.spec.ts against a real RevenueCat
# project and its Test Store (the suite creates and removes its own webhook integration).
#
#   REVENUECAT_TEST_PUBLIC_API_KEY=test_… REVENUECAT_V2_SECRET_KEY=sk_… REVENUECAT_PROJECT_ID=proj… \
#     e2e/sandbox/revenuecat.sh [playwright args...]
#
# TASK=check stops after the first purchases (default: lifecycle). SKIP_BUILD=1 reuses the image;
# KEEP=1 leaves the stack running. RECORD_FIXTURE=<path> also records a replay fixture of a
# lifecycle run (apps/app/test/recorded).
set -euo pipefail
for name in REVENUECAT_TEST_PUBLIC_API_KEY REVENUECAT_V2_SECRET_KEY REVENUECAT_PROJECT_ID; do
  if [ -z "${!name:-}" ]; then echo "$name is required" >&2; exit 1; fi
done
source "$(dirname "$0")/../stack.sh"

CLOUDFLARED=cloudflare/cloudflared:2024.12.2
TUNNEL=br-e2e-rc-tunnel

stack_init br-e2e-rc 3300 55443 8325 1325
REVENUECAT_WEBHOOK_SECRET="rc_e2e_$(openssl rand -hex 24)"
export REVENUECAT_WEBHOOK_SECRET
stack_env "REVENUECAT_WEBHOOK_SECRET=$REVENUECAT_WEBHOOK_SECRET" "REVENUECAT_MODE=sandbox"
stack_on_exit "docker rm -f $TUNNEL"
stack_logs_on_failure "docker logs --tail 50 $TUNNEL 2>&1"
stack_logs_on_failure "tail -20 $STACK_WORK/tunnel.log 2>/dev/null"
stack_up

# With RECORD_FIXTURE, the tunnel reaches the instance through a proxy that records each
# webhook delivery.
origin_port=3300
if [ -n "${RECORD_FIXTURE:-}" ]; then
  export RECORD_EVENTS="$STACK_WORK/events.jsonl"
  : > "$RECORD_EVENTS"
  node "$STACK_ROOT/scripts/e2e-record/proxy.mjs" 3390 "$APP_URL" "$RECORD_EVENTS" &
  stack_on_exit "kill $!"
  origin_port=3390
fi

echo "== opening a public tunnel for RevenueCat's webhooks"
# Cloudflare quick tunnels are often rate limited from shared CI addresses: try once with fast
# failure detection, then fall back immediately to localhost.run over SSH instead of burning
# minutes on backoff retries.
tunnel_url=""
docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
# Host network: the app port is published on loopback only (APP_BIND defaults to 127.0.0.1).
docker run -d --name "$TUNNEL" --network host "$CLOUDFLARED" tunnel --no-autoupdate \
  --url "http://localhost:$origin_port" >/dev/null
for _ in $(seq 1 15); do
  logs=$(docker logs "$TUNNEL" 2>&1 || true)
  tunnel_url=$(printf '%s\n' "$logs" | grep -oE 'https://[a-z0-9.-]+\.trycloudflare\.com' | head -1 || true)
  [ -n "$tunnel_url" ] && break
  printf '%s\n' "$logs" | grep -qiE "failed to|429|too many requests" && break
  sleep 1
done
if [ -z "$tunnel_url" ]; then
  echo "cloudflared unavailable; falling back to localhost.run" >&2
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  ssh -n -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=30 \
    -o ExitOnForwardFailure=yes -R "80:localhost:$origin_port" nokey@localhost.run \
    >"$STACK_WORK/tunnel.log" 2>&1 &
  stack_on_exit "kill $!"
  for _ in $(seq 1 40); do
    tunnel_url=$(grep -oE 'https://[a-z0-9.-]+\.lhr\.life' "$STACK_WORK/tunnel.log" | head -1 || true)
    [ -n "$tunnel_url" ] && break
    sleep 1
  done
fi
if [ -z "$tunnel_url" ]; then echo "no public tunnel" >&2; exit 1; fi
for _ in $(seq 1 120); do
  curl -fsS -o /dev/null "$tunnel_url/api/health" 2>/dev/null && break
  sleep 1
done
curl -fsS -o /dev/null "$tunnel_url/api/health"
export TUNNEL_URL="$tunnel_url"

echo "== running the RevenueCat suite"
stack_playwright revenuecat "$@"
