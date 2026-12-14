import { fileURLToPath } from "node:url";
import viteReact from "@vitejs/plugin-react";
import { defineProject } from "vitest/config";

// Component tests: React components rendered in jsdom with Testing Library, as a user meets
// them (roles and labels, real messages). No server: server functions are mocked at their
// module boundary. The browser suite (e2e/app) covers the pages end to end.
export default defineProject({
  plugins: [viteReact()],
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    name: "app-components",
    environment: "jsdom",
    include: ["test/components/**/*.test.tsx"],
    setupFiles: ["@testing-library/jest-dom/vitest", "./test/components/setup.ts"],
    sequence: { shuffle: true },
  },
});
