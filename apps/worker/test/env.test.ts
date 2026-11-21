import { describe, expect, it } from "vitest";
import { parseWorkerEnv } from "../src/env";

describe("parseWorkerEnv", () => {
  it("applies defaults", () => {
    const env = parseWorkerEnv({ DATABASE_URL: "postgres://localhost/db" });
    expect(env.WORKER_CONCURRENCY).toBe(4);
  });

  it("requires DATABASE_URL", () => {
    expect(() => parseWorkerEnv({})).toThrow(/DATABASE_URL/);
  });
});
