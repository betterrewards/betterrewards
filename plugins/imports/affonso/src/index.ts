import type { ImportSource } from "@betterrewards/core";
import { AFFONSO_PERMISSIONS, readAffonso } from "./client";
import { toStandardRows } from "./rows";

export const affonso: ImportSource = {
  id: "affonso",
  name: "Affonso",
  apiKey: {
    url: "https://affonso.io/app/affiliate-program/connect/api",
    permissions: AFFONSO_PERMISSIONS,
  },
  read: async (access) => toStandardRows(await readAffonso(access)),
};
