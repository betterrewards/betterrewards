import type { ImportSource } from "@betterrewards/core";
import { readRewardful } from "./client";
import { toStandardRows } from "./rows";

export const rewardful: ImportSource = {
  id: "rewardful",
  name: "Rewardful",
  // One secret per company, and it can do everything.
  apiKey: { url: "https://app.getrewardful.com/company/edit", permissions: [] },
  read: async (access) => toStandardRows(await readRewardful(access)),
};
