# Testing

The suite is a pyramid, widest at the bottom. Each layer exists because the layer below
cannot catch its failures; no layer repeats the one below it.

| Layer | Where | What it proves |
|---|---|---|
| Unit | `packages/*/test`, `plugins/*/test`, `apps/worker/test` | Pure rules, schemas, signing, provider API clients. Fast, no I/O. |
| DB | `apps/app/test/db` | Schema, constraints and ledger triggers against real Postgres. |
| Integration | `apps/app/test/integration` | Service flows end to end in-process: signed webhooks through the real ingest/process path, fake provider gateways, real ledger writes. |
| Recorded replay | `apps/app/test/recorded` | Provider lifecycles recorded from real sandboxes replayed hermetically — in order, duplicated, and shuffled — reaching the same ledger. |
| Sandbox API | `e2e/api` | The provider clients (Apple, Google Play, PayPal, Wise) against the real sandboxes: a Vitest project, `pnpm test:sandbox <name>`, run by the e2e-* workflows with credentials. |
| Live smoke | `scripts/e2e-*` | The same money paths against real provider sandboxes and a real browser. Path-gated on push and scheduled weekly, so upstream API/SDK changes surface early. These are smoke checks against the outside world, **not** the merge gate; the layers above are. |

The browser journeys (onboarding, Stripe, RevenueCat) run as Playwright Test suites —
`*.spec.mjs` per directory with its own `playwright.config.mjs`, one worker and a serial
describe, because each is a single stateful flow against one compose stack: phases are
separate test cases (own reporting/retries) sharing server-side state by design. The
Apple/Google lifecycle scripts are interactive device harnesses (a human tester buys on a
device while the script follows provider notifications); they stay standalone drivers using
the shared helpers in `scripts/_lib`. Everything under `e2e/` is TypeScript and part of
`pnpm typecheck` (`e2e/tsconfig.json`).

## Running

```sh
pnpm test           # everything, hermetically (see below)
pnpm test:coverage  # same suite plus the coverage gate
pnpm verify         # typecheck + lint + test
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
`scripts/e2e-*/ci.sh` is self-contained (compose stack, logs on failure, cleanup).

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
- **Raw SQL in live scripts goes through `scripts/_lib/runner.mjs`.** One `db()` helper
  for every script, so a table rename touches one file; a repo invariant fails scripts
  that grow private copies. Prefer role/label/testid selectors in browser scripts over
  CSS ids.

## Coverage

`pnpm test:coverage` enforces the thresholds in `vitest.config.ts`. The denominator is
the logic layer (server, lib, packages, plugins, worker) over **all** source files, not
only imported ones — an untested new module lowers the number. Presentation
(components/routes) is excluded because vitest cannot harvest coverage from the
Playwright live runs that cover it; that gap is known and accepted, not hidden.

Thresholds are a ratchet: they sit just below the measured baseline and may only be
raised as coverage grows. Never lower a threshold to make a run pass — add the missing
test instead.

For the pure rules core, line coverage alone is a weak signal (it reads 100%), so
`pnpm mutate` runs Stryker against `packages/core` on demand. The score when this was
wired up is 92.74% (642 killed of 730 mutants); treat a falling score like a coverage
regression. It is not a CI gate — it takes jobs-minutes the hermetic suite does not.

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
