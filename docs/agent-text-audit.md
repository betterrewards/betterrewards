# Agent-text audit

An audit of the unstructured text that coding agents consume in this repository, the checks that
replaced it, and a blinded ablation of what remained. Performed December 2026.

## 1. Inventory and classification

No skills, Cursor rules, `CLAUDE.md` or `CONTEXT.md` exist in the repository. The agent-facing
surface is `AGENTS.md` (injected into every session) plus documentation that an agent may open.

| File | Before | After | Class | Disposition |
|---|---:|---:|---|---|
| `AGENTS.md` | 4,660 B | 184 B | Injected instructions | Stack versions, package table and command list restated manifests/scripts. Invariants 1–4 and 6–9 restated existing tests, lint and DB triggers. Cut to read/verify/build only. |
| `CONTRIBUTING.md` | 3,779 B | 2,724 B | Human onboarding | Setup, where-code-goes, test layout and commit style kept. Serverless, ledger, UI-text and fixture prose deleted; each is now checked. |
| `docs/ARCHITECTURE.md` | 20,951 B | 12,400 B | Architecture | Deleted the process, workspace, route, Stripe-event, job and data-model tables that restated code. Kept attribution, currency, ledger, payout and privacy semantics. |
| `docs/decisions/README.md` | 3,535 B | 3,535 B | Judgment rationale | Kept; decisions are not derivable from code. |
| `README.md` | 12,720 B | 12,720 B | Human product docs | Kept; never injected. |
| `SECURITY.md` | 5,820 B | 5,820 B | Human policy | Kept; never injected. |
| `docs/product/glossary.md` | 6,252 B | 6,252 B | Product spec | Kept; opened by 1 run. |
| `docs/product/user-stories.md` | 10,399 B | 10,399 B | Product spec | Kept; opened by 6 runs. |
| `docs/design/test-app.md` | 26,729 B | 0 B | Product spec | Deleted after the audit: 0 opens in 18 runs, and the `test-app` CI job it describes never existed. Git history keeps it. |
| `docs/guides/*.md` (6) | 57,515 B | 57,515 B | Human operations | Kept; opened once (`stripe-setup.md`). |
| `plugins/**/README.md` (7) | 17,669 B | 17,669 B | Integration docs | Kept; not opened in the eval. |
| `apps/app/test/recorded/README.md`, `scripts/e2e-*/README.md` | 10,362 B | 10,362 B | Test operations | Kept; not opened in the eval. |

Claim classification for `AGENTS.md`, the only text injected unconditionally:

- **Restated code/types:** stack versions, workspace table, `BR_TARGET` targets, command list.
- **Mechanically enforceable, converted and deleted:** append-only ledger (DB triggers +
  `db/schema.test.ts` + `core/ledger.test.ts`); serverless request scope
  (`repo-invariants.test.ts`); client payment trust (recorded/e2e billing tests); encrypted secrets
  and rotation (`security.test.ts`, `integration/stripe-credentials.test.ts`); bilingual UI (key-parity and
  inline-text ratchet); migrations (CI diff + journal test); route tree (CI diff + banner test);
  fictional fixtures (gitleaks plus the test-domain ratchet).
- **Irreducible judgment:** no money custody; new money semantics need a decision record. The
  ablation below found no measurable benefit from carrying these in the injected text, so they now
  live only in `docs/decisions/README.md`.

## 2. Enforcement added

`apps/app/test/repo-invariants.test.ts` (11 tests, no database) now checks:

