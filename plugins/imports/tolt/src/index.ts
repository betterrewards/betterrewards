import type { ImportSource } from "@betterrewards/core";
import { readTolt } from "./client";
import { toStandardRows } from "./rows";

export const tolt: ImportSource = {
  id: "tolt",
  name: "Tolt",
  // A key reads and writes everything in the account.
  apiKey: { url: "https://app.tolt.com/settings?tab=integrations", permissions: [] },
  read: async (access) => toStandardRows(await readTolt(access)),
};
