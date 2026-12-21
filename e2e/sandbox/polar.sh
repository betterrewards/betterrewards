#!/usr/bin/env bash
# The Polar sandbox suite (Playwright project "polar"): a fresh compose stack, a public tunnel
# so Polar can deliver webhooks, and e2e/sandbox/polar.spec.ts against a real Polar sandbox
# access token and product. The spec connects Polar through the setup page (which creates the
# webhook endpoint through the API), pays a checkout session with Stripe's test card and
# refunds through the Polar API.
#
#   POLAR_SANDBOX_ACCESS_TOKEN=polar_oat_… POLAR_SANDBOX_PRODUCT_ID=<uuid> \
#     e2e/sandbox/polar.sh [playwright args...]
#
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running. RECORD_FIXTURE=<path> records
# the webhook deliveries through the same proxy as the Stripe suite; the recorded-fixture
# recorder/replay currently has no Polar provider (see e2e/sandbox/polar.md).
set -euo pipefail
for name in POLAR_SANDBOX_ACCESS_TOKEN POLAR_SANDBOX_PRODUCT_ID; do
  if [ -z "${!name:-}" ]; then echo "$name is required" >&2; exit 1; fi
done
source "$(dirname "$0")/../stack.sh"

CLOUDFLARED=cloudflare/cloudflared:2024.12.2
TUNNEL=br-e2e-polar-tunnel

stack_init br-e2e-polar "${E2E_APP_PORT:-3400}" 55445 8345 1345
stack_on_exit "docker rm -f $TUNNEL"

origin_port=$STACK_APP_PORT
if [ -n "${RECORD_FIXTURE:-}" ]; then
  export RECORD_EVENTS="$STACK_WORK/events.jsonl"
  : > "$RECORD_EVENTS"
  node "$STACK_ROOT/scripts/e2e-record/proxy.mjs" 3490 "http://localhost:$STACK_APP_PORT" "$RECORD_EVENTS" &
  stack_on_exit "kill $!"
  origin_port=3490
fi

echo "== opening a public tunnel for Polar's webhooks"
if ! stack_own_tunnel; then
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  # Host network: the app port is published on loopback only (APP_BIND defaults to 127.0.0.1).
  docker run -d --name "$TUNNEL" --network host "$CLOUDFLARED" tunnel --no-autoupdate \
    --url "http://localhost:$origin_port" >/dev/null
  stack_logs_on_failure "docker logs --tail 50 $TUNNEL 2>&1"
  stack_logs_on_failure "tail -20 $STACK_WORK/tunnel.log 2>/dev/null"
  tunnel_url=""
  for _ in $(seq 1 20); do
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
fi
if [ -z "$tunnel_url" ]; then echo "no public tunnel" >&2; exit 1; fi

# The instance must advertise the tunnel URL so the webhook endpoint created through the setup
# page points at a Polar-reachable address.
tmp_env="$STACK_WORK/instance.env.tmp"
sed "s|^APP_URL=.*|APP_URL=$tunnel_url|" "$STACK_WORK/instance.env" >"$tmp_env"
mv "$tmp_env" "$STACK_WORK/instance.env"
export APP_URL="$tunnel_url"
export TUNNEL_URL="$tunnel_url"

# The browser loads the instance from the local port (e2e/fixtures.ts); webhooks use the tunnel.
export E2E_LOCAL_APP_URL="http://localhost:$STACK_APP_PORT"
stack_up
echo "== running the Polar suite"
stack_playwright polar "$@"
