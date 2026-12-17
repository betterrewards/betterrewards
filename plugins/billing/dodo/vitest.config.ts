import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-dodo", include: ["test/**/*.test.ts"], isolate: false },
});
