import { createClickId, parseClickId } from "@betterrewards/core";
import { appAccountTokenToClickId, clickIdToAppAccountToken } from "@betterrewards/app-store";
import { describe, expect, it } from "vitest";
import { openClickId, sealClickId } from "~/server/tracking/click-ids";

const env = { AUTH_SECRET: "a".repeat(32) };
const click = { partnerNumber: 4711, occurredAt: new Date("2026-12-24T10:20:30.456Z") };

describe("click ids", () => {
  it("say whose click it is and when it happened, to the millisecond", () => {
    expect(openClickId(env, sealClickId(env, click))).toEqual(click);
    for (const edge of [
      { partnerNumber: 1, occurredAt: new Date(0) },
      { partnerNumber: 2 ** 28 - 1, occurredAt: new Date("2109-01-01T00:00:00.000Z") },
    ]) {
      expect(openClickId(env, sealClickId(env, edge))).toEqual(edge);
    }
  });

  it("refuse a partner number that does not fit, rather than name another partner", () => {
    expect(() => sealClickId(env, { ...click, partnerNumber: 2 ** 28 })).toThrow(/too large/);
  });

  it("look like every other click id, and pass through an iOS app account token", () => {
    const id = sealClickId(env, click);
    expect(parseClickId(id)).toBe(id);
    const token = clickIdToAppAccountToken(id);
    expect(appAccountTokenToClickId(token ?? "")).toBe(id);
  });

  it("differ between clicks of one partner in the same millisecond, and share nothing visible", () => {
    const ids = Array.from({ length: 20 }, () => sealClickId(env, click));
    expect(new Set(ids).size).toBeGreaterThan(18);
    // Enciphered as one block: the same time and partner do not give the same digits anywhere.
    const starts = new Set(ids.map((id) => id.slice(0, 12)));
    expect(starts.size).toBeGreaterThan(18);
  });

  it("say nothing once changed, made up, random, or sealed with another secret", () => {
    const id = sealClickId(env, click);
    const last = id.at(-1) === "0" ? "1" : "0";
    expect(openClickId(env, `${id.slice(0, -1)}${last}`)).toBeNull();
    expect(openClickId(env, createClickId())).toBeNull();
    expect(openClickId(env, "clk_1")).toBeNull();
    expect(openClickId({ AUTH_SECRET: "b".repeat(32) }, id)).toBeNull();
  });

  it("still open while the secret is rotated", () => {
    const id = sealClickId(env, click);
    const rotated = { AUTH_SECRET: "b".repeat(32), PREVIOUS_AUTH_SECRET: env.AUTH_SECRET };
    expect(openClickId(rotated, id)).toEqual(click);
  });
});
