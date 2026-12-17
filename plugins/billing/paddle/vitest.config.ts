import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-paddle", include: ["test/**/*.test.ts"], isolate: false },
});
