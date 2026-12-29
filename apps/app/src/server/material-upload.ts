import { getContext } from "./context";
import type { Database } from "./db/index";
import { json } from "./http";
import { handleImageUpload } from "./image-upload";
import { RATE_LIMITS } from "./rate-limit";

export type MaterialUpload = {
  title: string;
  mimeType: string;
  bytes: Uint8Array;
  form: FormData;
};

/** The two material upload routes (add, replace): staff only, with the material's title. */
export function handleMaterialUpload(
  request: Request,
  save: (db: Database, upload: MaterialUpload, actorUserId: string) => Promise<unknown>,
): Promise<Response> {
  return handleImageUpload(
    request,
    { allow: "staff", limit: RATE_LIMITS.materialUpload },
    async ({ actorUserId, form, mimeType, bytes }) => {
      const title = form.get("title");
      const upload = { title: typeof title === "string" ? title : "", mimeType, bytes, form };
      return json({ material: await save(getContext().db, upload, actorUserId) });
    },
  );
}
