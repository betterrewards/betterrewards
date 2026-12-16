import { describe, expect, it } from "vitest";
import { LruMap } from "~/server/lru";

describe("LruMap", () => {
  it("evicts the least recently used entry and refreshes recency on get", () => {
    const cache = new LruMap<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);

    // Updating an existing key moves it to the most recent slot.
    cache.set("a", 9);
    cache.set("d", 4);
    expect(cache.get("c")).toBeUndefined();
    expect(cache.get("a")).toBe(9);
    expect(cache.get("d")).toBe(4);
  });

  it("clears entries and rejects an invalid size", () => {
    const cache = new LruMap<string, number>(2);
    cache.set("a", 1);
    cache.clear();
    expect(cache.get("a")).toBeUndefined();
    expect(() => new LruMap(0)).toThrow(RangeError);
    expect(() => new LruMap(1.5)).toThrow(RangeError);
  });
});