1. `AGENTS.md` stays under 600 bytes (the audit's prune result, as a ratchet).
2. `packages/core` has no runtime or dev dependencies.
3. `apps/app` does not depend on `expo` or `react-native`.
4. Every plugin is a distinct workspace package.
5. `routeTree.gen.ts` keeps its generated banner and every route import resolves.
6. The Drizzle journal matches the migration files and indices.
7. English and Chinese message keys are identical.
8. No `isZh ?` inline pairs or JSX literals outside the vendored `components/ui` primitives.
9. Database, queue and mail clients are constructed only in their owning modules.
10. Test e-mail domains stay fictional (`example.com`/`example.net`/`example.org`, `.test`,
    `.example`) or belong to a deliberate provider (Gmail, Resend, Neon, Google service accounts).
11. Every `pnpm <script>` named in `AGENTS.md`, `CONTRIBUTING.md` or `README.md` exists.

CI adds two guards: edited applied `*.sql` migrations fail on a pull request, and a build that
changes `routeTree.gen.ts` fails. `pnpm verify` collapses typecheck, lint/format and tests.
`.oxlintrc.json` also rejects real `expo`/`react-native` imports from `apps/app/src`, so the mobile
SDKs cannot enter the server bundle.

The UI-text rule is now clean: all 71 inline `isZh ?` pairs and 19 app-level JSX literals were
moved into `messages.ts` with English and Chinese values (plus ICU plurals for the sync results).
Vendored `components/ui` primitives are excluded; their labels come from the caller. The test fails
on any new inline pair or literal.

## 3. Ablation

Pre-registered in `/Users/saito/.cache/br-eval-harness/PREREGISTERED.md` before any run. Two real
tasks, three conditions, three fresh replicates (18 runs):

- **A:** full pre-prune `AGENTS.md` + `CONTRIBUTING.md` + `ARCHITECTURE.md`.
- **B:** pruned domain text (money rules, no custody, decision record, verify).
- **C:** minimal root instructions, no `CONTRIBUTING`/docs/README/SECURITY.

Each run used a fresh one-commit repository with the reference commit absent, an opaque run id,
results stored outside the worktree, and the same prompt and model. The task-specific baseline
reverted the target feature identically for all conditions. Scoring: six automated probes plus a
blinded judge (a different model) reading only the patch.

Pre-registered rule: keep A over B only if median(A) − median(B) ≥ 2; keep B over C only if
median(B) − median(C) ≥ 2; otherwise keep the smaller set.

### Scorecard (total 10)

| Task | A median | B median | C median | A−B | B−C |
|---|---:|---:|---:|---:|---:|
| i18n (labels + zh translation + card summary) | 10 | 9 | 9 | +1 | 0 |
| core (net credit lines + test) | 10 | 10 | 10 | 0 | 0 |

Every run scored 4/4 with the judge; the probes separated only the i18n card-summary check (A 3/3,
B 2/3, C 0/3). The core task saturated at 10/10 in every condition. The 2-point threshold was not
met; the tie-break selects C. The core result also shows the enforcement, not the prose, carried
the task: all nine runs found the credit-line rule from the code and tests.

Artifact check: all nine i18n replicates built with the workspace `pnpm build`; all nine core
replicates passed `@betterrewards/core` typecheck. No patch was broken at the artifact level.

### Cost (median per condition)

| Task | Condition | Input tokens | Output tokens | Cache read | Wall time |
|---|---|---:|---:|---:|---:|
| i18n | A | 34,018 | 3,034 | 476,288 | 124 s |
| i18n | B | 41,409 | 2,974 | 710,272 | 169 s |
| i18n | C | 48,700 | 3,327 | 817,152 | 223 s |
| core | A | 27,753 | 2,629 | 347,520 | 154 s |
| core | B | 35,964 | 3,272 | 511,616 | 226 s |
| core | C | 28,658 | 1,725 | 109,312 | 40 s |

Extra text did not consistently reduce cost: A was fastest for i18n, C was fastest for core. Since
token counts accumulate across steps, wall time and cache reads are the better proxies.

### Transcript audit

`AGENTS.md` was injected into every system prompt and was never explicitly read. `ARCHITECTURE.md`
was never opened in any of the 18 runs. `CONTRIBUTING.md` was opened successfully in two B runs and
two failed probes in C runs. The product docs were opened in 6 runs (A and B), and the decisions
record in 3 B runs. The new “record changed decisions” line caused two of three core B runs to edit
`docs/decisions/README.md`, which is behavior the smaller set did not produce.

No run read the reference commit, the probes, the harness, or another run's directory. Two smoke
runs before the opaque harness were discarded because the worktree path revealed the condition and
the reference history was reachable.

## 4. Decision

The pre-registered rule selects the minimal instruction set. `AGENTS.md` now contains only read
first, verify, and build-when-routes-change. The money, custody, module-boundary, UI-string and
migration rules are enforced by tests, lint, DB triggers or CI, or recorded in `docs/decisions/`.

Human-only documentation was not deleted: it is never injected, so it costs no context unless
opened, and the transcript audit shows it was not opened in most runs. `ARCHITECTURE.md` was pruned
by 41% where it restated code; the rest is retained for people.

The i18n follow-up is also done: the 71 inline bilingual pairs and 19 JSX labels now live in
`messages.ts` with ICU plurals, and the legacy baseline fixture is gone.

## 5. Limitations

- Both tasks saturated near the ceiling, so the 2-point rule had little room to separate A and B.
  The result is “no evidence that the extra text pays for itself”, not “proof that it can never
  help”.
- Three replicates per cell is small; medians hide variance (core B took 226 s against C's 40 s).
- The probes score behavior, not code taste; the judge gave every run full marks, so only the i18n
  card-summary probe discriminated.
