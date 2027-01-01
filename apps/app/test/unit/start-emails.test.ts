import type { SendMailOptions } from "nodemailer";
import { describe, expect, it } from "vitest";
import { createCloudflareMailer, createMailer, createResendMailer } from "~/server/email/mailer";
import { partnerStartEmail } from "~/server/email/templates";
import { customerEarnings, promotionPlaces, stopEmailsUrl } from "~/server/services/start-emails";

const percent = (bps: number) => ({ type: "percent" as const, bps });
const monthly = { amount: 1990, currency: "usd", monthly: true };
const yearOff = { percentOff: 20, duration: "repeating" as const, months: 12 };

describe("customerEarnings", () => {
  it("adds up a monthly customer over the commission's months, after the discount", () => {
    const terms = { rate: percent(2000), duration: { kind: "fixed_months" as const, months: 12 } };
    // 19.90 × 80% × 20% × 12
    expect(customerEarnings(terms, monthly, yearOff)).toEqual({
      amount: 3820,
      currency: "usd",
      per: "customer",
      price: 1990,
    });
    // Three months at 80%, nine at the full price.
    expect(customerEarnings(terms, monthly, { ...yearOff, months: 3 })?.amount).toBe(4537);
    expect(customerEarnings(terms, monthly, null)?.amount).toBe(4776);
  });

  it("speaks of one payment when there is no total to give", () => {
    const price = { amount: 14_280, currency: "usd", monthly: false };
    expect(
      customerEarnings({ rate: percent(2000), duration: { kind: "lifetime" } }, price, yearOff),
    ).toMatchObject({ amount: 2284, per: "payment" });
    expect(
      customerEarnings({ rate: percent(2000), duration: { kind: "first_payment" } }, price, null),
    ).toMatchObject({ amount: 2856, per: "customer" });
  });

  it("needs no price for a flat commission, and says nothing without one otherwise", () => {
    const flat = { type: "flat" as const, amount: 5000, currency: "eur" };
    expect(
      customerEarnings({ rate: flat, duration: { kind: "first_payment" } }, null, null),
    ).toEqual({ amount: 5000, currency: "eur", per: "customer", price: null });
    expect(
      customerEarnings({ rate: percent(2000), duration: { kind: "lifetime" } }, null, null),
    ).toBeNull();
  });
});

describe("promotionPlaces", () => {
  it("reads the site once, however it was entered, and knows platforms by their address", () => {
    expect(
      promotionPlaces(
        {
          websiteUrl: "https://www.best.example/",
          channels: [
            { kind: "other", url: "https://best.example/about" },
            { kind: "other", url: "https://youtube.com/@best" },
            { kind: "x", url: "https://x.com/best" },
          ],
        },
        false,
      ),
    ).toEqual([
      { kind: "page", host: "best.example", channel: "other" },
      { kind: "video", host: null, channel: "youtube" },
    ]);
  });

  it("names platforms without working links only when there is a code to give", () => {
    const profile = {
      websiteUrl: null,
      channels: [{ kind: "xiaohongshu" as const, url: "https://xiaohongshu.com/user/1" }],
    };
    expect(promotionPlaces(profile, true).map(({ kind }) => kind)).toEqual(["code"]);
    expect(promotionPlaces(profile, false)).toEqual([]);
    expect(promotionPlaces(null, true)).toEqual([]);
  });
});

describe("the start email", () => {
  const stopUrl = stopEmailsUrl("https://rewards.example.com", "s".repeat(40), "ptr_1");
  const mail = partnerStartEmail({
    to: "pat@example.com",
    name: "Pat",
    programName: "Acme Partners",
    productName: "Acme",
    url: "https://rewards.example.com/portal/links",
    shortLink: "https://go.acme.example/pat",
    earnings: null,
    terms: "20% · every payment",
    places: [],
    copy: null,
    payout: null,
    hasMaterials: false,
    stopUrl,
    locale: "en",
  });

  it("leaves out what the product or the partner never told", () => {
    expect(mail.text).toContain("Commission: 20% · every payment");
    expect(mail.text).not.toMatch(/undefined|null|Start here|as it is/);
    expect(mail.html).not.toMatch(/undefined|null/);
  });

  it("carries one-click unsubscribing through every transport", async () => {
    const expected = {
      "List-Unsubscribe": `<${stopUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };
    const seen: unknown[] = [];
    const from = "Rewards <rewards@example.com>";
    await createMailer(
      { sendMail: async (sent: SendMailOptions) => seen.push(sent.headers) },
      from,
    ).send(mail);
    await createCloudflareMailer({ send: async (sent) => seen.push(sent.headers) }, from).send(
      mail,
    );
    await createResendMailer("key", from, async (_url, init) => {
      const body = typeof init?.body === "string" ? init.body : "{}";
      seen.push((JSON.parse(body) as { headers: unknown }).headers);
      return new Response("{}");
    }).send(mail);
    expect(seen).toEqual([expected, expected, expected]);

    // Mail apps only post to https, and Cloudflare refuses the headers with anything else.
    const plain = { ...mail, unsubscribeUrl: "http://localhost:3000/emails/stop" };
    await createMailer(
      { sendMail: async (sent: SendMailOptions) => seen.push(sent.headers) },
      from,
    ).send(plain);
    expect(seen.at(-1)).toBeUndefined();
  });
});
