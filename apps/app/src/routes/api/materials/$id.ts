import { createFileRoute } from "@tanstack/react-router";
import { materialEtagMatches, materialFileName } from "~/lib/materials";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { handleMaterialUpload } from "~/server/material-upload";
import {
  findReadableImage,
  loadMaterialBytes,
  replaceMaterialImage,
} from "~/server/services/materials";

const notFound = () => errorResponse(404, "not_found", "Material not found");

// Serves an image material to staff or to an earning partner of its program; everyone else
// (signed out included) gets the same 404 as an id that does not exist. `private, no-cache` with
// an ETag: browsers keep the image but ask every time, so access is checked on every use, before
// the ETag is looked at. POST replaces the image (staff only).
export const Route = createFileRoute("/api/materials/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const { db } = getContext();
        const image = await findReadableImage(db, params.id, await currentUser());
        if (!image) return notFound();
        const headers = {
          etag: `"${image.hash}"`,
          "cache-control": "private, no-cache",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox",
        };
        if (materialEtagMatches(request.headers.get("if-none-match"), image.hash)) {
          return new Response(null, { status: 304, headers });
        }
        const data = await loadMaterialBytes(db, params.id);
        if (!data) return notFound();
        const download = new URL(request.url).searchParams.get("download") === "1";
        return new Response(data, {
          headers: {
            ...headers,
            "content-type": image.mimeType,
            "content-length": String(data.byteLength),
            "content-disposition": `${download ? "attachment" : "inline"}; filename="${materialFileName(params.id, image.mimeType)}"`,
          },
        });
      },
      POST: ({ params, request }) =>
        handleMaterialUpload(request, (db, { title, mimeType, bytes }, actorUserId) =>
          replaceMaterialImage(db, params.id, { title, mimeType, bytes }, actorUserId),
        ),
    },
  },
});
