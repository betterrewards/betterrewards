import { createFileRoute } from "@tanstack/react-router";
import { LOGO_MAX_BYTES } from "~/lib/logo";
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
import { deleteBrandLogo, uploadBrandLogo } from "~/server/services/branding";
import { ServiceError } from "~/server/services/errors";
import { announceInstanceChange } from "~/server/services/change-events";

// Allow multipart framing overhead on top of the 2 MB file limit.
const MAX_LOGO_MULTIPART_BYTES = LOGO_MAX_BYTES + 256 * 1024;

// Uploads or removes the workspace brand logo (PNG / JPEG / WebP, max 2 MB). Owner only.
export const Route = createFileRoute("/api/admin/logo")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        if (user.role !== "owner") {
          return errorResponse(403, "forbidden", "Only the workspace owner can update the logo");
        }
        const ctx = getContext();
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.logoUpload, user.id);
        if (!limit.allowed) return tooManyRequests(limit);

        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().includes("multipart/form-data")) {
          return errorResponse(400, "invalid_body", "Expected multipart form data");
        }
        let rawBody: Uint8Array<ArrayBuffer>;
        try {
          rawBody = await readBodyBytes(request, MAX_LOGO_MULTIPART_BYTES);
        } catch (error) {
          if (error instanceof BodyTooLargeError) {
            return errorResponse(413, "payload_too_large", "Logo must be 2 MB or smaller");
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
        if (entry.size > LOGO_MAX_BYTES) {
          return errorResponse(413, "payload_too_large", "Logo must be 2 MB or smaller");
        }
        const bytes = new Uint8Array(await entry.arrayBuffer());
        try {
          const saved = await uploadBrandLogo(ctx.db, {
            appUrl: ctx.env.APP_URL,
            actorUserId: user.id,
            mimeType: entry.type,
            bytes,
          });
          await announceInstanceChange(ctx.db, ctx.jobs);
          return json({ logoUrl: saved.logoUrl }, { status: 201 });
        } catch (error) {
          if (error instanceof ServiceError) {
            return errorResponse(error.status, error.code, error.message);
          }
          throw error;
        }
      },
      DELETE: async () => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        if (user.role !== "owner") {
          return errorResponse(403, "forbidden", "Only the workspace owner can remove the logo");
        }
        const ctx = getContext();
        await deleteBrandLogo(ctx.db, user.id);
        await announceInstanceChange(ctx.db, ctx.jobs);
        return json({ ok: true });
      },
    },
  },
});
