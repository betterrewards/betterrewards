import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { publicImageResponse } from "~/server/public-image";
import { getProductImage, loadProductImageBytes } from "~/server/services/product-images";

const notFound = () => errorResponse(404, "not_found", "Image not found");

// Publicly serves a picture of the product: on the join page and in partner directories.
export const Route = createFileRoute("/api/brand/images/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const { db } = getContext();
        const image = await getProductImage(db, params.id);
        if (!image) return notFound();
        const response = await publicImageResponse(request, image, () =>
          loadProductImageBytes(db, params.id),
        );
        return response ?? notFound();
      },
    },
  },
});
