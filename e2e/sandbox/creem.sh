#!/usr/bin/env bash
# The Creem sandbox suite: a fresh compose stack on a public tunnel, a test-mode Creem account,
# a product created through the Creem API, a real hosted-checkout purchase and a refund through
# the API (e2e/sandbox/creem.spec.ts).
#
#   CREEM_SANDBOX_API_KEY=creem_test_… e2e/sandbox/creem.sh [playwright args...]
#
# The hosted checkout page may not be automatable in every store; set CREEM_INTERACTIVE=1 to
# open it and complete the payment by hand while the run waits. SKIP_BUILD=1 reuses the image;
# KEEP=1 leaves the stack running.
set -euo pipefail
case "${CREEM_SANDBOX_API_KEY:-}" in
  creem_test_*) ;;
  *) echo "CREEM_SANDBOX_API_KEY must be a Creem test-mode key (creem_test_…)" >&2; exit 1 ;;
esac
source "$(dirname "$0")/../stack.sh"

CLOUDFLARED=cloudflare/cloudflared:2024.12.2
TUNNEL=br-e2e-creem-tunnel

stack_init br-e2e-creem "${E2E_APP_PORT:-3400}" 55444 8425 1425
stack_on_exit "docker rm -f $TUNNEL"
stack_logs_on_failure "docker logs --tail 50 $TUNNEL 2>&1"

echo "== opening a public tunnel for Creem's webhooks"
if ! stack_own_tunnel; then
  # Start the tunnel before the stack so APP_URL (shown by the setup page and used to create the
  # Creem webhook endpoint) is the public URL from the first boot.
  tunnel_url=""
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  docker run -d --name "$TUNNEL" --network host "$CLOUDFLARED" tunnel --no-autoupdate \
    --url "http://localhost:$STACK_APP_PORT" >/dev/null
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
      -o ExitOnForwardFailure=yes -R "80:localhost:$STACK_APP_PORT" nokey@localhost.run \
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
export TUNNEL_URL="$tunnel_url"
export APP_URL="$tunnel_url"
# The stack's env file gets the public APP_URL so /admin/creem creates its webhook at the tunnel.
sed -i.bak "s|^APP_URL=.*|APP_URL=$tunnel_url|" "$STACK_WORK/instance.env"
# The browser loads the instance from the local port (e2e/fixtures.ts); webhooks use the tunnel.
export E2E_LOCAL_APP_URL="http://localhost:$STACK_APP_PORT"
stack_up
for _ in $(seq 1 120); do
  curl -fsS -o /dev/null "$tunnel_url/api/health" 2>/dev/null && break
  sleep 1
done
curl -fsS -o /dev/null "$tunnel_url/api/health"

if [ -n "${RECORD_FIXTURE:-}" ]; then
  echo "note: the replay recorder does not support Creem yet; skipping fixture recording" >&2
fi

echo "== running the Creem suite"
stack_playwright creem "$@"
