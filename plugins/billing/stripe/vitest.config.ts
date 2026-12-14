import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-stripe", include: ["test/**/*.test.ts"], isolate: false },
});
