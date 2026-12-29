import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { PRODUCT_IMAGE_CAPTION_MAX, PRODUCT_IMAGES_MAX } from "../../lib/product-page";
import { requireOwner, requireStaff } from "../auth/session.server";
import { getContext } from "../context";
import { announceInstanceChange } from "../services/change-events";
import {
  arrangeProductImages,
  listProductImages,
  removeProductImage,
} from "../services/product-images";
import { readSettings } from "../services/settings";

// The Product page of the console. Its texts are saved with updateSettingsFn, like the other settings;
// pictures are uploaded at /api/admin/product-images.

const imageId = z.string().min(1).max(64);

export const getProductPageFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const { db, env } = getContext();
  const [settings, images] = await Promise.all([
    readSettings(db),
    listProductImages(db, env.APP_URL),
  ]);
  return {
    isOwner: viewer.role === "owner",
    name: settings?.businessName ?? "",
    logoUrl: settings?.logoUrl ?? null,
    tagline: settings?.tagline ?? "",
    about: settings?.about ?? "",
    audiences: settings?.audiences ?? [],
    images,
  };
});

export const arrangeProductImagesFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      images: z
        .array(
          z.object({
            id: imageId,
            caption: z.string().trim().max(PRODUCT_IMAGE_CAPTION_MAX).nullable(),
          }),
        )
        .max(PRODUCT_IMAGES_MAX),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireOwner();
    const ctx = getContext();
    await arrangeProductImages(ctx.db, data.images, user.id);
    await announceInstanceChange(ctx.db, ctx.jobs);
  });

export const removeProductImageFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: imageId }))
  .handler(async ({ data }) => {
    const user = await requireOwner();
    const ctx = getContext();
    await removeProductImage(ctx.db, data.id, user.id);
    await announceInstanceChange(ctx.db, ctx.jobs);
  });
