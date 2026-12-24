import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Database } from "~/server/db/index";
import { clicks, partners, referralCodes } from "~/server/db/schema/index";
import { findClick, openClickId } from "~/server/tracking/click-ids";
import { findActiveCode, recordClick, recordCodeAttribution } from "~/server/tracking/clicks";
import { CLICK_ENV } from "../helpers/clicks";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

const AT = new Date("2026-06-15T12:00:00.123Z");

describe("the click behind an id", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let partnerId: string;

  const activeCode = async (of: string) => {
    const [row] = await db.select().from(referralCodes).where(eq(referralCodes.partnerId, of));
    const code = await findActiveCode(db, row?.code ?? "");
    if (!code) throw new Error("no active code");
    return code;
  };
  const click = async () =>
    recordClick(
      { db, env: CLICK_ENV },
      {
        code: await activeCode(partnerId),
        source: "snippet",
        userAgent: "Mozilla/5.0",
        occurredAt: AT,
      },
    );

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    const programId = await createProgramForTest(db);
    await createPartnerForTest(db, programId);
    partnerId = await createPartnerForTest(db, programId);
  });
  afterAll(() => drop());

  it("says what was recorded, from the id alone too", async () => {
    const error = vi.spyOn(console, "error");
    const clickId = await click();
    expect(await findClick({ db, env: CLICK_ENV }, clickId)).toEqual({
      clickId,
      partnerId,
      source: "snippet",
      createdAt: AT,
    });
    const [partner] = await db.select().from(partners).where(eq(partners.id, partnerId));
    expect(openClickId(CLICK_ENV, clickId)).toEqual({
      partnerNumber: partner?.number,
      occurredAt: AT,
    });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("keeps an entered code's id random, and finds it all the same", async () => {
    const clickId = await recordCodeAttribution(db, {
      code: await activeCode(partnerId),
      occurredAt: AT,
    });
    expect(openClickId(CLICK_ENV, clickId)).toBeNull();
    expect(await findClick({ db, env: CLICK_ENV }, clickId)).toMatchObject({
      partnerId,
      source: "code",
    });
  });

  it("goes by the recorded click, and reports an id that says something else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const clickId = await click();
    const moved = new Date(AT.getTime() + 1000);
    await db.update(clicks).set({ createdAt: moved }).where(eq(clicks.id, clickId));
    expect((await findClick({ db, env: CLICK_ENV }, clickId))?.createdAt).toEqual(moved);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it("finds nothing for an id that was never recorded", async () => {
    expect(await findClick({ db, env: CLICK_ENV }, `clk_${"0".repeat(32)}`)).toBeNull();
  });
});
