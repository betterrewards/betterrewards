import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse, json } from "~/server/http";
import { deletePartnerProofFile, getPartnerProofFile } from "~/server/services/onboarding";

// Serves (to the owner/admins or the partner who uploaded it) or deletes a partner proof file.
export const Route = createFileRoute("/api/partner-proofs/$id")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        const file = await getPartnerProofFile(getContext().db, params.id);
        if (!file) return errorResponse(404, "not_found", "Proof file not found");
        if (user.role === "partner" && file.userId !== user.id) {
          return errorResponse(403, "forbidden", "Access denied");
        }
        const bytes = Buffer.from(file.dataBase64, "base64");
        const safeName = file.fileName.replace(/["\\\r\n]/g, "_");
        return new Response(bytes, {
          headers: {
            "content-type": file.mimeType,
            "content-disposition": `inline; filename="${safeName}"`,
            "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox",
            "cache-control": "private, no-store",
          },
        });
      },
      DELETE: async ({ params }) => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        const removed = await deletePartnerProofFile(getContext().db, user.id, params.id);
        if (!removed) return errorResponse(404, "not_found", "Proof file not found");
        return json({ ok: true });
      },
    },
  },
});
