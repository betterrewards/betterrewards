#!/usr/bin/env bash
# App Store lifecycle run against the real app: builds the image, starts the compose stack with
# the App Store connected (sandbox), then runs scripts/e2e-app-store/lifecycle.ts while a
# tester buys in the app's TestFlight build. Apple's notifications are read back through its
# Notification History API, by the run and by the instance's own sync job (every minute here),
# so no public URL is needed and the app's notification URLs stay as they are.
#
#   APP_STORE_KEY_ID=… APP_STORE_ISSUER_ID=… APP_STORE_BUNDLE_ID=… APP_STORE_PRIVATE_KEY='…' \
#   CHROMIUM=<chrome binary> \
#   scripts/e2e-app-store/lifecycle.sh
#
# LIFECYCLE_MODE=live (default) or followup (see lifecycle.ts). SKIP_BUILD=1 reuses the image;
# KEEP=1 leaves the stack running.
set -euo pipefail

for name in APP_STORE_KEY_ID APP_STORE_ISSUER_ID APP_STORE_BUNDLE_ID APP_STORE_PRIVATE_KEY; do
  if [ -z "${!name:-}" ]; then echo "$name is required" >&2; exit 1; fi
done

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
COMPOSE=(docker compose -p br-e2e-ios -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" --env-file "$WORK/instance.env" --profile dev-mail)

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

# A followup syncs by hand, once the app has reported the purchase: a renewal read before its
# referral exists would be skipped for good.
if [ "${LIFECYCLE_MODE:-live}" = "followup" ]; then sync_cron="59 23 31 12 *"; else sync_cron="* * * * *"; fi
umask 077
cat > "$WORK/instance.env" <<ENV
AUTH_SECRET=$(openssl rand -base64 32)
APP_URL=http://localhost:3500
APP_PORT=3500
POSTGRES_PORT=55453
SMTP_HOST=mailpit
SMTP_PORT=1025
EMAIL_FROM=Rewards <rewards@example.com>
MAILPIT_UI_PORT=8435
MAILPIT_SMTP_PORT=1435
APP_STORE_MODE=sandbox
APP_STORE_SYNC_CRON=$sync_cron
ENV
# The key goes through the environment (compose interpolates it from there) on one line, with
# literal \n: an env file would cut it at the first newline.
APP_STORE_PRIVATE_KEY=$(node -e 'process.stdout.write(process.env.APP_STORE_PRIVATE_KEY.trim().replace(/\r?\n/g, "\\n"))')
export APP_STORE_PRIVATE_KEY APP_STORE_KEY_ID APP_STORE_ISSUER_ID APP_STORE_BUNDLE_ID

echo "== starting the stack"
"${COMPOSE[@]}" up -d --quiet-pull
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null http://localhost:3500/api/health && break
  sleep 2
done
curl -fsS -o /dev/null http://localhost:3500/api/health
"${COMPOSE[@]}" exec -T app node worker/index.mjs create-owner owner@acme.example.com

echo "== running the App Store lifecycle"
: > "$WORK/events.jsonl"
: > "$WORK/apple-api.jsonl"
cd "$ROOT/apps/app"
TEST_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55453/betterrewards RECORD_EVENTS="$WORK/events.jsonl" RECORD_APPLE_API="$WORK/apple-api.jsonl" \
  RECORD_DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55453/betterrewards \
  pnpm exec tsx ../../scripts/e2e-app-store/lifecycle.ts
