import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-app-store", include: ["test/**/*.test.ts"], isolate: false },
});
