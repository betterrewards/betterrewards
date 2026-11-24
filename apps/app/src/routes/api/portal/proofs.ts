import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse, json } from "~/server/http";
import { ServiceError } from "~/server/services/errors";
import { uploadPartnerProofFile } from "~/server/services/onboarding";

// Uploads one supporting proof file (PDF / PNG / JPEG / WebP, max 2 MB) for the signed-in user.
export const Route = createFileRoute("/api/portal/proofs")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        let formData: FormData;
        try {
          formData = await request.formData();
        } catch {
          return errorResponse(400, "invalid_body", "Expected multipart form data");
        }
        const entry = formData.get("file");
        if (!(entry instanceof File)) {
          return errorResponse(400, "missing_file", "Provide a file field");
        }
        const bytes = new Uint8Array(await entry.arrayBuffer());
        try {
          const saved = await uploadPartnerProofFile(getContext().db, user.id, {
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
