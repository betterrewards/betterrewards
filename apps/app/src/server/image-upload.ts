import { currentUser } from "./auth/session.server";
import { getContext } from "./context";
import { BodyTooLargeError, errorResponse, readBodyBytes, tooManyRequests } from "./http";
import { consumeRateLimit, type RateLimitRule } from "./rate-limit";
import { ServiceError } from "./services/errors";

/** Every image upload takes at most this much; the browser makes larger pictures smaller first. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
// Allow multipart framing overhead on top of the file limit.
const MAX_MULTIPART_BYTES = MAX_FILE_BYTES + 256 * 1024;

export type ImageUpload = {
  mimeType: string;
  bytes: Uint8Array;
  form: FormData;
  actorUserId: string;
};

/**
 * What the image upload routes share: who may, the rate limit, the size capped before the body is
 * held, and the form read. The cross-site check is the app's CSRF middleware (start.ts). The
 * service judges the image itself; its refusals become the response.
 */
export async function handleImageUpload(
  request: Request,
  options: { allow: "owner" | "staff"; limit: RateLimitRule },
  save: (upload: ImageUpload) => Promise<Response>,
): Promise<Response> {
  const user = await currentUser();
  if (!user) return errorResponse(401, "unauthorized", "Sign in first");
  if (user.role !== "owner" && (options.allow === "owner" || user.role !== "admin")) {
    return errorResponse(
      403,
      "forbidden",
      options.allow === "owner" ? "Only the workspace owner can change this" : "Admins only",
    );
  }
  const limit = await consumeRateLimit(getContext().db, options.limit, user.id);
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
  try {
    return await save({
      mimeType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
      form,
      actorUserId: user.id,
    });
  } catch (error) {
    if (error instanceof ServiceError) {
      return errorResponse(error.status, error.code, error.message);
    }
    throw error;
  }
}
