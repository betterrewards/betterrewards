import { describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { getJobsHealth } from "~/server/services/jobs-health";

const fakeDb = (rows: { backlogged: number; failed: number }[]) =>
  ({ execute: async () => ({ rows }) }) as unknown as Database;

describe("background job health", () => {
  it("reports backlogged and failed counts from the queue", async () => {
    await expect(getJobsHealth(fakeDb([{ backlogged: 3, failed: 1 }]))).resolves.toEqual({
      backlogged: 3,
      failed: 1,
    });
  });

  it("is healthy when nothing is stuck", async () => {
    await expect(getJobsHealth(fakeDb([{ backlogged: 0, failed: 0 }]))).resolves.toEqual({
      backlogged: 0,
      failed: 0,
    });
  });

  it("returns null when the queue schema is not there yet", async () => {
    const db = {
      execute: async () => {
        throw new Error("relation pgboss.job does not exist");
      },
    } as unknown as Database;
    await expect(getJobsHealth(db)).resolves.toBeNull();
  });
});
