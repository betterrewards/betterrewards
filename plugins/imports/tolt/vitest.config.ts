import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-import-tolt", include: ["test/**/*.test.ts"], isolate: false },
});
