import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

// In hermetic mode (no TEST_DATABASE_URL) the suite starts its own throwaway Postgres;
// cap file concurrency there so dozens of workers do not clone databases (and race the
// template creation) against a just-started container at once. CI provides the database
// as a service container and keeps full parallelism.
const hermetic = !process.env.TEST_DATABASE_URL;

export default defineProject({
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    name: "app",
    ...(hermetic ? { maxWorkers: 8 } : {}),
    // Shuffled order every run: tests must be independent of declaration order.
    // A failure names its seed (Vitest prints it) so it can be reproduced.
    // Vitest also requires a unique groupOrder when projects disagree on maxWorkers.
    sequence: { shuffle: true, groupOrder: 1 },
    include: ["test/**/*.test.ts"],
    // DB-backed flows against a fresh Postgres legitimately exceed the 5s default
    // under parallel load; recorded replay sets its own longer timeouts.
    testTimeout: 30_000,
    // Provides a throwaway Postgres when TEST_DATABASE_URL is unset (see the file).
    globalSetup: ["./test/global-setup.ts"],
  },
});
