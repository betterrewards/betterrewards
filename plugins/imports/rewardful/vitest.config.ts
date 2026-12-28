import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-import-rewardful", include: ["test/**/*.test.ts"], isolate: false },
});
