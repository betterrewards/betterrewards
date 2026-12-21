import { createHash } from "node:crypto";
import { createId } from "@betterrewards/core";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  detectRasterImageMime,
  normalizeDeclaredImageMime,
  type RasterImageMime,
} from "../../lib/image-sniff";
import {
  isMaterialUrlOnProgramSite,
  MATERIAL_BODY_MAX,
  MATERIAL_IMAGE_MAX_BYTES,
  MATERIAL_TITLE_MAX,
  MATERIAL_URL_MAX,
  materialUrlProblem,
  MAX_MATERIALS_PER_PROGRAM,
  validateMaterialUrl,
  type MaterialKind,
} from "../../lib/materials";
import type { Database, Transaction } from "../db/index";
import { partners, programMaterialFiles, programMaterials, programs } from "../db/schema/index";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";

// Program materials: ready-to-post text, links and images for a program's partners.
// The image bytes live in their own table and no list query here selects them, so
// listing materials never hauls image bytes over the wire (the brand_logos split).

export type MaterialView = {
  id: string;
  programId: string;
  kind: MaterialKind;
  title: string;
  body: string | null;
  url: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  hash: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type MaterialListItem = MaterialView & {
  programName: string;
  /**
   * A link material whose page is no longer on the program's site (the landing page
   * moved): kept for the owner to fix or delete, but no longer offered to partners.
   */
  linkStale: boolean;
};

const materialColumns = {
  id: programMaterials.id,
  programId: programMaterials.programId,
  kind: programMaterials.kind,
  title: programMaterials.title,
  body: programMaterials.body,
  url: programMaterials.url,
  mimeType: programMaterials.mimeType,
  sizeBytes: programMaterials.sizeBytes,
  hash: programMaterials.hash,
  createdAt: programMaterials.createdAt,
  updatedAt: programMaterials.updatedAt,
} as const;

/** Every material (newest first), with its program and whether a link went stale. No bytes. */
export async function listMaterials(db: Database, programId?: string): Promise<MaterialListItem[]> {
  const rows = await db
    .select({
      ...materialColumns,
      programName: programs.name,
      destinationUrl: programs.destinationUrl,
    })
    .from(programMaterials)
    .innerJoin(programs, eq(programs.id, programMaterials.programId))
    .where(programId ? eq(programMaterials.programId, programId) : undefined)
    .orderBy(desc(programMaterials.createdAt), desc(programMaterials.id));
  return rows.map((row) => ({
    id: row.id,
    programId: row.programId,
    kind: row.kind,
    title: row.title,
    body: row.body,
    url: row.url,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    hash: row.hash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    programName: row.programName,
    linkStale:
      row.kind === "link" && row.url !== null
        ? !isMaterialUrlOnProgramSite(row.url, row.destinationUrl)
        : false,
  }));
}

/**
 * The materials a partner may see, newest first: everything except link materials
 * whose page left the program's site. No bytes.
 */
export async function listOfferedMaterials(
  db: Database,
  programId: string,
  destinationUrl: string,
): Promise<MaterialView[]> {
  const rows = await db
    .select(materialColumns)
    .from(programMaterials)
    .where(eq(programMaterials.programId, programId))
    .orderBy(desc(programMaterials.createdAt), desc(programMaterials.id));
  return rows.filter(
    (row) =>
      row.kind !== "link" ||
      (row.url !== null && isMaterialUrlOnProgramSite(row.url, destinationUrl)),
  );
}

function cleanTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) throw new ServiceError("invalid_title", "Give the material a title");
  if (trimmed.length > MATERIAL_TITLE_MAX) {
    throw new ServiceError(
      "invalid_title",
      `The title is too long (at most ${MATERIAL_TITLE_MAX} characters)`,
    );
  }
  return trimmed;
}

function cleanBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) throw new ServiceError("invalid_body", "Write the text partners will copy");
  if (trimmed.length > MATERIAL_BODY_MAX) {
    throw new ServiceError(
      "invalid_body",
      `The text is too long (at most ${MATERIAL_BODY_MAX} characters)`,
    );
  }
  return trimmed;
}

/** The saved form of a link material's URL, with a clear error for each refusal. */
function cleanUrl(url: string, destinationUrl: string): string {
  const trimmed = url.trim();
  if (!trimmed) throw new ServiceError("invalid_url", "Enter the page's address");
  if (trimmed.length > MATERIAL_URL_MAX) {
    throw new ServiceError(
      "invalid_url",
      `The address is too long (at most ${MATERIAL_URL_MAX} characters)`,
    );
  }
  const problem = materialUrlProblem(trimmed, destinationUrl);
  if (problem === "invalid") {
    throw new ServiceError(
      "invalid_url",
      "Enter a full web address, like https://example.com/page",
    );
  }
  if (problem === "credentials") {
    throw new ServiceError("invalid_url", "The address must not contain a user name or password");
  }
  if (problem === "scheme") {
    throw new ServiceError(
      "invalid_url",
      "The address must use https (http only works when the program's landing page does)",
    );
  }
  if (problem === "site") {
    throw new ServiceError(
      "invalid_url",
      "The page must be on the program's own site (the same site as its landing page, or a subdomain of it), so partners' clicks are recorded",
    );
  }
  const saved = validateMaterialUrl(trimmed, destinationUrl);
  if (!saved) throw new ServiceError("invalid_url", "Enter a full web address");
  return saved;
}

