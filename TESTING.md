# Testing

The suite is a pyramid, widest at the bottom. Each layer exists because the layer below
cannot catch its failures; no layer repeats the one below it.

| Layer | Where | What it proves |
|---|---|---|
| Unit | `packages/*/test`, `plugins/*/test`, `apps/worker/test`, `apps/app/test/unit` | Pure rules, schemas, signing, provider API clients. Fast, no I/O. Money/currency conversions also carry fast-check property tests (round-trips). |
| DB | `apps/app/test/db` | Schema, constraints and ledger triggers against real Postgres. |
| Integration | `apps/app/test/integration` | Service flows end to end in-process: signed webhooks through the real ingest/process path, fake provider gateways, real ledger writes. |
| Component | `apps/app/test/components` | Interactive components in jsdom with Testing Library, found by role and label with the real English messages: what they show, what they send, what they refuse. Server functions are mocked at their module. |
| Recorded replay | `apps/app/test/recorded` | Provider lifecycles recorded from real sandboxes replayed hermetically — in order, duplicated, and shuffled — reaching the same ledger. |
| Browser (gate) | `e2e/app` | The product in a real browser against the built image: setup wizards, a partner's journey, the money path from click to payout email, every admin and portal page. No external account (RevenueCat webhooks are signed locally). Runs on every PR. |
| Sandbox API | `e2e/api` | The provider clients (App Store, Google Play, PayPal, Wise) against the real sandboxes: a Vitest project, `pnpm test:sandbox <name>`, run by the e2e-* workflows with credentials. |
| Sandbox browser | `e2e/sandbox` | The money paths against real Stripe and RevenueCat accounts. Path-gated on push and weekly, so upstream API changes surface early: smoke checks against the outside world, **not** the merge gate. |

All browser suites share one Playwright config (`e2e/playwright.config.ts`, projects `app`,
`stripe`, `revenuecat`), the fixtures in `e2e/fixtures.ts` and the typed helpers in
`e2e/support`, and run against a compose stack of the built image started by a stack script
(`e2e/app.sh`, `e2e/sandbox/*.sh`, sharing `e2e/stack.sh`). Failures keep a trace, a
screenshot and a video in the HTML report (`playwright-report/`), uploaded by CI.

The web payment providers (Paddle, Polar, Creem, Dodo Payments and Waffo Pancake) share the kernel in
`apps/app/src/server/billing/web`: its unit/DB suite is `apps/app/test/unit/web-coupons.test.ts`
and `apps/app/test/integration/web-billing-kernel.test.ts`, the shared Standard Webhooks
verifier has its own suite in `plugins/billing/standard-webhooks/test`, and each provider's
plugin package test lives in `plugins/billing/<provider>/test`. Provider webhook integrations
post through the real webhook handler with `apps/app/test/helpers/web-billing.ts`; the browser
gate seeds a connection and posts locally signed webhooks with `e2e/support/web-billing.ts`.
Canonical pipeline extensions (line-item eligibility, targeted refund restoration) are covered
by `apps/app/test/integration/canonical-extensions.test.ts`.

- **The gate (`app`) is independent tests.** The `freshInstance` option resets the instance
  before each test and seeds its owner; a test seeds the rest through the app's own
  services (`e2e/support/seed.ts`) and deep-links to what it is about. Any subset, in any
  order, passes on its own.
- **The sandbox projects are one lifecycle each** (`test.describe.serial`): Stripe test
  clocks and RevenueCat's renewal clock drive a single real history, phase by phase.
- The App Store and Google Play lifecycles need a human buying on a device while the
  script follows the store, so they are interactive harnesses (`scripts/e2e-app-store`,
  `scripts/e2e-google-play`, run with tsx) on the same typed helpers
  (`e2e/support/harness.ts`).

Everything under `e2e/` and `scripts/` is TypeScript in `pnpm typecheck`
(`e2e/tsconfig.json`) and reads the database through the app's Drizzle schema, so a schema
change that breaks a suite fails the typecheck.

## Running

```sh
pnpm test           # everything, hermetically (see below)
pnpm test:coverage  # same suite plus the coverage gate
pnpm verify         # typecheck + lint + test
pnpm test:e2e       # the browser gate: builds the image, starts a stack, runs e2e/app
                    #   (once: pnpm exec playwright install chromium; SKIP_BUILD=1 reuses the image)
```

