#!/usr/bin/env bash
# One-shot onboarding end-to-end run: builds the image, starts the compose stack and drives the
# owner and partner setup wizards in a real browser. No external billing account is needed:
# Apple / Google Play are saved with structurally valid placeholder credentials, RevenueCat
# generates its own webhook secret locally, and payouts stay manual. Stripe's tab and platform
# picker are covered here; its real connection is covered by scripts/e2e-stripe.
#
#   PLAYWRIGHT_DIR=<dir with node_modules/playwright-core> CHROMIUM=<chrome> scripts/e2e-onboarding/ci.sh
#
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running.
set -euo pipefail

: "${PLAYWRIGHT_DIR:?Set PLAYWRIGHT_DIR to a directory containing node_modules/playwright-core}"
: "${CHROMIUM:?Set CHROMIUM to a Chrome/Chromium binary}"

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
COMPOSE=(docker compose -p br-e2e-onboarding -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" --env-file "$WORK/instance.env" --profile dev-mail)

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::group::stack logs"
    "${COMPOSE[@]}" logs --no-color --tail 200 || true
    echo "::endgroup::"
  fi
  if [ "${KEEP:-0}" != "1" ]; then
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

umask 077
cat > "$WORK/instance.env" <<ENV
AUTH_SECRET=$(openssl rand -base64 32)
APP_URL=http://localhost:3201
APP_PORT=3201
POSTGRES_PORT=55442
SMTP_HOST=mailpit
SMTP_PORT=1025
EMAIL_FROM=Rewards <rewards@example.com>
MAILPIT_UI_PORT=8226
MAILPIT_SMTP_PORT=1226
ENV

echo "== starting the stack"
"${COMPOSE[@]}" up -d --quiet-pull
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null http://localhost:3201/api/health && break
  sleep 2
done
curl -fsS -o /dev/null http://localhost:3201/api/health
"${COMPOSE[@]}" exec -T app node worker/index.mjs create-owner owner@acme.example.com

echo "== running the onboarding journeys"
APP_URL=http://localhost:3201 \
MAILPIT_URL=http://localhost:8226 \
POSTGRES_CONTAINER=br-e2e-onboarding-postgres-1 \
  node "$ROOT/scripts/e2e-onboarding/run.mjs"
