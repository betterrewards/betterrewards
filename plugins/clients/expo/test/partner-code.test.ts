// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode, StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BetterRewardsProvider,
  createBetterRewardsClient,
  createMemoryStorage,
  useBetterRewards,
  usePartnerCode,
} from "../src/index";

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";

/** The app of a user on an iPhone with `copied` on its pasteboard; "alice" is a code. */
function app(options: { copied?: string; online?: boolean; copiedLink?: boolean } = {}) {
  const sent: Record<string, unknown>[] = [];
  const instance = { online: options.online ?? true };
  let copied = options.copied ?? null;
  const client = createBetterRewardsClient(
    {
      instanceUrl: "https://rewards.example.com",
      linkDomains: ["go.example.com"],
      storage: createMemoryStorage(),
      fetch: async (_input, init) => {
        if (!instance.online) throw new TypeError("Network request failed");
        const referral = {
          partner: { name: "Alice" },
          discount: { percentOff: 20, duration: "once", months: null },
          promotionCode: null,
        };
        if (init?.method !== "POST") return Response.json(referral);
        const body: Record<string, unknown> = JSON.parse(
          typeof init.body === "string" ? init.body : "{}",
        );
        sent.push(body);
        return body.code === "alice" || body.attributionId
          ? Response.json({ attributionId: CLK_1, expiresInDays: 30, referral, bound: true })
          : new Response(null, { status: 404 });
      },
    },
    {
      platform: "ios",
      getInstallReferrerAsync: async () => null,
      // Once per install, as the native module does it.
      takeCopiedLinkAsync: async () => {
        const link = copied;
        copied = null;
        return link;
      },
    },
  );
  let userId: string | null | undefined = "user-1";
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      StrictMode,
      null,
      createElement(BetterRewardsProvider, { client, userId }, children),
    );
  const view = renderHook(
    () => ({
      field: usePartnerCode({ copiedLink: options.copiedLink }),
      ready: useBetterRewards().ready,
    }),
    { wrapper },
  );
  return {
    sent,
    instance,
    client,
    field: () => view.result.current.field,
    ready: () => waitFor(() => expect(view.result.current.ready).toBe(true)),
    signIn: (next: string | null | undefined) => {
      userId = next;
      view.rerender();
    },
  };
}

afterEach(cleanup);

describe("usePartnerCode", () => {
  it("applies the typed code for the signed-in user", async () => {
    const { field, ready, sent } = app();
    await ready();
    expect(field()).toMatchObject({ code: "", partner: null, error: null, discount: null });
    act(() => field().setCode(" alice "));
    // As a button's `onPress={apply}`: the event is not the code.
    await act(() => field().apply({ nativeEvent: {} }));
    expect(sent).toEqual([{ code: "alice", platform: "ios", userId: "user-1" }]);
    expect(field()).toMatchObject({
      code: "",
      applying: false,
      partner: "Alice",
      discount: { percentOff: 20 },
    });
  });

  it("tells a wrong code from a failure, until the text changes", async () => {
    const { field, ready, instance } = app();
    await ready();
    await act(() => field().apply("nobody"));
    expect(field()).toMatchObject({ code: "nobody", error: "unknown_code", partner: null });
    act(() => field().setCode("alice"));
    expect(field().error).toBeNull();
    instance.online = false;
    await act(() => field().apply());
    expect(field()).toMatchObject({ code: "alice", error: "try_again" });
  });

  it("sends one request for two taps, and none for an empty field", async () => {
    const { field, ready, sent } = app();
    await ready();
    expect(await field().apply()).toBeNull();
    await act(async () => {
      await Promise.all([field().apply("alice"), field().apply("alice")]);
    });
    expect(sent).toHaveLength(1);
  });

  it("picks up the copied link by itself", async () => {
    const { field, sent } = app({ copied: "https://go.example.com/alice" });
    await waitFor(() => expect(field().partner).toBe("Alice"));
    expect(sent[0]).toEqual({ code: "alice", platform: "ios", userId: "user-1" });
  });

  it("puts the copied link's code into the field when it could not be applied", async () => {
    const { field, instance } = app({ copied: "https://go.example.com/alice", online: false });
    await waitFor(() => expect(field()).toMatchObject({ code: "alice", error: "try_again" }));
    instance.online = true;
    await act(() => field().apply());
    expect(field()).toMatchObject({ code: "", error: null, partner: "Alice" });
  });

  it("leaves the copied link alone when told to", async () => {
    const { ready, sent, client } = app({
      copied: "https://go.example.com/alice",
      copiedLink: false,
    });
    const pickUp = vi.spyOn(client, "applyCopiedLink");
    await ready();
    expect(pickUp).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("forgets the partner when another user signs in", async () => {
    const { field, ready, signIn } = app();
    await ready();
    await act(() => field().apply("alice"));
    act(() => signIn(undefined));
    act(() => signIn("user-2"));
    await waitFor(() => expect(field().partner).toBeNull());
  });
});
