import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-apple-iap", include: ["test/**/*.test.ts"], isolate: false },
});
