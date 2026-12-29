import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import { json } from "~/server/http";
import { handleImageUpload } from "~/server/image-upload";
import { RATE_LIMITS } from "~/server/rate-limit";
import { announceInstanceChange } from "~/server/services/change-events";
import { addProductImage } from "~/server/services/product-images";

// Adds a picture to the product's public page (PNG / JPEG / WebP, max 2 MB). Owner only. Order,
// captions and removal are server functions (server/fns/product-page.ts).
export const Route = createFileRoute("/api/admin/product-images")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleImageUpload(
          request,
          { allow: "owner", limit: RATE_LIMITS.productImageUpload },
          async ({ actorUserId, mimeType, bytes }) => {
            const ctx = getContext();
            const id = await addProductImage(ctx.db, { mimeType, bytes, actorUserId });
            await announceInstanceChange(ctx.db, ctx.jobs);
            return json({ id }, { status: 201 });
          },
        ),
    },
  },
});
