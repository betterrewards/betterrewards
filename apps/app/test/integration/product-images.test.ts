import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { auditEvents, productImageFiles, productImages } from "~/server/db/schema/index";
import { publicImageResponse } from "~/server/public-image";
import {
  addProductImage,
  arrangeProductImages,
  getProductImage,
  listProductImages,
  loadProductImageBytes,
  removeProductImage,
} from "~/server/services/product-images";
import { seedUser } from "../helpers/factories";
import { pngOf } from "../helpers/images";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

const APP_URL = "https://rewards.example.com";

describe("the product page's images", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let actorUserId: string;

  const upload = (bytes: Uint8Array, mimeType: string) =>
    addProductImage(db, { mimeType, bytes, actorUserId });
  const add = (seed: number, width = 1270, height = 760) =>
    upload(pngOf(width, height, seed), "image/png");
  const order = async () => (await listProductImages(db, APP_URL)).map((image) => image.id);

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });
  beforeEach(async () => {
    await resetTestDatabase(db);
    actorUserId = await seedUser(db, { id: "usr_owner", email: "owner@example.com" });
  });
  afterAll(() => drop());

  it("are listed in the order they were added, with their size and an address of their own", async () => {
    const first = await add(1);
    const second = await add(2, 1170, 2532);
    const images = await listProductImages(db, APP_URL);
    expect(images).toEqual([
      {
        id: first,
        url: expect.stringMatching(
          new RegExp(`^${APP_URL}/api/brand/images/${first}\\?v=[0-9a-f]{12}$`),
        ),
        caption: null,
        width: 1270,
        height: 760,
      },
      expect.objectContaining({ id: second, width: 1170, height: 2532 }),
    ]);
  });

  it("take the owner's order and captions, and one added meanwhile goes last", async () => {
    const a = await add(1);
    const b = await add(2);
    const c = await add(3);
    await arrangeProductImages(
      db,
      [
        { id: b, caption: "  The   map " },
        { id: a, caption: "" },
      ],
      actorUserId,
    );
    expect(await order()).toEqual([b, a, c]);
    expect((await listProductImages(db, APP_URL)).map((image) => image.caption)).toEqual([
      "The map",
      null,
      null,
    ]);
    const d = await add(4);
    expect(await order()).toEqual([b, a, c, d]);
    await expect(
      arrangeProductImages(db, [{ id: a, caption: "x".repeat(101) }], actorUserId),
    ).rejects.toThrow(/too long/);
  });

  it("are at most six, also when two arrive at once", async () => {
    for (let seed = 0; seed < 5; seed++) await add(seed);
    const results = await Promise.allSettled([add(5), add(6)]);
    expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(await order()).toHaveLength(6);
  });

  it("refuse what is not a picture, is mislabelled, or would look blurred", async () => {
    await expect(upload(new TextEncoder().encode("<svg/>".repeat(9)), "image/png")).rejects.toThrow(
      /Only PNG/,
    );
    await expect(upload(pngOf(1270, 760), "image/jpeg")).rejects.toThrow(/Only PNG/);
    await expect(add(1, 599, 400)).rejects.toThrow(/too small/);
    await expect(upload(new Uint8Array(0), "image/png")).rejects.toThrow(/empty/);
  });

  it("go with their bytes, and leave a trace in the audit log", async () => {
    const id = await add(1);
    await removeProductImage(db, id, actorUserId);
    expect(await db.$count(productImages)).toBe(0);
    expect(await db.$count(productImageFiles)).toBe(0);
    await expect(removeProductImage(db, id, actorUserId)).rejects.toThrow(/not found/i);
    const events = await db
      .select({ type: auditEvents.type })
      .from(auditEvents)
      .where(eq(auditEvents.subjectId, id));
    expect(events.map((event) => event.type).toSorted()).toEqual([
      "product_image.added",
      "product_image.removed",
    ]);
  });

  it("are served to anyone, for good under their own version", async () => {
    const id = await add(1);
    const image = await getProductImage(db, id);
    const [listed] = await listProductImages(db, APP_URL);
    if (!image || !listed) throw new Error("the image is missing");
    const load = () => loadProductImageBytes(db, id);
    const served = await publicImageResponse(new Request(listed.url), image, load);
    expect(served?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(served?.headers.get("content-type")).toBe("image/png");
    expect(served?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await served!.arrayBuffer())).toEqual(pngOf(1270, 760, 1));

    const old = await publicImageResponse(
      new Request(listed.url.replace(/v=.*/, "v=old")),
      image,
      load,
    );
    expect(old?.headers.get("cache-control")).toBe("public, max-age=300");
    const etag = served?.headers.get("etag") ?? "";
    const again = await publicImageResponse(
      new Request(listed.url, { headers: { "if-none-match": etag } }),
      image,
      load,
    );
    expect(again?.status).toBe(304);
  });
});
