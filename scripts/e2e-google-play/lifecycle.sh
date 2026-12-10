#!/usr/bin/env bash
# Google Play lifecycle run against the real app: builds the image, starts the compose stack with
# Google Play Billing configured, then runs scripts/e2e-google-play/lifecycle.ts, which relays the
# app's RTDN notifications from an end-to-end Pub/Sub pull subscription to the instance while a
# license tester buys on a device. No public tunnel is needed: the run pulls and forwards.
#
#   GOOGLE_PLAY_PACKAGE_NAME=… GOOGLE_PLAY_SERVICE_ACCOUNT_JSON='{…}' \
#   GOOGLE_PLAY_RTDN_SUBSCRIPTION=projects/<p>/subscriptions/<s> \
#   CHROMIUM=<chrome binary> \
#   scripts/e2e-google-play/lifecycle.sh
#
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running. RECORD_FIXTURE=<path> also
# records a replay fixture of the run (apps/app/test/recorded), which needs `pnpm install`.
set -euo pipefail

for name in GOOGLE_PLAY_PACKAGE_NAME GOOGLE_PLAY_SERVICE_ACCOUNT_JSON GOOGLE_PLAY_RTDN_SUBSCRIPTION; do
  if [ -z "${!name:-}" ]; then echo "$name is required" >&2; exit 1; fi
done

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
COMPOSE=(docker compose -p br-e2e-gp -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" --env-file "$WORK/instance.env" --profile dev-mail)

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

webhook_token="gp_e2e_$(openssl rand -hex 24)"
umask 077
cat > "$WORK/instance.env" <<ENV
AUTH_SECRET=$(openssl rand -base64 32)
APP_URL=http://localhost:3400
APP_PORT=3400
POSTGRES_PORT=55443
SMTP_HOST=mailpit
SMTP_PORT=1025
EMAIL_FROM=Rewards <rewards@example.com>
MAILPIT_UI_PORT=8425
MAILPIT_SMTP_PORT=1425
GOOGLE_PLAY_MODE=sandbox
APPROVE_CRON=* * * * *
GOOGLE_PLAY_SYNC_CRON=59 23 31 12 *
ENV
# The service account JSON goes through the environment (compose interpolates it from there):
# an env file would mangle its quotes.
export GOOGLE_PLAY_WEBHOOK_TOKEN="$webhook_token"
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=$(node -e 'process.stdout.write(JSON.stringify(JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON)))')
export GOOGLE_PLAY_SERVICE_ACCOUNT_JSON GOOGLE_PLAY_PACKAGE_NAME

echo "== starting the stack"
"${COMPOSE[@]}" up -d --quiet-pull
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null http://localhost:3400/api/health && break
  sleep 2
done
curl -fsS -o /dev/null http://localhost:3400/api/health
"${COMPOSE[@]}" exec -T app node worker/index.mjs create-owner owner@acme.example.com

echo "== running the Google Play lifecycle"
: > "$WORK/events.jsonl"
: > "$WORK/google-api.jsonl"
cd "$ROOT/apps/app"
TEST_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55443/betterrewards RECORD_EVENTS="$WORK/events.jsonl" RECORD_GOOGLE_API="$WORK/google-api.jsonl" \
  RECORD_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55443/betterrewards \
  pnpm exec tsx ../../scripts/e2e-google-play/lifecycle.ts
