import { createServerFn } from "@tanstack/react-start";
import { requireConfirmedOwner } from "../../../auth/session.server";
import { getContext } from "../../../context";
import { saveConfigAction } from "../../../provider-actions";
import { generateAndSaveWiseScaKey } from "./config";
import { wiseProvider } from "./provider";
import { wiseConfigInput } from "./schema";

// The Wise channel card's server functions: the shared save action over this module (see
// `provider-actions.ts`), then what only Wise has. Testing and disconnecting are shared by id
// (`fns/providers.ts`).

export const saveWiseConfigFn = createServerFn({ method: "POST" })
  .validator(wiseConfigInput)
  .handler(({ data }) => saveConfigAction(wiseProvider.admin.save, data));

/** Makes the key pair Wise asks for to approve transfers (Strong Customer Authentication). */
export const generateWiseScaKeyFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireConfirmedOwner();
  const ctx = getContext();
  return generateAndSaveWiseScaKey(ctx.db, ctx.env, owner.id);
});
