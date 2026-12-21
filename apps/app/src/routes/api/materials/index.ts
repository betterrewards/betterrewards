import { createFileRoute } from "@tanstack/react-router";
import { handleMaterialUpload } from "~/server/material-upload";
import { createMaterial } from "~/server/services/materials";

// Adds an image material from a multipart upload (programId, title, file).
export const Route = createFileRoute("/api/materials/")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleMaterialUpload(request, (db, { form, title, mimeType, bytes }, actorUserId) => {
          const programId = form.get("programId");
          return createMaterial(
            db,
            {
              programId: typeof programId === "string" ? programId : "",
              kind: "image",
              title,
              mimeType,
              bytes,
            },
            actorUserId,
          );
        }),
    },
  },
});
