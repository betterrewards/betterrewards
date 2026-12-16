import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { clicks } from "~/server/db/schema/index";
import { adminOverview, portalOverview } from "~/server/services/queries";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

// The current period is the UTC days 2026-06-01 to 2026-06-30, the previous one 2026-05-02 to
// 2026-05-31: whole days, whatever the time of `now`.
const NOW = new Date("2026-06-30T10:00:00.000Z");

describe("daily clicks of the overview and the portal", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let partnerA: string;
  let sequence = 0;

  async function click(
    partnerId: string,
    at: string,
    options: { bot?: boolean; source?: "snippet" | "code" } = {},
  ) {
    sequence += 1;
    await db.insert(clicks).values({
      id: `clk_series_${sequence}`,
      partnerId,
      code: "series",
      source: options.source ?? "snippet",
      isBot: options.bot ?? false,
      createdAt: new Date(at),
    });
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    const programId = await createProgramForTest(db);
    partnerA = await createPartnerForTest(db, programId);
    const partnerB = await createPartnerForTest(db, programId);
    await click(partnerA, "2026-05-01T23:00:00.000Z"); // before both periods
    await click(partnerA, "2026-05-02T00:00:00.000Z"); // first previous day
    await click(partnerA, "2026-05-31T23:59:59.000Z"); // last previous day
    await click(partnerA, "2026-06-01T00:00:00.000Z"); // first current day, before `since`
    await click(partnerA, "2026-06-15T12:00:00.000Z", { bot: true }); // a click, not a visit
    await click(partnerA, "2026-06-15T12:00:00.000Z", { source: "code" }); // attribution only
    await click(partnerA, "2026-06-30T23:00:00.000Z"); // today, after `now`
    await click(partnerB, "2026-06-15T12:00:00.000Z");
  });

  afterAll(async () => {
    await drop();
  });

  it("counts whole UTC days for the whole instance", async () => {
    const overview = await adminOverview(db, NOW);
    expect(overview.daily).toHaveLength(30);
    expect(overview.daily[0]?.day).toBe("2026-06-01");
    expect(overview.daily.at(-1)?.day).toBe("2026-06-30");
    expect(overview.daily.find((row) => row.day === "2026-06-15")).toEqual({
      day: "2026-06-15",
      clicks: 2,
      visits: 1,
    });
    expect(overview).toMatchObject({ clicks: 4, visits: 3, previousClicks: 2 });
  });

  it("counts one partner's clicks in the portal", async () => {
    const overview = await portalOverview(db, partnerA, NOW);
    expect(overview.daily).toHaveLength(30);
    expect(overview).toMatchObject({ clicks: 3, previousClicks: 2 });
  });
});