type SniffedImage = {
  mimeType: RasterImageMime;
  sizeBytes: number;
  hash: string;
  data: Buffer<ArrayBuffer>;
};

/** Validates an uploaded image the way the brand logo does: size, magic bytes, declared type. */
function sniffImage(bytes: Uint8Array, declaredMime: string): SniffedImage {
  if (bytes.byteLength === 0) {
    throw new ServiceError("invalid_file", "The file is empty", 400);
  }
  if (bytes.byteLength > MATERIAL_IMAGE_MAX_BYTES) {
    throw new ServiceError("file_too_large", "The image must be 2 MB or smaller", 413);
  }
  const detected = detectRasterImageMime(bytes);
  const declared = normalizeDeclaredImageMime(declaredMime);
  if (!detected || (declared && declared !== "application/octet-stream" && declared !== detected)) {
    throw new ServiceError(
      "unsupported_file_type",
      detected
        ? "The file's type does not match what is in it: send the image itself (PNG, JPEG or WebP)"
        : "Only PNG, JPEG, and WebP images are supported",
      400,
    );
  }
  return {
    mimeType: detected,
    sizeBytes: bytes.byteLength,
    hash: createHash("sha256").update(bytes).digest("hex"),
    // A fresh Uint8Array owns an exact-sized ArrayBuffer, which is the bytea column's type.
    data: Buffer.from(new Uint8Array(bytes).buffer),
  };
}

/**
 * Locks the program row and counts its materials, inside the caller's transaction:
 * two adds at once cannot both slip past the limit, because the second waits for the
 * lock and then sees the first one's row.
 */
async function assertUnderLimit(tx: Transaction, programId: string): Promise<string> {
  const [program] = await tx
    .select({ destinationUrl: programs.destinationUrl })
    .from(programs)
    .where(eq(programs.id, programId))
    // Holds back other adds, not the rows elsewhere that only refer to the program.
    .for("no key update");
  if (!program) throw notFound("Program");
  const count = await tx.$count(programMaterials, eq(programMaterials.programId, programId));
  if (count >= MAX_MATERIALS_PER_PROGRAM) {
    throw new ServiceError(
      "too_many_materials",
      `A program can have at most ${MAX_MATERIALS_PER_PROGRAM} materials`,
    );
  }
  return program.destinationUrl;
}

export type CreateMaterialInput =
  | { programId: string; kind: "text"; title: string; body: string }
  | { programId: string; kind: "link"; title: string; url: string }
  | {
      programId: string;
      kind: "image";
      title: string;
      mimeType: string;
      bytes: Uint8Array;
    };

export async function createMaterial(
  db: Database,
  input: CreateMaterialInput,
  actorUserId: string,
): Promise<MaterialView> {
  const title = cleanTitle(input.title);
  // Cheap checks that need no database first; the URL's site check needs the program.
  const body = input.kind === "text" ? cleanBody(input.body) : null;
  const image = input.kind === "image" ? sniffImage(input.bytes, input.mimeType) : null;
  const id = createId("mat");
  const now = new Date();
  return db.transaction(async (tx) => {
    const destinationUrl = await assertUnderLimit(tx, input.programId);
    const url = input.kind === "link" ? cleanUrl(input.url, destinationUrl) : null;
    const values = {
      id,
      programId: input.programId,
      kind: input.kind,
      title,
      body,
      url,
      mimeType: image?.mimeType ?? null,
      sizeBytes: image?.sizeBytes ?? null,
      hash: image?.hash ?? null,
      createdAt: now,
      updatedAt: now,
    };
    await tx.insert(programMaterials).values(values);
    if (image) {
      await tx.insert(programMaterialFiles).values({ materialId: id, data: image.data });
    }
    await recordAudit(tx, {
      type: "material.created",
      actorUserId,
      subjectType: "material",
      subjectId: id,
      data: { programId: input.programId, kind: input.kind },
    });
    return values;
  });
}

export type UpdateMaterialInput =
  | { kind: "text"; title: string; body: string }
  | { kind: "link"; title: string; url: string }
  | { kind: "image"; title: string };

