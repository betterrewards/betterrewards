# AGENTS.md

betterrewards is a self-hosted referral and commission service. `docs/ARCHITECTURE.md` maps the
system; `CONTRIBUTING.md` covers setup and where new code goes. Read the module you are changing
and its tests before editing.

Before finishing: `pnpm verify`. Run `pnpm --filter @betterrewards/app build` when routes or build
config change. CI also rejects an edited applied migration and a stale `routeTree.gen.ts`.

Rules the code cannot infer:

- **Money is append-only.** A refund, dispute or failed payout becomes a new reversing entry;
  never edit or delete an earning to correct it. When a new case is unclear, write the test in
  `packages/core` first.
- **No custody, no client trust.** betterrewards never holds funds and never books a
  client-reported amount. Payouts use the owner's credentials or a CSV the owner pays themselves.
- **Record changed decisions.** Update `docs/decisions/README.md` when a change alters money
  semantics, attribution, or data shared with the optional network.

Everything else — bilingual UI strings, module boundaries, serverless request scope, fixture
data, migration generation — is enforced by `pnpm verify`. Read the failure, not a checklist.
