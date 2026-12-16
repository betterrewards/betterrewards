import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateDrizzleJson } from "drizzle-kit/api";
import { describe, expect, it } from "vitest";
import * as schema from "~/server/db/schema/index";

const META = fileURLToPath(new URL("../../src/server/db/migrations/meta/", import.meta.url));

/**
 * `db:generate` diffs the schema against the latest migration's snapshot. A hand-written
 * migration without its snapshot (`pnpm db:snapshot`) would make the next generated migration
 * repeat every change since the last snapshot.
 */
describe("migration snapshot", () => {
  it("the latest migration has a snapshot that matches the schema", () => {
    const journal = JSON.parse(readFileSync(`${META}_journal.json`, "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    const latest = journal.entries.at(-1);
    const file = `${META}${String(latest?.idx ?? 0).padStart(4, "0")}_snapshot.json`;
    const { id: _id, prevId: _prevId, ...stored } = JSON.parse(readFileSync(file, "utf8"));
    const { id: _currentId, prevId: _currentPrevId, ...current } = generateDrizzleJson(schema);
    expect(stored).toEqual(current);
  });
});