/** Edits a material's title and its kind's own field. The kind itself cannot change. */
export async function updateMaterial(
  db: Database,
  materialId: string,
  input: UpdateMaterialInput,
  actorUserId: string,
): Promise<MaterialView> {
  const title = cleanTitle(input.title);
  const body = input.kind === "text" ? cleanBody(input.body) : undefined;
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ ...materialColumns, destinationUrl: programs.destinationUrl })
      .from(programMaterials)
      .innerJoin(programs, eq(programs.id, programMaterials.programId))
      .where(eq(programMaterials.id, materialId))
      .for("update", { of: programMaterials });
    if (!existing) throw notFound("Material");
    if (existing.kind !== input.kind) {
      throw new ServiceError("invalid_material", "A material's kind cannot be changed");
    }
    const url = input.kind === "link" ? cleanUrl(input.url, existing.destinationUrl) : undefined;
    const patch = {
      title,
      ...(body !== undefined ? { body } : {}),
      ...(url !== undefined ? { url } : {}),
      updatedAt: new Date(),
    };
    await tx.update(programMaterials).set(patch).where(eq(programMaterials.id, materialId));
    await recordAudit(tx, {
      type: "material.updated",
      actorUserId,
      subjectType: "material",
      subjectId: materialId,
      data: { programId: existing.programId, kind: existing.kind },
    });
    return {
      id: existing.id,
      programId: existing.programId,
      kind: existing.kind,
      title: patch.title,
      body: body !== undefined ? body : existing.body,
      url: url !== undefined ? url : existing.url,
      mimeType: existing.mimeType,
      sizeBytes: existing.sizeBytes,
      hash: existing.hash,
      createdAt: existing.createdAt,
      updatedAt: patch.updatedAt,
    };
  });
}

/**
 * Replaces an image material's file (and title): the sniffed type, size and hash move
 * with the new bytes, so an ETag taken from the old hash never matches again. The file
 * name the browser sent is never trusted or stored.
 */
export async function replaceMaterialImage(
  db: Database,
  materialId: string,
  input: { title: string; mimeType: string; bytes: Uint8Array },
  actorUserId: string,
): Promise<MaterialView> {
  const title = cleanTitle(input.title);
  const image = sniffImage(input.bytes, input.mimeType);
  const now = new Date();
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select(materialColumns)
      .from(programMaterials)
      .where(eq(programMaterials.id, materialId))
      .for("update");
    if (!existing) throw notFound("Material");
    if (existing.kind !== "image") {
      throw new ServiceError("invalid_material", "Only an image material can take a new image");
    }
    await tx
      .update(programMaterials)
      .set({
        title,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
        hash: image.hash,
        updatedAt: now,
      })
      .where(eq(programMaterials.id, materialId));
    await tx
      .insert(programMaterialFiles)
      .values({ materialId, data: image.data })
      .onConflictDoUpdate({ target: programMaterialFiles.materialId, set: { data: image.data } });
    await recordAudit(tx, {
      type: "material.updated",
      actorUserId,
      subjectType: "material",
      subjectId: materialId,
      data: { programId: existing.programId, kind: existing.kind },
    });
    return {
      ...existing,
      title,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      hash: image.hash,
      updatedAt: now,
    };
  });
}

/** Deletes a material (its image bytes cascade). Copies already posted elsewhere stay. */
export async function deleteMaterial(
  db: Database,
  materialId: string,
  actorUserId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ programId: programMaterials.programId, kind: programMaterials.kind })
      .from(programMaterials)
      .where(eq(programMaterials.id, materialId))
      .for("update");
    if (!existing) throw notFound("Material");
    await tx.delete(programMaterials).where(eq(programMaterials.id, materialId));
    await recordAudit(tx, {
      type: "material.deleted",
      actorUserId,
      subjectType: "material",
      subjectId: materialId,
      data: { programId: existing.programId, kind: existing.kind },
    });
  });
}

/**
 * An image material's type and hash, or null when the caller may not see it: the route answers
 * the same 404 for null as for an id that does not exist. Staff always may. A partner may while
 * they are an earning member of its program (approved, or suspended: the portal still shows
 * suspended partners their links and materials, since their customers keep earning). The bytes
 * are not touched; `loadMaterialBytes` reads them once this said yes.
 */
export async function findReadableImage(
  db: Database,
  materialId: string,
  user: { id: string; role: string } | null,
): Promise<{ mimeType: string; hash: string } | null> {
  if (!user) return null;
  const [material] = await db
    .select({
      programId: programMaterials.programId,
      kind: programMaterials.kind,
      mimeType: programMaterials.mimeType,
      hash: programMaterials.hash,
    })
    .from(programMaterials)
    .where(eq(programMaterials.id, materialId));
  if (!material || material.kind !== "image" || !material.mimeType || !material.hash) return null;
  if (user.role !== "owner" && user.role !== "admin") {
    const memberships = await db.$count(
      partners,
      and(
        eq(partners.userId, user.id),
        eq(partners.programId, material.programId),
        isNull(partners.leftAt),
        inArray(partners.status, ["approved", "suspended"]),
      ),
    );
    if (memberships === 0) return null;
  }
  return { mimeType: material.mimeType, hash: material.hash };
}

export async function loadMaterialBytes(
  db: Database,
  materialId: string,
): Promise<Buffer<ArrayBuffer> | null> {
  const [file] = await db
    .select({ data: programMaterialFiles.data })
    .from(programMaterialFiles)
    .where(eq(programMaterialFiles.materialId, materialId));
  return file?.data ?? null;
}
