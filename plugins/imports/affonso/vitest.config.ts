import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-import-affonso", include: ["test/**/*.test.ts"], isolate: false },
});
