import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "plugin-google-play", include: ["test/**/*.test.ts"], isolate: false },
});
