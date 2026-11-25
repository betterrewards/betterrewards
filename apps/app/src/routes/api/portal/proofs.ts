import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import {
  BodyTooLargeError,
  errorResponse,
  json,
  readBodyBytes,
  tooManyRequests,
} from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { PROOF_MAX_BYTES } from "~/lib/onboarding";
import { ServiceError } from "~/server/services/errors";
import { uploadPartnerProofFile } from "~/server/services/onboarding";

// Allow multipart framing overhead on top of the 2 MB file limit.
const MAX_PROOF_MULTIPART_BYTES = PROOF_MAX_BYTES + 256 * 1024;

// Uploads one supporting proof file (PDF / PNG / JPEG / WebP, max 2 MB) for the signed-in user.
export const Route = createFileRoute("/api/portal/proofs")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        const ctx = getContext();
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.proofUpload, user.id);
        if (!limit.allowed) return tooManyRequests(limit);

        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().includes("multipart/form-data")) {
          return errorResponse(400, "invalid_body", "Expected multipart form data");
        }
        let rawBody: Uint8Array<ArrayBuffer>;
        try {
          rawBody = await readBodyBytes(request, MAX_PROOF_MULTIPART_BYTES);
        } catch (error) {
          if (error instanceof BodyTooLargeError) {
            return errorResponse(413, "payload_too_large", "File is larger than 2 MB");
          }
          return errorResponse(400, "invalid_body", "Could not read upload");
        }
        let formData: FormData;
        try {
          formData = await new Response(rawBody, {
            headers: { "content-type": contentType },
          }).formData();
        } catch {
          return errorResponse(400, "invalid_body", "Expected multipart form data");
        }
        const entry = formData.get("file");
        if (!(entry instanceof File)) {
          return errorResponse(400, "missing_file", "Provide a file field");
        }
        if (entry.size > PROOF_MAX_BYTES) {
          return errorResponse(413, "payload_too_large", "File is larger than 2 MB");
        }
        const bytes = new Uint8Array(await entry.arrayBuffer());
        try {
          const saved = await uploadPartnerProofFile(ctx.db, user.id, {
            fileName: entry.name || "proof",
            mimeType: entry.type,
            bytes,
          });
          return json({ file: saved }, { status: 201 });
        } catch (error) {
          if (error instanceof ServiceError) {
            return errorResponse(error.status, error.code, error.message);
          }
          throw error;
        }
      },
    },
  },
});
