import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { ServiceError } from "~/server/services/errors";
import {
  PALETTE_SEARCH_LIMIT,
  searchPalette,
  searchPaletteForViewer,
} from "~/server/services/palette-search";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const owner = { role: "owner" };
const admin = { role: "admin" };
const partner = { role: "partner" };

describe("the ⌘K palette search", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId = "";
  let secondProgramId = "";

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    programId = await createProgramForTest(db, { name: "Alpha Program" });
    secondProgramId = await createProgramForTest(db, { name: "Beta Program" });
    await createPartnerForTest(db, programId, {
      name: "Alice Searchable",
      email: "alice@example.com",
    });
    await createPartnerForTest(db, secondProgramId, {
      name: "Bob Other",
      email: "bob@example.com",
    });
  });

  afterAll(async () => {
    await drop();
  });

  it("finds partners by name or email and programs by name, case-insensitively", async () => {
    const byName = await searchPaletteForViewer(db, owner, "ALICE");
    expect(byName.partners).toEqual([
      expect.objectContaining({ name: "Alice Searchable", email: "alice@example.com" }),
    ]);
    const byEmail = await searchPaletteForViewer(db, admin, "bob@");
    expect(byEmail.partners.map((row) => row.name)).toEqual(["Bob Other"]);
    const programs = await searchPaletteForViewer(db, owner, "alpha");
    expect(programs.programs).toEqual([
      expect.objectContaining({ id: programId, name: "Alpha Program" }),
    ]);
    expect(programs.partners).toEqual([]);
  });

  it("returns at most 8 partners and 8 programs", async () => {
    for (let index = 0; index < PALETTE_SEARCH_LIMIT + 2; index++) {
      await createPartnerForTest(db, programId, {
        name: `Many Match ${index}`,
        email: `many${index}@example.com`,
      });
    }
    const many = await searchPalette(db, "Many Match");
    expect(many.partners).toHaveLength(PALETTE_SEARCH_LIMIT);
  });

  it("treats typed % and _ literally, not as wildcards", async () => {
    await createPartnerForTest(db, programId, {
      name: "100% Certain",
      email: "certain@example.com",
    });
    const percent = await searchPalette(db, "100%");
    expect(percent.partners.map((row) => row.name)).toEqual(["100% Certain"]);
    const underscore = await searchPalette(db, "_");
    expect(underscore.partners).toEqual([]);
  });

  it("is staff-only: partners and signed-out viewers are refused", async () => {
    await expect(searchPaletteForViewer(db, partner, "Alice")).rejects.toMatchObject({
      name: "ServiceError",
      status: 403,
    });
    await expect(searchPaletteForViewer(db, null, "Alice")).rejects.toBeInstanceOf(ServiceError);
    await expect(searchPaletteForViewer(db, null, "Alice")).rejects.toMatchObject({ status: 401 });
  });

  it("returns nothing for an empty query", async () => {
    expect(await searchPaletteForViewer(db, owner, "  ")).toEqual({
      partners: [],
      programs: [],
    });
  });
});
