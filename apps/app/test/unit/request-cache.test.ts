import { describe, expect, it } from "vitest";
import {
  forgetRequestLoad,
  keyedRequestSlot,
  oncePerRequest,
  oncePerRequestFor,
  outsideRequestCache,
  requestSlot,
  withRequestCache,
} from "~/server/request-cache";

describe("oncePerRequest", () => {
  it("loads once within a request, again in the next one", async () => {
    const slot = requestSlot<number>();
    let loads = 0;
    const read = () => oncePerRequest(slot, async () => (loads += 1));
    const first = await withRequestCache(() => Promise.all([read(), read(), read()]));
    const second = await withRequestCache(() => read());
    expect(first).toEqual([1, 1, 1]);
    expect(second).toBe(2);
  });

  it("keeps each slot's result apart", async () => {
    const a = requestSlot<string>();
    const b = requestSlot<string>();
    const results = await withRequestCache(() =>
      Promise.all([oncePerRequest(a, async () => "a"), oncePerRequest(b, async () => "b")]),
    );
    expect(results).toEqual(["a", "b"]);
  });

  it("runs a query that runs again on every await only once", async () => {
    const slot = requestSlot<number>();
    let runs = 0;
    // Like a Drizzle query builder: each `then` runs the query.
    const query = {
      // oxlint-disable-next-line unicorn/no-thenable
      then: (resolve: (value: number) => void) => resolve((runs += 1)),
    };
    const results = await withRequestCache(() =>
      Promise.all([
        oncePerRequest(slot, () => query as unknown as Promise<number>),
        oncePerRequest(slot, () => query as unknown as Promise<number>),
      ]),
    );
    expect(results).toEqual([1, 1]);
    expect(runs).toBe(1);
  });

  it("loads every time outside a request", async () => {
    const slot = requestSlot<number>();
    let loads = 0;
    await oncePerRequest(slot, async () => (loads += 1));
    await oncePerRequest(slot, async () => (loads += 1));
    expect(loads).toBe(2);
  });

  it("forgets a failed load, so the next read tries again", async () => {
    const slot = requestSlot<string>();
    const result = await withRequestCache(async () => {
      await expect(
        oncePerRequest(slot, () => Promise.reject(new Error("database away"))),
      ).rejects.toThrow("database away");
      return oncePerRequest(slot, async () => "back");
    });
    expect(result).toBe("back");
  });

  it("reads again after a write forgets what it changed", async () => {
    const slot = requestSlot<number>();
    let stored = 1;
    const read = () => oncePerRequest(slot, async () => stored);
    const results = await withRequestCache(async () => {
      const before = await read();
      stored = 2;
      const stale = await read();
      forgetRequestLoad(slot);
      return [before, stale, await read()];
    });
    expect(results).toEqual([1, 1, 2]);
  });

  it("leaves work a request starts, and its timers, out of the request's cache", async () => {
    const slot = requestSlot<number>();
    let loads = 0;
    const read = () => oncePerRequest(slot, async () => (loads += 1));
    const later = await withRequestCache(async () => {
      await read();
      // Like the inline job scheduler: a timer the first request happens to start.
      const timer = outsideRequestCache(
        () =>
          new Promise<number[]>((resolve) =>
            setTimeout(() => void Promise.all([read(), read()]).then(resolve), 1),
          ),
      );
      const job = await outsideRequestCache(() => Promise.all([read(), read()]));
      return [job, await timer];
    });
    expect(later).toEqual([
      [2, 3],
      [4, 5],
    ]);
  });

  it("loads once per key within a request, and forgets a failed load", async () => {
    const slot = keyedRequestSlot<string>();
    const loads: string[] = [];
    const read = (key: string) =>
      oncePerRequestFor(slot, key, async () => {
        loads.push(key);
        if (key === "away") throw new Error("database away");
        return `rows of ${key}`;
      });
    const results = await withRequestCache(async () => {
      const first = await Promise.all([read("a"), read("b"), read("a")]);
      await expect(read("away")).rejects.toThrow("database away");
      await expect(read("away")).rejects.toThrow("database away");
      return first;
    });
    expect(results).toEqual(["rows of a", "rows of b", "rows of a"]);
    expect(loads).toEqual(["a", "b", "away", "away"]);
    await read("a");
    expect(loads).toHaveLength(5);
  });
});
