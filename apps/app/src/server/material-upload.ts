import { MATERIAL_IMAGE_MAX_BYTES } from "../lib/materials";
import { currentUser } from "./auth/session.server";
import { getContext } from "./context";
import type { Database } from "./db/index";
import { BodyTooLargeError, errorResponse, json, readBodyBytes, tooManyRequests } from "./http";
import { consumeRateLimit, RATE_LIMITS } from "./rate-limit";
import { ServiceError } from "./services/errors";

// Allow multipart framing overhead on top of the 2 MB file limit.
const MAX_MULTIPART_BYTES = MATERIAL_IMAGE_MAX_BYTES + 256 * 1024;

export type MaterialUpload = {
  title: string;
  mimeType: string;
  bytes: Uint8Array;
  form: FormData;
};

/**
 * What the two image upload routes (add, replace) share: staff only, the rate limit, the size
 * capped before the body is held, and the form read. The cross-site check is the app's CSRF
 * middleware (start.ts). The service judges the image itself.
 */
export async function handleMaterialUpload(
  request: Request,
  save: (db: Database, upload: MaterialUpload, actorUserId: string) => Promise<unknown>,
): Promise<Response> {
  const user = await currentUser();
  if (!user) return errorResponse(401, "unauthorized", "Sign in first");
  if (user.role !== "owner" && user.role !== "admin") {
    return errorResponse(403, "forbidden", "Admins only");
  }
  const { db } = getContext();
  const limit = await consumeRateLimit(db, RATE_LIMITS.materialUpload, user.id);
  if (!limit.allowed) return tooManyRequests(limit);

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return errorResponse(400, "invalid_body", "Expected multipart form data");
  }
  let form: FormData;
  try {
    const body = await readBodyBytes(request, MAX_MULTIPART_BYTES);
    form = await new Response(body, { headers: { "content-type": contentType } }).formData();
  } catch (error) {
    return error instanceof BodyTooLargeError
      ? errorResponse(413, "payload_too_large", "The image must be 2 MB or smaller")
      : errorResponse(400, "invalid_body", "Could not read the upload");
  }
  const file = form.get("file");
  if (!(file instanceof File)) return errorResponse(400, "missing_file", "Provide a file field");
  const title = form.get("title");
  const upload = {
    title: typeof title === "string" ? title : "",
    mimeType: file.type,
    bytes: new Uint8Array(await file.arrayBuffer()),
    form,
  };
  try {
    return json({ material: await save(db, upload, user.id) });
  } catch (error) {
    if (error instanceof ServiceError) {
      return errorResponse(error.status, error.code, error.message);
    }
    throw error;
  }
}
