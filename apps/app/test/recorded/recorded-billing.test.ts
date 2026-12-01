import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";
import {
  type Delivery,
  inOrder,
  loadFixture,
  type RecordedFixture,
  type ReferralState,
  replay,
  reordered,
  stripeApi,
} from "./replay";

// Replays webhooks recorded from real provider sandboxes (see record.ts) and checks they reach
// the ledger the live run reached: in the recorded order, with every event delivered twice, and
// shuffled within the bursts a provider sends together, since no provider orders deliveries.

const FIXTURES = fileURLToPath(new URL("../fixtures/recorded/", import.meta.url));
const files = (() => {
  try {
    return readdirSync(FIXTURES).filter((name) => /\.json(\.gz)?$/.test(name));
  } catch {
    return [];
  }
})();

/** Seeds of the shuffled orders; a failure names its seed so it can be reproduced. */
const SEEDS = [1, 2, 3];

/**
 * The ledger without void reasons. When notifications that each void the same payment arrive
 * together (Google Play sends SUBSCRIPTION_REVOKED and VOIDED_PURCHASE for one refund within a
 * second), the first one processed names the reason: the outcome is the same in any order.
 */
const withoutVoidReasons = (ledger: ReferralState[]) =>
  ledger.map((state) => ({
    ...state,
    entries: state.entries.map((entry) => entry.replace(/ void \S+ /, " void ")),
  }));

async function run(fixture: RecordedFixture, deliveries: Delivery[]) {
  const scratch = await createTestDatabase();
  try {
    return await replay(
      scratch.db,
      fixture,
      deliveries,
      fixture.provider === "stripe" ? stripeApi({ replay: fixture.stripeApi ?? [] }) : null,
    );
  } finally {
    await scratch.drop();
  }
}

describe.skipIf(!hasTestDatabase || files.length === 0)("recorded provider webhooks", () => {
  for (const file of files) {
    const fixture = loadFixture(`${FIXTURES}${file}`);

    describe(`${file}: ${fixture.scenario}`, () => {
      it("in the recorded order, reaches the live ledger", { timeout: 120_000 }, async () => {
        const result = await run(fixture, inOrder(fixture.events));
        expect(result.failed).toEqual([]);
        expect(result.ledger).toEqual(fixture.expected);
      });

      it(
        "with every event delivered twice, reaches the same ledger",
        { timeout: 120_000 },
        async () => {
          const result = await run(
            fixture,
            reordered(fixture.events, { seed: 1, duplicate: true, shuffle: false }),
          );
          expect(result.failed).toEqual([]);
          expect(result.ledger).toEqual(fixture.expected);
        },
      );

      for (const seed of SEEDS) {
        it(
          `shuffled within delivery bursts (seed ${seed}), reaches the same ledger`,
          { timeout: 120_000 },
          async () => {
            const result = await run(fixture, reordered(fixture.events, { seed, duplicate: true }));
            expect(result.failed).toEqual([]);
            expect(withoutVoidReasons(result.ledger)).toEqual(withoutVoidReasons(fixture.expected));
          },
        );
      }
    });
  }
});
