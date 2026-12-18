import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allowSessionStart, OIDC_PROVIDER_ID } from "~/server/auth/auth";
import type { Database } from "~/server/db/index";
import { seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

// The OIDC provider (OIDC_*) signs in partners. Whoever runs it could assert any email, so it
// opens no owner or admin session unless OIDC_ALLOW_STAFF says the operator trusts it.

describe("OIDC sign-in", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    await seedUser(db, { id: "usr_admin", email: "admin@example.com", role: "admin" });
    await seedUser(db, { id: "usr_partner", email: "partner@example.com", role: "partner" });
  });

  afterAll(async () => {
    await drop();
  });

  it("starts partner sessions and keeps staff to their other sign-in methods", async () => {
    const strict = { OIDC_ALLOW_STAFF: false };
    expect(await allowSessionStart(db, strict, "usr_partner", OIDC_PROVIDER_ID)).toBe(true);
    expect(await allowSessionStart(db, strict, "usr_owner", OIDC_PROVIDER_ID)).toBe(false);
    expect(await allowSessionStart(db, strict, "usr_admin", OIDC_PROVIDER_ID)).toBe(false);
    // Email links and Google are not affected.
    expect(await allowSessionStart(db, strict, "usr_owner", undefined)).toBe(true);
    expect(await allowSessionStart(db, strict, "usr_owner", "google")).toBe(true);
    expect(
      await allowSessionStart(db, { OIDC_ALLOW_STAFF: true }, "usr_owner", OIDC_PROVIDER_ID),
    ).toBe(true);
  });
});