`pnpm test` needs a Postgres. CI provides one as a service container via
`TEST_DATABASE_URL`; otherwise `apps/app/test/global-setup.ts` starts one with
Testcontainers (random port, own container per run, reaped even if the run is killed) and
hands its URL to the workers through Vitest's `provide`/`inject`. Without Docker the run
fails with instructions. Database-backed suites must never silently skip in a default run.

There is no global test timeout beyond Vitest's defaults: a test that needs more sets its
own (`it(name, fn, ms)`), which keeps slow tests visible. In GitHub Actions failures are
annotated on the PR and a JUnit report plus the HTML coverage report are uploaded as the
`vitest-reports` artifact.

Live runs need real sandbox credentials and a Chrome binary (`CHROMIUM`); each
`e2e/sandbox/*.sh` and `scripts/e2e-*/lifecycle.sh` is self-contained (compose stack, logs
on failure, cleanup).

## Authoring rules

- **Own the defaults in factories.** Seed through `test/helpers/factories.ts`
  (`seedUser`, `createProgramForTest`, `createPartnerForTest`, …) and override only what
  the scenario varies. A service input change is then a one-file fix, not a sweep.
- **Assert on observable effects.** Read results through `test/helpers/ledger.ts`
  (`ledgerOf(db, { partnerId })`) and assert on ledger rows/state, not on internal
  return-object shapes or table/column names. Internal refactors should not turn tests red.
- **Tests are independent.** Each test builds its own scenario data (partner, click,
  customer) with unique names/emails/ids and filters assertions to it. No numbered
  narrative steps that only pass in order; shuffle order must stay green.
- **Fake at boundaries, never mock internals.** Use the hand-written fakes in
  `test/fixtures/` (e.g. `FakeStripeGateway`) and real Postgres. New boundaries get a
  fake next to the existing ones.
- **Deterministic time.** Inject `now` rather than reading the wall clock; timestamps in
  fixtures are fixed, shuffle seeds are named in failures.
- **Browser tests use Playwright's own tools.** The `page`/`browser` fixtures (never a
  hand-launched browser), web-first assertions (`expect(locator)`), `expect.poll` (or
  `eventually`, which returns the value) for state the app reaches asynchronously, and
  role/label/test-id locators. A fixed wait (`settle`) only to prove something does not
  happen after an outside system's documented delay, with the reason at the call site.
- **e2e code reads the database through `e2e/support/db.ts`.** Typed Drizzle reads, no SQL
  strings and no client of its own (a repo invariant checks it).

## Coverage

`pnpm test:coverage` enforces the thresholds in `vitest.config.ts`. The denominator is
the logic layer plus components (server, lib, components, packages, plugins, worker)
over **all** source files, not only imported ones — an untested new module lowers the
number. Routes/pages stay excluded: they are covered by the browser suite (`e2e/app`, on
every PR), whose coverage vitest cannot see. Components have their own ratchet glob
(starting at lines 8 / branches 5; interactive logic only, most of the directory is
presentational shells).

Thresholds are a ratchet: they sit just below the measured baseline and may only be
raised as coverage grows. Never lower a threshold to make a run pass — add the missing
test instead.

For the pure rules core, line coverage alone is a weak signal (it reads 100%), so
`pnpm mutate` runs Stryker against `packages/core`. The score when this was wired up is
92.74% (676 killed of 730 mutants). A weekly scheduled workflow
(`.github/workflows/mutate.yml`) re-runs it with the break threshold from
`stryker.config.mjs`; it is not a PR gate — it takes jobs-minutes the hermetic suite
does not.

## Recorded fixtures

`apps/app/test/fixtures/recorded/*.json.gz` are recorded from live sandbox runs
(`scripts/e2e-record`) and replayed by `apps/app/test/recorded`. Intentional
non-determinism there is the point: duplicate and shuffled deliveries must reach the
same ledger. If replay fails with "columns the schema no longer has", the schema was
renamed or dropped — rewrite or re-record the fixture; do not widen the ignore list
without a dated reason.

## Flakes

Most flakes are external (live sandbox state), not product bugs. Policy:

1. Re-run the failed job once (`gh run rerun <id> --failed`). A pass on rerun is recorded
   as a flake, not a pass to celebrate silently.
2. The same failure twice in a row is a bug until proven otherwise: read the job log,
   check whether the provider sandbox changed state, and fix the script or the code.
3. Hermetic layers (unit/integration/replay) do not get retries: a flake there is a real
   defect in the test or the code, and it blocks until understood.
