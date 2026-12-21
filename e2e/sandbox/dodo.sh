#!/usr/bin/env bash
# The Dodo Payments sandbox suite (Playwright project "dodo"): a fresh compose stack, a public
# Cloudflare quick tunnel so Dodo can deliver real webhooks, and e2e/sandbox/dodo.spec.ts against
# a Dodo test-mode account (the run creates its webhook endpoint through the setup page and
# removes it at the end).
#
#   DODO_TEST_API_KEY=dodo_test_… e2e/sandbox/dodo.sh [playwright args...]
#
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running. RECORD_FIXTURE is not used
# yet: the recorded replay fixture tools do not support Dodo (see dodo.md).
set -euo pipefail
DODO_KEY="${DODO_TEST_API_KEY:-${DODO_SANDBOX_API_KEY:-}}"
case "$DODO_KEY" in
  dodo_test_*) export DODO_TEST_API_KEY="$DODO_KEY" ;;
  *) echo "DODO_TEST_API_KEY must be a Dodo Payments test-mode key (dodo_test_…)" >&2; exit 1 ;;
esac
source "$(dirname "$0")/../stack.sh"

CLOUDFLARED=cloudflare/cloudflared:2024.12.2
TUNNEL=br-e2e-dodo-tunnel

stack_init br-e2e-dodo "${E2E_APP_PORT:-3400}" 55444 8425 1425
stack_on_exit "docker rm -f $TUNNEL"
stack_logs_on_failure "docker logs --tail 50 $TUNNEL 2>&1"

echo "== opening a public tunnel for Dodo's webhooks"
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
if [ -z "$tunnel_url" ]; then echo "no public tunnel for Dodo webhooks" >&2; exit 1; fi
# The instance must advertise the tunnel URL so the webhook endpoint created through the setup
# page points at a Dodo-reachable address, and the browser uses the same origin (the admin's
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

echo "== running the Dodo suite"
stack_playwright dodo "$@"
