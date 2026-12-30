import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importApi, importCodeCells, importTable, type ImportApiPage } from "../src/index";

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

describe("reading another platform's API", () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  /** Answers with the replies in turn; the last one repeats. */
  function api(...replies: Reply[]) {
    const fake: typeof fetch = async (input, init) => {
      calls.push({ url: input instanceof Request ? input.url : String(input), init });
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      if (!reply || reply instanceof Error) throw reply ?? new Error("No reply");
      return Response.json(reply.body ?? {}, {
        status: reply.status ?? 200,
        headers: reply.headers ?? {},
      });
    };
    return importApi(
      { apiKey: "secret", fetch: fake },
      { name: "Old Tool", url: "https://old.example.com/v1", authorization: "Bearer secret" },
    );
  }

  beforeEach(() => {
    calls.length = 0;
    // Waits pass at once, while the clock still moves by as much.
    vi.useFakeTimers().setTimerTickMode("nextTimerAsync");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks with the key and never follows it elsewhere", async () => {
    await api({ body: { ok: true } }).get("/people", { limit: "5", "expand[]": ["a", "b"] });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]?.url ?? "").searchParams.getAll("expand[]")).toEqual(["a", "b"]);
    expect(calls[0]?.init).toMatchObject({
      headers: { authorization: "Bearer secret" },
      redirect: "manual",
    });
    await expect(
      api({ status: 302, headers: { location: "https://elsewhere.example.com" } }).get("/people"),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("calls fetch without a receiver, as Cloudflare Workers require", async () => {
    const access = {
      apiKey: "secret",
      fetch: async function (this: unknown) {
        if (this !== undefined) throw new TypeError("Illegal invocation");
        return Response.json({ ok: true });
      },
    };
    const options = { name: "Old Tool", url: "https://old.example.com/v1", authorization: "" };
    await expect(importApi(access, options).get("/people")).resolves.toEqual({ ok: true });
  });

  it.each([
    ["retry-after", () => "30", 30],
    ["ratelimit-reset", () => "20", 20],
    // A time instead of a duration.
    ["ratelimit-reset", () => String(Math.floor(Date.now() / 1000) + 25), 24],
    ["retry-after", () => "86400", 60],
    ["x-other", () => "1", 15],
  ])("waits as long as %s asks (%#)", async (header, value, seconds) => {
    const started = Date.now();
    await api({ status: 429, headers: { [header]: value() } }, { body: {} }).get("/people");
    const waited = (Date.now() - started) / 1000;
    expect(waited).toBeGreaterThanOrEqual(seconds);
    expect(waited).toBeLessThan(seconds + 3);
  });

  it("tries again after an outage, and gives up when it lasts", async () => {
    await expect(
      api(new Error("reset"), { status: 502 }, { body: { ok: true } }).get("/people"),
    ).resolves.toEqual({ ok: true });
    await expect(api(new Error("reset")).get("/people")).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(api({ status: 429 }).get("/people")).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it.each([
    [{ status: 401 }, "invalid_key"],
    [{ status: 403 }, "invalid_key"],
    [{ status: 404 }, "unavailable"],
    [{ body: "text" }, "unavailable"],
  ])("says what is wrong, once and without the key: %#", async (reply, code) => {
    const error: unknown = await api(reply)
      .get("/people")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "ImportSourceError", code });
    expect(String(error)).toContain("Old Tool");
    expect(String(error)).not.toContain("secret");
    expect(calls).toHaveLength(1);
  });

  type Person = { id: string };
  const pages = (list: ImportApiPage<Person>[]) => {
    const cursors: (string | null)[] = [];
    const all = api().all<Person>("people", async (cursor) => {
      cursors.push(cursor);
      return list[cursors.length - 1] ?? { items: [], next: null };
    });
    return { all, cursors };
  };

  it("reads every page, and an item that moved between two of them once", async () => {
    const { all, cursors } = pages([
      { items: [{ id: "1" }, { id: "2" }], next: "b" },
      { items: [{ id: "2" }, { id: "3" }], next: null },
    ]);
    expect(await all).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }]);
    expect(cursors).toEqual([null, "b"]);
  });

  it("never takes a part of a list for all of it", async () => {
    const item = { id: "1" };
    const same = { items: [item], next: "a" };
    await expect(pages([same, same]).all).rejects.toMatchObject({ code: "unavailable" });
    await expect(pages([{ items: [item], next: undefined }]).all).rejects.toMatchObject({
      code: "unavailable",
    });
    const nameless = api().items<Person>([{ name: "Ada" }]);
    await expect(pages([{ items: nameless, next: null }]).all).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(() => api().items(undefined)).toThrow("Old Tool answered in a way");
  });

  it("stops at a list too long to read, at once when the platform says how long it is", async () => {
    const { all, cursors } = pages([{ items: [{ id: "1" }], next: "b", total: 30_001 }]);
    await expect(all).rejects.toMatchObject({ code: "too_large" });
    expect(cursors).toHaveLength(1);
  });
});

describe("rows of a platform", () => {
  it("keeps the cells of a row in the order of its headings, and only the values it has", () => {
    const table = importTable(
      [
        ["name", "name"],
        ["discountCodes", "discount_codes"],
      ],
      [{ name: "Ada" }, { name: "", discountCodes: "ADA10" }],
    );
    expect(table).toEqual({
      headers: ["name", "discount_codes"],
      rows: [
        { line: 1, cells: ["Ada", ""], values: { name: "Ada" } },
        { line: 2, cells: ["", "ADA10"], values: { discountCodes: "ADA10" } },
      ],
      errors: [],
    });
  });

  it("puts every owner's codes in one cell", () => {
    const cells = importCodeCells([
      ["ada", "ada"],
      ["grace", "grace"],
      ["ada", " ada-video "],
      ["ada", null],
      [null, "everyone"],
    ]);
    expect(cells.get("ada")).toBe("ada|ada-video");
    expect(cells.get("grace")).toBe("grace");
    expect(cells.has("lin")).toBe(false);
  });
});
