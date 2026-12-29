import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse, json } from "~/server/http";
import { handleImageUpload } from "~/server/image-upload";
import { RATE_LIMITS } from "~/server/rate-limit";
import { deleteBrandLogo, uploadBrandLogo } from "~/server/services/branding";
import { announceInstanceChange } from "~/server/services/change-events";

// Uploads or removes the workspace brand logo (PNG / JPEG / WebP, max 2 MB). Owner only.
export const Route = createFileRoute("/api/admin/logo")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleImageUpload(
          request,
          { allow: "owner", limit: RATE_LIMITS.logoUpload },
          async ({ actorUserId, mimeType, bytes }) => {
            const ctx = getContext();
            const saved = await uploadBrandLogo(ctx.db, {
              appUrl: ctx.env.APP_URL,
              actorUserId,
              mimeType,
              bytes,
            });
            await announceInstanceChange(ctx.db, ctx.jobs);
            return json({ logoUrl: saved.logoUrl }, { status: 201 });
          },
        ),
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
