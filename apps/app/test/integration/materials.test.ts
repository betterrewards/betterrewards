import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { pgErrorCode } from "~/server/db/errors";
import {
  auditEvents,
  partners,
  programMaterialFiles,
  programMaterials,
  programs,
} from "~/server/db/schema/index";
import {
  createMaterial,
  deleteMaterial,
  listMaterials,
  listOfferedMaterials,
  findReadableImage,
  loadMaterialBytes,
  replaceMaterialImage,
  updateMaterial,
} from "~/server/services/materials";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

// Program materials (plan phase 4): text/link/image a partner posts as-is. The image
// bytes live apart and never ride along in a list; who may read an image is checked
// on its metadata before any byte loads.

const ACTOR = "usr_owner";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

const textInput = (programId: string, title = "Caption") => ({
  programId,
  kind: "text" as const,
  title,
  body: "Try it: {link} with code {code}",
});

async function dbErrorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return pgErrorCode(error);
  }
}

describe("program materials", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let seq = 0;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
  });

  afterAll(async () => {
    await drop?.();
  });

  async function scenario(destinationUrl = "https://www.saas.example.com/") {
    const n = ++seq;
    const programId = await createProgramForTest(db, {
      name: `Materials Program ${n}`,
      destinationUrl,
      webProductIds: [],
    });
    return { programId };
  }

  it("creates one of each kind, lists newest first with no bytes, and audits without the body", async () => {
    const { programId } = await scenario();
    const text = await createMaterial(db, textInput(programId), ACTOR);
    const link = await createMaterial(
      db,
      {
        programId,
        kind: "link",
        title: "Pricing",
        url: "https://saas.example.com/pricing?plan=pro#top",
      },
      ACTOR,
    );
    const image = await createMaterial(
      db,
      { programId, kind: "image", title: "Banner", mimeType: "image/png", bytes: PNG },
      ACTOR,
    );
    expect(text).toMatchObject({ kind: "text", body: "Try it: {link} with code {code}" });
    expect(link.url).toBe("https://saas.example.com/pricing?plan=pro#top");
    expect(image).toMatchObject({
      kind: "image",
      mimeType: "image/png",
      sizeBytes: PNG.byteLength,
    });
    expect(image.hash).toMatch(/^[0-9a-f]{64}$/);
    for (const view of [text, link, image]) {
      expect(view).not.toHaveProperty("data");
    }

    // Pin distinct timestamps so the order assertion cannot flake on a tie.
    await db
      .update(programMaterials)
      .set({ createdAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(programMaterials.id, text.id));
    await db
      .update(programMaterials)
      .set({ createdAt: new Date("2026-01-02T00:00:00Z") })
      .where(eq(programMaterials.id, link.id));
    await db
      .update(programMaterials)
      .set({ createdAt: new Date("2026-01-03T00:00:00Z") })
      .where(eq(programMaterials.id, image.id));

    const listed = await listMaterials(db, programId);
    expect(listed.map((row) => row.title)).toEqual(["Banner", "Pricing", "Caption"]);
    expect(JSON.stringify(listed)).not.toContain('"data"');
    expect(listed.every((row) => !row.linkStale)).toBe(true);

    const [file] = await db
      .select()
      .from(programMaterialFiles)
      .where(eq(programMaterialFiles.materialId, image.id));
    expect(Buffer.compare(file?.data ?? Buffer.alloc(0), Buffer.from(PNG))).toBe(0);

    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "material.created"));
    expect(audits).toHaveLength(3);
    expect(JSON.stringify(audits.map((row) => row.data))).not.toContain("Try it");
    expect(JSON.stringify(audits.map((row) => row.data))).not.toContain("pricing");
  });

  it("refuses oversized titles and bodies, and links off the program's site", async () => {
    const { programId } = await scenario();
    await expect(
      createMaterial(db, { ...textInput(programId), title: "  " }, ACTOR),
    ).rejects.toMatchObject({ code: "invalid_title" });
    await expect(
      createMaterial(db, { ...textInput(programId), title: "x".repeat(121) }, ACTOR),
    ).rejects.toMatchObject({ code: "invalid_title" });
    await expect(
      createMaterial(db, { ...textInput(programId), body: " " }, ACTOR),
    ).rejects.toMatchObject({ code: "invalid_body" });
    await expect(
      createMaterial(db, { ...textInput(programId), body: "x".repeat(4001) }, ACTOR),
    ).rejects.toMatchObject({ code: "invalid_body" });

    const link = (url: string) =>
      createMaterial(db, { programId, kind: "link" as const, title: "Page", url }, ACTOR);
    await expect(link("not a url")).rejects.toMatchObject({ code: "invalid_url" });
    await expect(link("http://saas.example.com/pricing")).rejects.toThrow(/https/);
    await expect(link("https://saas.example.com.evil.example/pricing")).rejects.toThrow(/own site/);
    await expect(link("https://evil-saas.example.com/pricing")).rejects.toThrow(/own site/);
    await expect(link("https://saas.example.com:8443/pricing")).rejects.toThrow(/own site/);
    await expect(link("https://user:pw@saas.example.com/pricing")).rejects.toThrow(/user name/);

    // A via from somebody else's shared link is dropped, never saved.
    const saved = await link("https://www.saas.example.com/pricing?via=someone&plan=pro#top");
    expect(saved.url).toBe("https://www.saas.example.com/pricing?plan=pro#top");
    expect(await listMaterials(db, programId)).toHaveLength(1);
  });

  it("sniffs images: SVG, a wrong declared type, empty and over 2 MB are refused", async () => {
    const { programId } = await scenario();
    const image = (bytes: Uint8Array, mimeType: string) =>
      createMaterial(
        db,
        { programId, kind: "image" as const, title: "Pic", mimeType, bytes },
        ACTOR,
      );
    await expect(image(SVG, "image/svg+xml")).rejects.toMatchObject({
      code: "unsupported_file_type",
    });
    await expect(image(PNG, "image/jpeg")).rejects.toMatchObject({
      code: "unsupported_file_type",
    });
    await expect(image(PNG, "image/jpeg")).rejects.toThrow(/does not match/);
    await expect(image(new Uint8Array(0), "image/png")).rejects.toMatchObject({
      code: "invalid_file",
    });
    const tooBig = new Uint8Array(2 * 1024 * 1024 + 1);
    tooBig.set(PNG);
    await expect(image(tooBig, "image/png")).rejects.toMatchObject({
      code: "file_too_large",
      status: 413,
    });
    // Exactly 2 MB is allowed (and cleaned up, so the count below stays exact).
    const exact = new Uint8Array(2 * 1024 * 1024);
    exact.set(PNG);
    const saved = await image(exact, "image/png");
    expect(saved.sizeBytes).toBe(2 * 1024 * 1024);
    await deleteMaterial(db, saved.id, ACTOR);
    expect(await listMaterials(db, programId)).toHaveLength(0);
  });

  it("replaces an image whole: type, size and hash move with the new bytes", async () => {
    const { programId } = await scenario();
    const image = await createMaterial(
      db,
      { programId, kind: "image", title: "Banner", mimeType: "image/png", bytes: PNG },
      ACTOR,
    );
    const text = await createMaterial(db, textInput(programId), ACTOR);

    await expect(
      replaceMaterialImage(
        db,
        text.id,
        { title: "Nope", mimeType: "image/png", bytes: PNG },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: "invalid_material" });

    const replaced = await replaceMaterialImage(
      db,
      image.id,
      { title: "Banner v2", mimeType: "image/jpg", bytes: JPEG },
      ACTOR,
    );
    expect(replaced).toMatchObject({ title: "Banner v2", mimeType: "image/jpeg" });
    expect(replaced.hash).not.toBe(image.hash);
    const [file] = await db
      .select()
      .from(programMaterialFiles)
      .where(eq(programMaterialFiles.materialId, image.id));
    expect(Buffer.compare(file?.data ?? Buffer.alloc(0), Buffer.from(JPEG))).toBe(0);

    // A title-only edit keeps the image as it is.
    const retitled = await updateMaterial(
      db,
      image.id,
      { kind: "image", title: "Banner v3" },
      ACTOR,
    );
    expect(retitled.hash).toBe(replaced.hash);
    expect(retitled.title).toBe("Banner v3");
  });

  it("the 51st material is refused, also when two adds race for the last place", async () => {
    const { programId } = await scenario();
    for (let i = 0; i < 49; i++) {
      await createMaterial(db, textInput(programId, `Caption ${i}`), ACTOR);
    }
    const results = await Promise.allSettled([
      createMaterial(db, textInput(programId, "Racer A"), ACTOR),
      createMaterial(db, textInput(programId, "Racer B"), ACTOR),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.status === "rejected" ? rejected[0].reason : null).toMatchObject({
      code: "too_many_materials",
    });
    expect(await listMaterials(db, programId)).toHaveLength(50);
    await expect(
      createMaterial(db, textInput(programId, "One too many"), ACTOR),
    ).rejects.toMatchObject({
      code: "too_many_materials",
    });
  });

  it("the database refuses a material whose fields do not match its kind", async () => {
    const { programId } = await scenario();
    const bad = (values: Partial<typeof programMaterials.$inferInsert>) =>
      db.insert(programMaterials).values({
        id: `mat_bad_${++seq}`,
        programId,
        kind: "text",
        title: "Bad",
        body: "text",
        ...values,
      });
    // Text carrying a url, text with no body, a link with no url, an image with no hash.
    expect(await dbErrorCode(bad({ url: "https://saas.example.com/" }))).toBe("23514");
    expect(await dbErrorCode(bad({ body: null }))).toBe("23514");
    expect(await dbErrorCode(bad({ kind: "link", body: null }))).toBe("23514");
    expect(
      await dbErrorCode(
        bad({ kind: "image", body: null, mimeType: "image/png", sizeBytes: 12, hash: null }),
      ),
    ).toBe("23514");
    expect(await listMaterials(db, programId)).toHaveLength(0);
  });

  it("a destination move hides old link materials from partners, and marks them for the owner", async () => {
    const { programId } = await scenario();
    await createMaterial(db, textInput(programId), ACTOR);
    await createMaterial(
      db,
      { programId, kind: "link", title: "Pricing", url: "https://saas.example.com/pricing" },
      ACTOR,
    );
    expect(await listOfferedMaterials(db, programId, "https://www.saas.example.com/")).toHaveLength(
      2,
    );

    await db
      .update(programs)
      .set({ destinationUrl: "https://new.example.com/" })
      .where(eq(programs.id, programId));

    const offered = await listOfferedMaterials(db, programId, "https://new.example.com/");
    expect(offered.map((row) => row.kind)).toEqual(["text"]);
    const listed = await listMaterials(db, programId);
    expect(listed.find((row) => row.kind === "link")?.linkStale).toBe(true);
    expect(listed.find((row) => row.kind === "text")?.linkStale).toBe(false);
  });

  it("edits keep the kind, and a text without {link} can still be saved", async () => {
    const { programId } = await scenario();
    const text = await createMaterial(db, textInput(programId), ACTOR);
    await expect(
      updateMaterial(
        db,
        text.id,
        { kind: "link", title: "Caption", url: "https://saas.example.com/" },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: "invalid_material" });
    const saved = await updateMaterial(
      db,
      text.id,
      { kind: "text", title: "Plain caption", body: "No link needed, just these words." },
      ACTOR,
    );
    expect(saved).toMatchObject({
      title: "Plain caption",
      body: "No link needed, just these words.",
    });

    const link = await createMaterial(
      db,
      { programId, kind: "link", title: "Pricing", url: "https://saas.example.com/pricing" },
      ACTOR,
    );
    await expect(
      updateMaterial(
        db,
        link.id,
        { kind: "link", title: "Pricing", url: "https://evil.example/" },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: "invalid_url" });

    await deleteMaterial(db, link.id, ACTOR);
    expect((await listMaterials(db, programId)).map((row) => row.id)).toEqual([text.id]);
    await expect(deleteMaterial(db, link.id, ACTOR)).rejects.toMatchObject({ code: "not_found" });
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "material.updated"));
    expect(JSON.stringify(audits.map((row) => row.data))).not.toContain("No link needed");
  });

  it("deleting a program takes its materials and their bytes with it", async () => {
    const { programId } = await scenario();
    const image = await createMaterial(
      db,
      { programId, kind: "image", title: "Banner", mimeType: "image/png", bytes: PNG },
      ACTOR,
    );
    await db.delete(programs).where(eq(programs.id, programId));
    expect(await db.select().from(programMaterials)).toHaveLength(0);
    expect(
      await db
        .select()
        .from(programMaterialFiles)
        .where(eq(programMaterialFiles.materialId, image.id)),
    ).toHaveLength(0);
  });

  it("who may read an image: staff and earning partners of its program, nobody else", async () => {
    const { programId } = await scenario();
    const image = await createMaterial(
      db,
      { programId, kind: "image", title: "Banner", mimeType: "image/png", bytes: PNG },
      ACTOR,
    );
    const text = await createMaterial(db, textInput(programId), ACTOR);

    async function partnerUser(
      label: string,
      patch: Partial<typeof partners.$inferSelect>,
      inProgramId: string = programId,
    ) {
      const n = ++seq;
      const email = `mat-${label}${n}@example.com`;
      const userId = `usr_mat_${label}_${n}`;
      await seedUser(db, { id: userId, email, role: "partner", name: `Mat ${label}` });
      const partnerId = await createPartnerForTest(db, inProgramId, {
        name: `Mat ${label} ${n}`,
        email,
      });
      if (Object.keys(patch).length > 0) {
        await db.update(partners).set(patch).where(eq(partners.id, partnerId));
      }
      return { id: userId, role: "partner" };
    }

    const other = await scenario();
    const cases: { label: string; user: { id: string; role: string } | null; allowed: boolean }[] =
      [
        { label: "owner", user: { id: ACTOR, role: "owner" }, allowed: true },
        {
          label: "admin",
          user: {
            id: await seedUser(db, {
              id: "usr_mat_admin",
              email: "mat-admin@example.com",
              role: "admin",
            }),
            role: "admin",
          },
          allowed: true,
        },
        { label: "approved", user: await partnerUser("approved", {}), allowed: true },
        // Suspended partners still see their links and materials in the portal (their
        // existing customers keep earning), so the image route lets them too.
        {
          label: "suspended",
          user: await partnerUser("suspended", { status: "suspended" }),
          allowed: true,
        },
        {
          label: "otherprogram",
          user: await partnerUser("other", {}, other.programId),
          allowed: false,
        },
        {
          label: "pending",
          user: await partnerUser("pending", { status: "pending" }),
          allowed: false,
        },
        {
          label: "rejected",
          user: await partnerUser("rejected", { status: "rejected" }),
          allowed: false,
        },
        {
          label: "departed",
          user: await partnerUser("departed", { status: "suspended", leftAt: new Date() }),
          allowed: false,
        },
        { label: "signedout", user: null, allowed: false },
      ];

    // Null is what the route turns into its one 404 — including for a caller whose
    // If-None-Match holds this very hash: access is decided before any ETag (the
    // route check itself is covered in the browser spec).
    const outcomes: Record<string, boolean> = {};
    for (const { label, user } of cases) {
      outcomes[label] = (await findReadableImage(db, image.id, user))?.hash === image.hash;
    }
    expect(outcomes).toEqual({
      owner: true,
      admin: true,
      approved: true,
      suspended: true,
      otherprogram: false,
      pending: false,
      rejected: false,
      departed: false,
      signedout: false,
    });
    // Unknown ids and non-image materials are the same null.
    expect(await findReadableImage(db, "mat_missing", { id: ACTOR, role: "owner" })).toBeNull();
    expect(await findReadableImage(db, text.id, { id: ACTOR, role: "owner" })).toBeNull();
    expect((await loadMaterialBytes(db, image.id))?.byteLength).toBe(PNG.byteLength);
  });
});
