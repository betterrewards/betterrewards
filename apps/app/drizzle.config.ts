import { defineConfig } from "drizzle-kit";

// `pnpm db:generate` diffs the schema against src/server/db/migrations. Hand-written SQL
// (triggers, UNLOGGED tables) lives in `--custom` migrations next to the generated ones.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema/index.ts",
  out: "./src/server/db/migrations",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://localhost/better_rewards" },
  strict: true,
});
