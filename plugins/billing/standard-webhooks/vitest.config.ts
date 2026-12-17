import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-standard-webhooks", include: ["test/**/*.test.ts"], isolate: false },
});
