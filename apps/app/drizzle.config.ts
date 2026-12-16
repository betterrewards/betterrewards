import { defineConfig } from "drizzle-kit";

// `pnpm db:generate` diffs the schema against the latest snapshot in src/server/db/migrations.
// Hand-written SQL (triggers, UNLOGGED tables, data) lives in `--custom` migrations next to the
// generated ones; `pnpm db:snapshot` then records the schema they lead to.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema/index.ts",
  out: "./src/server/db/migrations",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://localhost/betterrewards" },
  strict: true,
});
