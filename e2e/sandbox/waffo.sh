#!/usr/bin/env bash
# The Waffo Pancake sandbox suite (Playwright project "waffo"): a fresh compose stack, a public
# Cloudflare quick tunnel so Waffo can deliver real webhooks, and e2e/sandbox/waffo.spec.ts against
# a store's test environment (the run creates its webhook through the setup page and removes it at
# the end).
#
#   WAFFO_SANDBOX_MERCHANT_ID=MER_… WAFFO_SANDBOX_PRIVATE_KEY=… e2e/sandbox/waffo.sh [playwright args...]
#
# WAFFO_SANDBOX_STORE_ID picks one of several stores. SKIP_BUILD=1 reuses the image; KEEP=1 leaves
# the stack running.
set -euo pipefail
: "${WAFFO_SANDBOX_MERCHANT_ID:?is not set}" "${WAFFO_SANDBOX_PRIVATE_KEY:?is not set}"
source "$(dirname "$0")/../stack.sh"

CLOUDFLARED=cloudflare/cloudflared:2024.12.2
TUNNEL=br-e2e-waffo-tunnel

stack_init br-e2e-waffo "${E2E_APP_PORT:-3400}" 55444 8425 1425
stack_on_exit "docker rm -f $TUNNEL"
stack_logs_on_failure "docker logs --tail 50 $TUNNEL 2>&1"

echo "== opening a public tunnel for Waffo's webhooks"
if ! stack_own_tunnel; then
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  # Host network: the app runs on localhost in this shell; the tunnel reaches it by the app port.
  docker run -d --name "$TUNNEL" --network host "$CLOUDFLARED" tunnel --no-autoupdate \
    --url "http://localhost:$STACK_APP_PORT" >/dev/null
  tunnel_url=""
  for _ in $(seq 1 30); do
    logs=$(docker logs "$TUNNEL" 2>&1 || true)
    tunnel_url=$(printf '%s\n' "$logs" | grep -oE 'https://[a-z0-9.-]+\.trycloudflare\.com' | head -1 || true)
    [ -n "$tunnel_url" ] && break
    printf '%s\n' "$logs" | grep -qiE "failed to|429|too many requests" && break
    sleep 1
  done
fi
if [ -z "$tunnel_url" ]; then echo "no public tunnel for Waffo webhooks" >&2; exit 1; fi
# The instance must advertise the tunnel URL so the webhook endpoint created through the setup
# page points at a publicly reachable address, and the browser uses the same origin (the admin's
# server calls are refused from another origin).
sed -i.bak "s|^APP_URL=.*|APP_URL=$tunnel_url|" "$STACK_WORK/instance.env"
export APP_URL="$tunnel_url"
# The browser loads the instance from the local port (e2e/fixtures.ts); webhooks use the tunnel.
export E2E_LOCAL_APP_URL="http://localhost:$STACK_APP_PORT"
stack_up
for _ in $(seq 1 120); do
  curl -fsS -o /dev/null "$tunnel_url/api/health" 2>/dev/null && break
  sleep 1
done
curl -fsS -o /dev/null "$tunnel_url/api/health"

echo "== running the Waffo suite"
stack_playwright waffo "$@"
