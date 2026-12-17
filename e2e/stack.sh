#!/usr/bin/env bash
# Shared plumbing for the e2e stack scripts (sourced, not run): a fresh compose stack of the
# app image with Mailpit, its environment for Playwright, logs on failure and cleanup.
#
#   source e2e/stack.sh
#   stack_init <compose project> <app port> <postgres port> <mailpit UI port> <mailpit SMTP port>
#   stack_env KEY=value ...           # extra instance settings, before stack_up
#   stack_up                          # build (unless SKIP_BUILD=1), start, wait for health
#   stack_on_exit "command"           # extra cleanup (forwarders, tunnels)
#   stack_logs_on_failure "command"   # extra logs when the run fails
#   stack_playwright <project> [playwright args...]
#
# KEEP=1 leaves the stack running after the run.

STACK_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
STACK_WORK=$(mktemp -d)
STACK_EXIT_HOOKS=()
STACK_LOG_HOOKS=()

stack_cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    echo "::group::stack logs"
    "${STACK_COMPOSE[@]}" logs --no-color --tail 200 || true
    # (The +-expansions keep bash 3.2, macOS's, from failing on an empty array under set -u.)
    for hook in ${STACK_LOG_HOOKS[@]+"${STACK_LOG_HOOKS[@]}"}; do eval "$hook" || true; done
    echo "::endgroup::"
  fi
  for hook in ${STACK_EXIT_HOOKS[@]+"${STACK_EXIT_HOOKS[@]}"}; do
    eval "$hook" >/dev/null 2>&1 || true
  done
  if [ "${KEEP:-0}" != "1" ]; then
    "${STACK_COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$STACK_WORK"
  exit "$status"
}

stack_init() {
  STACK_PROJECT=$1
  STACK_APP_PORT=$2
  STACK_PG_PORT=$3
  STACK_MAIL_PORT=$4
  STACK_AUTH_SECRET=$(openssl rand -base64 32)
  STACK_COMPOSE=(docker compose -p "$STACK_PROJECT" -f "$STACK_ROOT/docker-compose.yml"
    --project-directory "$STACK_ROOT" --env-file "$STACK_WORK/instance.env" --profile dev-mail)
  trap stack_cleanup EXIT
  umask 077
  cat > "$STACK_WORK/instance.env" <<ENV
AUTH_SECRET=$STACK_AUTH_SECRET
APP_URL=http://localhost:$STACK_APP_PORT
APP_PORT=$STACK_APP_PORT
POSTGRES_PORT=$STACK_PG_PORT
SMTP_HOST=mailpit
SMTP_PORT=1025
EMAIL_FROM=Rewards <rewards@example.com>
MAILPIT_UI_PORT=$STACK_MAIL_PORT
MAILPIT_SMTP_PORT=$5
APPROVE_CRON=* * * * *
ENV
  export APP_URL="http://localhost:$STACK_APP_PORT"
  export MAILPIT_URL="http://localhost:$STACK_MAIL_PORT"
  export TEST_DATABASE_URL="postgres://betterrewards:betterrewards@localhost:$STACK_PG_PORT/betterrewards"
  export AUTH_SECRET="$STACK_AUTH_SECRET"
}

stack_env() {
  for line in "$@"; do echo "$line" >> "$STACK_WORK/instance.env"; done
}

stack_on_exit() { STACK_EXIT_HOOKS+=("$1"); }

# The sandbox suites need a public URL for the providers' webhooks. By default each opens a
# Cloudflare quick tunnel (falling back to localhost.run); both are rate-limited. A tunnel of your
# own replaces them: a Cloudflare named tunnel whose public hostname serves the suite's app port
# (E2E_APP_PORT overrides it), given as E2E_TUNNEL_URL=https://<hostname> and, to run its
# connector here, E2E_TUNNEL_TOKEN=<tunnel token>. Sets tunnel_url and returns 0; returns 1 when
# none is set.
#
# The connector (container br-e2e-own-tunnel) stays up between runs: after a connector stops,
# Cloudflare keeps routing some requests to it for a while and they fail with 502, which would
# lose the next run's webhooks. It serves the app port publicly while it runs; stop it when done
# with `docker rm -f br-e2e-own-tunnel`.
stack_own_tunnel() {
  [ -n "${E2E_TUNNEL_URL:-}" ] || return 1
  if [ -n "${E2E_TUNNEL_TOKEN:-}" ]; then
    local name=br-e2e-own-tunnel
    if [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" != "true" ]; then
      docker rm -f "$name" >/dev/null 2>&1 || true
      # The token goes through the environment, not the command line.
      TUNNEL_TOKEN="$E2E_TUNNEL_TOKEN" docker run -d --name "$name" --network host -e TUNNEL_TOKEN \
        cloudflare/cloudflared:2024.12.2 tunnel --no-autoupdate run >/dev/null
    fi
    stack_logs_on_failure "docker logs --tail 50 $name 2>&1"
  fi
  tunnel_url="${E2E_TUNNEL_URL%/}"
}
stack_logs_on_failure() { STACK_LOG_HOOKS+=("$1"); }

stack_up() {
  if [ "${SKIP_BUILD:-0}" != "1" ]; then
    echo "== building the image"
    docker build -q -t betterrewards:local "$STACK_ROOT" >/dev/null
  fi
  echo "== starting the stack"
  "${STACK_COMPOSE[@]}" up -d --quiet-pull
  for _ in $(seq 1 360); do
    curl -fsS -o /dev/null "$APP_URL/api/health" 2>/dev/null && return 0
    sleep 0.5
  done
  curl -fsS -o /dev/null "$APP_URL/api/health"
}

stack_playwright() {
  local project=$1
  shift
  "$STACK_ROOT/node_modules/.bin/playwright" test --config "$STACK_ROOT/e2e/playwright.config.ts" \
    --project="$project" "$@"
}
