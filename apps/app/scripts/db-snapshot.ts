// Writes the Drizzle snapshot of the latest migration from the schema, after a hand-written
// migration (`pnpm db:snapshot`). `db:generate` diffs the schema against the latest snapshot, so
// a migration without one makes the next generated migration redo everything since.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateDrizzleJson } from "drizzle-kit/api";
import { z } from "zod";
import * as schema from "../src/server/db/schema/index";

const META = fileURLToPath(new URL("../src/server/db/migrations/meta/", import.meta.url));

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number(), tag: z.string() })),
});
const snapshotSchema = z.object({ id: z.string() });
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

const snapshotFile = (idx: number) => `${String(idx).padStart(4, "0")}_snapshot.json`;

const journal = journalSchema.parse(readJson(`${META}_journal.json`));
const latest = journal.entries.at(-1);
if (!latest) throw new Error("The migration journal is empty");
const target = snapshotFile(latest.idx);
const previous = readdirSync(META)
  .filter((name) => /^\d{4}_snapshot\.json$/.test(name) && name < target)
  .toSorted()
  .at(-1);
const prevId = previous
  ? snapshotSchema.parse(readJson(`${META}${previous}`)).id
  : "00000000-0000-0000-0000-000000000000";
const snapshot = generateDrizzleJson(schema, prevId);
writeFileSync(`${META}${target}`, `${JSON.stringify(snapshot, null, 2)}\n`);
console.info(`Wrote ${target} for ${latest.tag}`);
