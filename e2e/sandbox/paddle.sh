#!/usr/bin/env bash
# The Paddle Billing sandbox suite (Playwright project "paddle"): a fresh compose stack, a
# public tunnel so Paddle can deliver webhooks, and e2e/sandbox/paddle.spec.ts against a real
# Paddle sandbox account. The setup page creates the notification destination through Paddle's
# API using APP_URL, so this script sets APP_URL to the public tunnel for the run.
#
#   PADDLE_SANDBOX_API_KEY=pdl_sdbx_… e2e/sandbox/paddle.sh [playwright args...]
#
# The suite pays Paddle's hosted checkout with the test card, buys through a paddle_button the
# snippet tagged, and refunds through the API; those steps need PADDLE_SANDBOX_CLIENT_TOKEN
# (test_…) and skip without it. PADDLE_SANDBOX_INTERACTIVE=1 opens a headed browser and leaves
# the card to you. E2E_TUNNEL_URL/E2E_TUNNEL_TOKEN use a tunnel of your own (e2e/stack.sh).
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running.
set -euo pipefail
if [ -z "${PADDLE_SANDBOX_API_KEY:-}" ]; then
  echo "PADDLE_SANDBOX_API_KEY is required" >&2
  exit 1
fi
source "$(dirname "$0")/../stack.sh"

CLOUDFLARED=cloudflare/cloudflared:2024.12.2
TUNNEL=br-e2e-paddle-tunnel

stack_init br-e2e-paddle "${E2E_APP_PORT:-3300}" 55444 8326 1326
stack_on_exit "docker rm -f $TUNNEL"
stack_logs_on_failure "docker logs --tail 50 $TUNNEL 2>&1"
stack_logs_on_failure "tail -20 $STACK_WORK/tunnel.log 2>/dev/null"

echo "== opening a public tunnel for Paddle's webhooks"
if ! stack_own_tunnel; then
  tunnel_url=""
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  docker run -d --name "$TUNNEL" --network host "$CLOUDFLARED" tunnel --no-autoupdate \
    --url "http://localhost:$STACK_APP_PORT" >/dev/null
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

# The setup page saves a notification destination pointing at APP_URL; use the tunnel.
sed -i.bak "s#^APP_URL=.*#APP_URL=$tunnel_url#" "$STACK_WORK/instance.env"
export APP_URL="$tunnel_url"
export TUNNEL_URL="$tunnel_url"
export PADDLE_SANDBOX_INTERACTIVE="${PADDLE_SANDBOX_INTERACTIVE:-0}"
export PADDLE_SANDBOX_CLIENT_TOKEN="${PADDLE_SANDBOX_CLIENT_TOKEN:-}"

# The browser loads the instance from the local port (e2e/fixtures.ts); webhooks use the tunnel.
export E2E_LOCAL_APP_URL="http://localhost:$STACK_APP_PORT"
stack_up
echo "== running the Paddle suite (interactive checkout: ${PADDLE_SANDBOX_INTERACTIVE})"
interactive_args=()
if [ "$PADDLE_SANDBOX_INTERACTIVE" = "1" ]; then interactive_args+=(--headed); fi
stack_playwright paddle ${interactive_args[@]+"${interactive_args[@]}"} "$@"
