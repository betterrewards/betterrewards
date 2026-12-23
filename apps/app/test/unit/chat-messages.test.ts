import { describe, expect, it } from "vitest";
import {
  chatRequestBody,
  renderChatMessage,
  type ChatKind,
  type ChatMessageInput,
} from "~/server/services/chat-messages";

const base: ChatMessageInput = {
  kind: "slack",
  eventType: "commission.created",
  data: {
    commission: { amount: 1500, currency: "eur" },
    revenue: { amount: 9900, currency: "usd" },
    first_sale: true,
  },
  partnerName: "Lin Example",
  programName: "Bounty",
  locale: "en",
  appUrl: "https://rewards.example.com/",
};

const render = (overrides: Partial<ChatMessageInput> = {}) =>
  renderChatMessage({ ...base, ...overrides });

describe("chat message rendering", () => {
  it("renders a commission with both currencies kept apart, in English and Chinese", () => {
    expect(render()).toContain("Lin Example earned €15.00 on a $99.00 sale");
    expect(render()).toContain("First sale for this customer.");
    expect(render()).toContain("https://rewards.example.com/admin/commissions");
    const zh = render({ locale: "zh" });
    expect(zh).toContain("获得 €15.00（付款 US$99.00）");
    expect(zh).toContain("这名客户的首笔付款。");
  });

  it("says when the payment was only a test", () => {
    const test = { data: { ...base.data, test: true } };
    expect(render(test)).toContain("A test payment, not a real sale.");
    expect(render({ ...test, locale: "zh" })).toContain("这是测试付款，不是真实成交。");
    expect(render()).not.toContain("test payment");
  });

  it("escapes Slack markup and mentions in names", () => {
    const text = render({ partnerName: "<@U123> & <!channel> <boddie>" });
    expect(text).toContain("&lt;@U123&gt; &amp; &lt;!channel&gt; &lt;boddie&gt;");
    expect(text).not.toContain("<@U123>");
    expect(text).not.toContain("<!channel>");
  });

  it("escapes Discord Markdown and breaks @everyone in names", () => {
    const text = render({ kind: "discord", partnerName: "@everyone *boom* `code`" });
    expect(text).not.toContain("@everyone");
    expect(text).toContain("@\u200beveryone");
    expect(text).toContain("\\*boom\\*");
    expect(text).toContain("\\`code\\`");
  });

  it("uses a safe fallback when the partner or program was deleted", () => {
    expect(render({ partnerName: null, programName: null })).toContain(
      "New commission in a program: a partner earned €15.00 on a $99.00 sale.",
    );
    expect(render({ partnerName: null, programName: null })).toContain("a program");
    expect(render({ locale: "zh", partnerName: null, programName: null })).toContain("一位推广者");
    expect(render({ locale: "zh", partnerName: null, programName: null })).toContain(
      "某个推广计划",
    );
  });

  it("truncates long names and keeps the message within each platform limit", () => {
    const longName = "x".repeat(500);
    const slack = render({ partnerName: longName });
    expect(slack.length).toBeLessThanOrEqual(4000);
    expect(slack).not.toContain(longName);
    const discord = render({ kind: "discord", partnerName: longName });
    expect(discord.length).toBeLessThanOrEqual(2000);
    expect(discord).not.toContain(longName);
  });

  it("renders reversals, applications and payouts with their admin links", () => {
    const reversed: Partial<ChatMessageInput> = {
      eventType: "commission.reversed",
      data: { commission: { amount: -1500, currency: "eur" }, reason: "dispute", full: true },
    };
    expect(render(reversed)).toContain("Commission reversed in Bounty: -€15.00 for Lin Example");
    expect(render(reversed)).toContain("(dispute, full amount)");
    expect(render({ ...reversed, locale: "zh" })).toContain("（争议，全额）");
    expect(
      render({
        eventType: "commission.reversed",
        data: { commission: { amount: -500, currency: "eur" }, reason: "refund", full: false },
      }),
    ).toContain("(refund, partial)");

    const applied: Partial<ChatMessageInput> = {
      eventType: "partner.applied",
      data: { partner_id: "ptr_123" },
    };
    expect(render(applied)).toBe(
      "New partner application in Bounty: Lin Example applied.\n" +
        "View: https://rewards.example.com/admin/partners/ptr_123",
    );

    const paid: Partial<ChatMessageInput> = {
      eventType: "payout.confirmed",
      data: { amount: 2500, currency: "eur" },
    };
    expect(render(paid)).toContain("Payout confirmed: €25.00 to Lin Example.");
    expect(render(paid)).toContain("https://rewards.example.com/admin/payouts");
  });

  it("renders risk hints as hints, not verdicts, with the risk page link", () => {
    const flagged: Partial<ChatMessageInput> = {
      eventType: "partner.flagged",
      data: { flag_id: "rsk_1", partner_id: "ptr_123", program_id: "prg_1", kind: "shared_payout" },
    };
    const text = render(flagged);
    expect(text).toContain("Risk hint in Bounty: Lin Example");
    expect(text).toContain("two accounts use the same payout details");
    expect(text).toContain("only a hint");
    expect(text).toContain("https://rewards.example.com/admin/partners/risk");
    expect(render({ ...flagged, locale: "zh" })).toContain("风险提示");
    expect(render({ ...flagged, locale: "zh" })).toContain("只是提示");
    // An unknown kind still renders a neutral line, and no payload value is echoed as evidence.
    expect(render({ eventType: "partner.flagged", data: { kind: "mystery" } })).toContain(
      "something needs a look",
    );
  });

  it("renders the many-hints summary in one message", () => {
    const summary = render({ eventType: "partner.flagged_summary", data: { count: 12 } });
    expect(summary).toContain("12 new risk hints need a look");
    expect(summary).toContain("https://rewards.example.com/admin/partners/risk");
    expect(render({ eventType: "partner.flagged_summary", data: {}, locale: "zh" })).toContain(
      "风险提示",
    );
  });

  it("omits the link when there is no app URL and never fails on odd payloads", () => {
    expect(render({ appUrl: null })).not.toContain("View:");
    expect(render({ appUrl: "not a url" })).not.toContain("View:");
    expect(render({ data: {}, partnerName: "  ", programName: "" })).toContain("earned —");
  });

  it("builds the platform request bodies", () => {
    expect(chatRequestBody("slack", "hi")).toEqual({ text: "hi" });
    expect(chatRequestBody("discord", "hi")).toEqual({
      content: "hi",
      allowed_mentions: { parse: [] },
    });
    const kinds: ChatKind[] = ["slack", "discord"];
    for (const kind of kinds) expect(render({ kind }).length).toBeGreaterThan(0);
  });
});
