import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-waffo", include: ["test/**/*.test.ts"], isolate: false },
});
