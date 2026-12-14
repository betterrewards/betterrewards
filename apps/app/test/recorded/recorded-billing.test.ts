import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Stripe } from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { createTestDatabase } from "../helpers/test-db";
import {
  type Delivery,
  inOrder,
  loadFixture,
  type RecordedFixture,
  type ReferralState,
  replay,
  reordered,
  resetReplayDatabase,
  stripeApi,
} from "./replay";

// Replays webhooks recorded from real provider sandboxes (see record.ts) and checks they reach
// the ledger the live run reached: in the recorded order, with every event delivered twice, and
// shuffled within the bursts a provider sends together, since no provider orders deliveries.

const FIXTURES = fileURLToPath(new URL("../fixtures/recorded/", import.meta.url));
// The fixtures are committed: a missing directory or an empty one is a broken checkout or
// a deleted fixture, and must fail loudly rather than silently skip the whole layer.
const files = readdirSync(FIXTURES).filter((name) => /\.json(\.gz)?$/.test(name));
if (files.length === 0) {
  throw new Error(`No recorded fixtures found in ${FIXTURES} (expected committed *.json.gz files)`);
}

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

type DbSlot = {
  db: Database;
  drop: () => Promise<void>;
  loadedSetup: RecordedFixture["setup"] | null;
};

describe("recorded provider webhooks", () => {
  const poolSize = Math.min(5, Math.max(1, files.length));
  const idle: DbSlot[] = [];
  const waiters: Array<(slot: DbSlot) => void> = [];
  let allSlots: DbSlot[] = [];

  beforeAll(async () => {
    allSlots = await Promise.all(
      Array.from({ length: poolSize }, async () => {
        const { db, drop } = await createTestDatabase();
        return { db, drop, loadedSetup: null };
      }),
    );
    idle.push(...allSlots);
  });

  afterAll(async () => {
    await Promise.all(allSlots.map((slot) => slot.drop()));
  });

  async function acquireSlot(setup: RecordedFixture["setup"]): Promise<DbSlot> {
    if (idle.length > 0) {
      const match = idle.findIndex((slot) => slot.loadedSetup === setup);
      const index = match !== -1 ? match : idle.length - 1;
      const [slot] = idle.splice(index, 1);
      if (slot) return slot;
    }
    return new Promise((resolve) => waiters.push(resolve));
  }

  function releaseSlot(slot: DbSlot): void {
    const next = waiters.shift();
    if (next) next(slot);
    else idle.push(slot);
  }

  async function run(
    fixture: RecordedFixture,
    deliveries: Delivery[],
    stripeClient: Stripe | null,
  ) {
    const slot = await acquireSlot(fixture.setup);
    try {
      const skipStaticSetup = slot.loadedSetup === fixture.setup;
      await resetReplayDatabase(slot.db, fixture, { skipStaticSetup });
      slot.loadedSetup = fixture.setup;
      return await replay(slot.db, fixture, deliveries, stripeClient, { skipSetup: true });
    } catch (error) {
      slot.loadedSetup = null;
      throw error;
    } finally {
      releaseSlot(slot);
    }
  }

  for (const file of files) {
    const fixture = loadFixture(`${FIXTURES}${file}`);
    const stripeClient =
      fixture.provider === "stripe" ? stripeApi({ replay: fixture.stripeApi ?? [] }) : null;

    describe(`${file}: ${fixture.scenario}`, () => {
      it.concurrent(
        "in the recorded order, reaches the live ledger",
        { timeout: 120_000 },
        async () => {
          const result = await run(fixture, inOrder(fixture.events), stripeClient);
          expect(result.failed).toEqual([]);
          expect(result.ledger).toEqual(fixture.expected);
        },
      );

      it.concurrent(
        "with every event delivered twice, reaches the same ledger",
        { timeout: 120_000 },
        async () => {
          const result = await run(
            fixture,
            reordered(fixture.events, { seed: 1, duplicate: true, shuffle: false }),
            stripeClient,
          );
          expect(result.failed).toEqual([]);
          expect(result.ledger).toEqual(fixture.expected);
        },
      );

      for (const seed of SEEDS) {
        it.concurrent(
          `shuffled within delivery bursts (seed ${seed}), reaches the same ledger`,
          { timeout: 120_000 },
          async () => {
            const result = await run(
              fixture,
              reordered(fixture.events, { seed, duplicate: true }),
              stripeClient,
            );
            expect(result.failed).toEqual([]);
            expect(withoutVoidReasons(result.ledger)).toEqual(withoutVoidReasons(fixture.expected));
          },
        );
      }
    });
  }
});
