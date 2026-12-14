import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-expo", include: ["test/**/*.test.ts"] },
});
