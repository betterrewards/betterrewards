#!/usr/bin/env bash
# The merge-gate browser suite (Playwright project "app"): builds the image, starts a fresh
# compose stack with no external accounts and runs e2e/app against it. Each test resets the
# instance and seeds what it needs (e2e/support/seed.ts).
#
#   e2e/app.sh [playwright args...]     (after `pnpm install` and `pnpm exec playwright install chromium`)
#
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running.
set -euo pipefail
source "$(dirname "$0")/stack.sh"

stack_init br-e2e-app 3201 55442 8226 1226
stack_up
echo "== running the app suite"
stack_playwright app "$@"
