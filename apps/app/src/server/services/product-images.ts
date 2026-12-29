import { createHash } from "node:crypto";
import { createId } from "@betterrewards/core";
import { asc, count, eq, sql } from "drizzle-orm";
import {
  detectRasterImageMime,
  normalizeDeclaredImageMime,
  rasterImageSize,
} from "../../lib/image-sniff";
import {
  PRODUCT_IMAGE_CAPTION_MAX,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MIN_DIMENSION,
  PRODUCT_IMAGE_PATH,
  PRODUCT_IMAGES_MAX,
  type ProductImage,
} from "../../lib/product-page";
import type { Database, Transaction } from "../db/index";
import { lockKey } from "../db/lock";
import { productImageFiles, productImages } from "../db/schema/index";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";

// The pictures on the product's public page: at most six, in the owner's order, the first being
// the cover. Anyone may read them; only the owner changes them. No list here selects the bytes.

/** Public address of a picture. The hash in it changes with the file, so it can be kept for good. */
const imageUrl = (appUrl: string, image: { id: string; hash: string }) =>
  new URL(`${PRODUCT_IMAGE_PATH}/${image.id}?v=${image.hash}`, appUrl).toString();

export async function listProductImages(db: Database, appUrl: string): Promise<ProductImage[]> {
  const rows = await db
    .select({
      id: productImages.id,
      caption: productImages.caption,
      width: productImages.width,
      height: productImages.height,
      hash: productImages.hash,
    })
    .from(productImages)
    .orderBy(asc(productImages.position), asc(productImages.createdAt), asc(productImages.id));
  return rows.map((row) => ({
    id: row.id,
    url: imageUrl(appUrl, row),
    caption: row.caption,
    width: row.width,
    height: row.height,
  }));
}

export async function countProductImages(db: Database): Promise<number> {
  const [row] = await db.select({ value: count() }).from(productImages);
  return row?.value ?? 0;
}

export async function getProductImage(db: Database, id: string) {
  const [image] = await db
    .select({ mimeType: productImages.mimeType, hash: productImages.hash })
    .from(productImages)
    .where(eq(productImages.id, id));
  return image ?? null;
}

export async function loadProductImageBytes(db: Database, id: string) {
  const [file] = await db
    .select({ data: productImageFiles.data })
    .from(productImageFiles)
    .where(eq(productImageFiles.imageId, id));
  return file?.data ?? null;
}

function cleanCaption(caption: string | null): string | null {
  const trimmed = caption?.trim().replace(/\s+/g, " ") ?? "";
  if (trimmed.length > PRODUCT_IMAGE_CAPTION_MAX) {
    throw new ServiceError(
      "invalid_caption",
      `The caption is too long (at most ${PRODUCT_IMAGE_CAPTION_MAX} characters)`,
    );
  }
  return trimmed || null;
}

function readImage(bytes: Uint8Array, declaredMime: string) {
  if (bytes.byteLength === 0) throw new ServiceError("invalid_file", "The file is empty", 400);
  if (bytes.byteLength > PRODUCT_IMAGE_MAX_BYTES) {
    throw new ServiceError("file_too_large", "The image must be 2 MB or smaller", 413);
  }
  const mimeType = detectRasterImageMime(bytes);
  const declared = normalizeDeclaredImageMime(declaredMime);
  const size = rasterImageSize(bytes);
  if (
    !mimeType ||
    !size ||
    (declared && declared !== "application/octet-stream" && declared !== mimeType)
  ) {
    throw new ServiceError(
      "unsupported_file_type",
      "Only PNG, JPEG, and WebP images are supported",
      400,
    );
  }
  if (Math.max(size.width, size.height) < PRODUCT_IMAGE_MIN_DIMENSION) {
    throw new ServiceError(
      "image_too_small",
      `The image is too small: its longer side needs at least ${PRODUCT_IMAGE_MIN_DIMENSION} pixels`,
      400,
    );
  }
  return {
    mimeType,
    ...size,
    sizeBytes: bytes.byteLength,
    hash: createHash("sha256").update(bytes).digest("hex").slice(0, 12),
    data: Buffer.from(new Uint8Array(bytes).buffer),
  };
}

/** One change of the pictures at a time, so two uploads cannot both take the last place. */
const lockImages = (tx: Transaction) =>
  tx.execute(sql`select pg_advisory_xact_lock(${lockKey("product-images")})`);

export async function addProductImage(
  db: Database,
  input: { mimeType: string; bytes: Uint8Array; actorUserId: string },
): Promise<string> {
  const { data, ...image } = readImage(input.bytes, input.mimeType);
  const id = createId("img");
  await db.transaction(async (tx) => {
    await lockImages(tx);
    const rows = await tx.select({ position: productImages.position }).from(productImages);
    if (rows.length >= PRODUCT_IMAGES_MAX) {
      throw new ServiceError(
        "too_many_images",
        `The product page shows at most ${PRODUCT_IMAGES_MAX} images: remove one first`,
      );
    }
    const position = Math.max(-1, ...rows.map((row) => row.position)) + 1;
    await tx.insert(productImages).values({ id, position, ...image });
    await tx.insert(productImageFiles).values({ imageId: id, data });
    await recordAudit(tx, {
      type: "product_image.added",
      actorUserId: input.actorUserId,
      subjectType: "product_image",
      subjectId: id,
      data: { mimeType: image.mimeType, sizeBytes: image.sizeBytes, hash: image.hash },
    });
  });
  return id;
}

/** Saves the order and the captions. A picture not named (added meanwhile) goes after the others. */
export async function arrangeProductImages(
  db: Database,
  images: { id: string; caption: string | null }[],
  actorUserId: string,
): Promise<void> {
  const cleaned = images.map(({ id, caption }) => ({ id, caption: cleanCaption(caption) }));
  await db.transaction(async (tx) => {
    await lockImages(tx);
    await tx
      .update(productImages)
      .set({ position: sql`${productImages.position} + ${cleaned.length}` });
    for (const [position, image] of cleaned.entries()) {
      await tx
        .update(productImages)
        .set({ position, caption: image.caption })
        .where(eq(productImages.id, image.id));
    }
    await recordAudit(tx, { type: "product_image.arranged", actorUserId });
  });
}

export async function removeProductImage(
  db: Database,
  id: string,
  actorUserId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(productImages)
      .where(eq(productImages.id, id))
      .returning({ id: productImages.id });
    if (removed.length === 0) throw notFound("Image");
    await recordAudit(tx, {
      type: "product_image.removed",
      actorUserId,
      subjectType: "product_image",
      subjectId: id,
    });
  });
}
