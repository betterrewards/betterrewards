import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-revenuecat", include: ["test/**/*.test.ts"], isolate: false },
});
