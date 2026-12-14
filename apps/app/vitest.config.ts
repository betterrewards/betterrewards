import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

export default defineProject({
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    name: "app",
    // Pure Node/DB project with no vi.mock/vi.stubGlobal: reusing the module graph across files
    // in a worker avoids re-importing drizzle/zod/stripe/better-auth 50+ times per run while
    // every DB-backed file still gets its own isolated Postgres database.
    isolate: false,
    // Shuffled order every run: tests must be independent of declaration order.
    // A failure names its seed (Vitest prints it) so it can be reproduced.
    sequence: { shuffle: true },
    include: ["test/**/*.test.ts"],
    // Provides a throwaway Postgres + pre-migrated template database (see the file).
    globalSetup: ["./test/global-setup.ts"],
  },
});
