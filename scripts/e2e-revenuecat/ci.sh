#!/usr/bin/env bash
# One-shot RevenueCat end-to-end run against a real RevenueCat project and its Test Store:
# builds the image, starts the compose stack, opens a Cloudflare quick tunnel so RevenueCat can
# reach the instance, runs the Playwright Test suite in scripts/e2e-revenuecat (which creates and removes its own
# webhook integration), prints logs on failure and removes everything.
#
#   REVENUECAT_TEST_PUBLIC_API_KEY=test_… REVENUECAT_V2_SECRET_KEY=sk_… \
#   REVENUECAT_PROJECT_ID=proj… \
#   CHROMIUM=<chrome binary> scripts/e2e-revenuecat/ci.sh
#
# TASK=check stops after the first purchases (default: lifecycle, see revenuecat.spec.mjs). SKIP_BUILD=1
# reuses the image; KEEP=1 leaves the stack running. RECORD_FIXTURE=<path> also records a replay
# fixture of a lifecycle run (apps/app/test/recorded), which needs `pnpm install`.
set -euo pipefail

for name in REVENUECAT_TEST_PUBLIC_API_KEY REVENUECAT_V2_SECRET_KEY REVENUECAT_PROJECT_ID; do
  if [ -z "${!name:-}" ]; then echo "$name is required" >&2; exit 1; fi
done

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
CLOUDFLARED=cloudflare/cloudflared:2024.12.2
TUNNEL=br-e2e-rc-tunnel
COMPOSE=(docker compose -p br-e2e-rc -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" --env-file "$WORK/instance.env" --profile dev-mail)

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::group::stack logs"
    "${COMPOSE[@]}" logs --no-color --tail 200 || true
    docker logs --tail 50 "$TUNNEL" 2>&1 || true
    [ -f "$WORK/tunnel.log" ] && tail -20 "$WORK/tunnel.log" || true
    echo "::endgroup::"
  fi
  [ -f "$WORK/proxy.pid" ] && kill "$(cat "$WORK/proxy.pid")" 2>/dev/null || true
  if [ "${KEEP:-0}" != "1" ]; then
    docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
    [ -f "$WORK/tunnel.pid" ] && kill "$(cat "$WORK/tunnel.pid")" 2>/dev/null || true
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

webhook_secret="rc_e2e_$(openssl rand -hex 24)"
umask 077
cat > "$WORK/instance.env" <<ENV
AUTH_SECRET=$(openssl rand -base64 32)
APP_URL=http://localhost:3300
APP_PORT=3300
POSTGRES_PORT=55442
SMTP_HOST=mailpit
SMTP_PORT=1025
EMAIL_FROM=Rewards <rewards@example.com>
MAILPIT_UI_PORT=8325
MAILPIT_SMTP_PORT=1325
REVENUECAT_WEBHOOK_SECRET=$webhook_secret
REVENUECAT_MODE=sandbox
APPROVE_CRON=* * * * *
ENV

echo "== starting the stack"
"${COMPOSE[@]}" up -d --quiet-pull
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null http://localhost:3300/api/health && break
  sleep 2
done
curl -fsS -o /dev/null http://localhost:3300/api/health
"${COMPOSE[@]}" exec -T app node worker/index.mjs create-owner owner@acme.example.com

# With RECORD_FIXTURE, the tunnel reaches the instance through a proxy that records each
# webhook delivery.
origin_port=3300
if [ -n "${RECORD_FIXTURE:-}" ]; then
  : > "$WORK/events.jsonl"
  node "$ROOT/scripts/e2e-record/proxy.mjs" 3390 http://localhost:3300 "$WORK/events.jsonl" &
  echo $! > "$WORK/proxy.pid"
  origin_port=3390
fi

echo "== opening a public tunnel for RevenueCat's webhooks"
# Cloudflare quick tunnels are rate limited from shared CI addresses, so retry them and fall
# back to localhost.run over SSH.
tunnel_url=""
for attempt in 1 2 3 4; do
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  # Host network: the app port is published on loopback only (APP_BIND defaults to 127.0.0.1).
  docker run -d --name "$TUNNEL" --network host "$CLOUDFLARED" tunnel --no-autoupdate \
    --url "http://localhost:$origin_port" >/dev/null
  for _ in $(seq 1 20); do
    tunnel_url=$(docker logs "$TUNNEL" 2>&1 | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | head -1 || true)
    [ -n "$tunnel_url" ] && break
    docker logs "$TUNNEL" 2>&1 | grep -q "failed to" && break
    sleep 2
  done
  [ -n "$tunnel_url" ] && break
  echo "cloudflared attempt $attempt: no tunnel" >&2
  sleep $((attempt * 10))
done
if [ -z "$tunnel_url" ]; then
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  ssh -n -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=30 \
    -o ExitOnForwardFailure=yes -R "80:localhost:$origin_port" nokey@localhost.run >"$WORK/tunnel.log" 2>&1 &
  echo $! >"$WORK/tunnel.pid"
  for _ in $(seq 1 30); do
    tunnel_url=$(grep -oE 'https://[a-z0-9.-]+\.lhr\.life' "$WORK/tunnel.log" | head -1 || true)
    [ -n "$tunnel_url" ] && break
    sleep 2
  done
fi
if [ -z "$tunnel_url" ]; then echo "no public tunnel" >&2; exit 1; fi
echo "tunnel ready"
for _ in $(seq 1 60); do
  curl -fsS -o /dev/null "$tunnel_url/api/health" && break
  sleep 3
done
curl -fsS -o /dev/null "$tunnel_url/api/health"

echo "== running the RevenueCat path"
TUNNEL_URL="$tunnel_url" REVENUECAT_WEBHOOK_SECRET="$webhook_secret" \
  TEST_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55442/betterrewards \
RECORD_EVENTS="$WORK/events.jsonl" \
  RECORD_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55442/betterrewards \
  "$ROOT/node_modules/.bin/playwright" test --config "$ROOT/scripts/e2e-revenuecat/playwright.config.mjs"
