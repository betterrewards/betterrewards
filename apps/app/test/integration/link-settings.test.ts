import { CLICK_ENV } from "../helpers/clicks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { programs, referralCodes, settings, users } from "~/server/db/schema/index";
import {
  legacyParamError,
  parseShortLinkTemplate,
  partnerShortLink,
  redirectRules,
  shortLinkFor,
  snippetTag,
} from "~/lib/links";
import {
  addLegacyParams,
  checkShortLink,
  getLinkSettings,
  saveOutboundDomains,
  saveShortLinkTemplate,
} from "~/server/services/link-settings";
import { updateProgram } from "~/server/services/programs";
import {
  findActiveCode,
  recordClick,
  redirectTarget,
  referralForClick,
} from "~/server/tracking/clicks";
import { eq } from "drizzle-orm";
import { detectChannelKind } from "~/lib/onboarding";
import { createTestDatabase } from "../helpers/test-db";
import { setPartnerStatus } from "~/server/services/partners";
import { createPartnerForTest, createProgramForTest, programInput } from "../helpers/factories";

const NOW = new Date("2026-06-10T08:00:00.000Z");

describe("channel detection", () => {
  it("names the platform from a channel URL, and nothing for unknown hosts", () => {
    expect(detectChannelKind("https://www.youtube.com/@ada")).toBe("youtube");
    expect(detectChannelKind("https://youtu.be/abc")).toBe("youtube");
    expect(detectChannelKind("https://x.com/ada")).toBe("x");
    expect(detectChannelKind("https://ada.substack.com/")).toBe("newsletter");
    expect(detectChannelKind("https://podcasts.apple.com/us/podcast/x/id1")).toBe("podcast");
    expect(detectChannelKind("https://notyoutube.com/")).toBeNull();
    expect(detectChannelKind("https://ada.dev/")).toBeNull();
    expect(detectChannelKind("not a url")).toBeNull();
  });
});

describe("referral link helpers", () => {
  it("accepts only a https template with a fixed path and {code} at the end", () => {
    expect(parseShortLinkTemplate("https://acme.com/r/{code}")).toEqual({
      origin: "https://acme.com",
      host: "acme.com",
      prefix: "/r/",
    });
    expect(parseShortLinkTemplate("https://acme.com/go/partners/{code}")?.prefix).toBe(
      "/go/partners/",
    );
    for (const bad of [
      "http://acme.com/r/{code}",
      "https://acme.com/{code}",
      "https://acme.com/r/{code}/x",
      "https://acme.com/r/{code}{code}",
      "https://acme.com/r/?x=1{code}",
      "https://acme.com/r/",
    ]) {
      expect({ bad, parsed: parseShortLinkTemplate(bad) }).toEqual({ bad, parsed: null });
    }
  });

  it("builds partner links: verified tracking domain first, then custom template", () => {
    expect(shortLinkFor("https://acme.com/r/{code}", "alice")).toBe("https://acme.com/r/alice");
    expect(
      partnerShortLink(
        { template: "https://acme.com/r/{code}", trackingDomain: "go.acme.com" },
        "a1",
      ),
    ).toBe("https://go.acme.com/a1");
    expect(
      partnerShortLink({ template: "https://acme.com/r/{code}", trackingDomain: null }, "a1"),
    ).toBe("https://acme.com/r/a1");
    expect(partnerShortLink({ template: null, trackingDomain: "go.acme.com" }, "a1")).toBe(
      "https://go.acme.com/a1",
    );
    expect(partnerShortLink({ template: null, trackingDomain: undefined }, "a1")).toBeNull();
  });

  it("writes redirect rules that send the path to ?via=", () => {
    const rules = redirectRules(parseShortLinkTemplate("https://acme.com/r/{code}")!);
    expect(rules.cloudflare).toMatchObject({
      requestUrl: "https://acme.com/r/*",
      targetUrl: "https://acme.com/?via=${1}",
    });
    expect(JSON.parse(rules.vercel).redirects[0]).toMatchObject({
      source: "/r/:code",
      destination: "/?via=:code",
    });
    expect(rules.netlify).toBe("/r/:code  /?via=:code  302");
    expect(rules.nginx).toContain("return 302 /?via=$1;");
  });

  it("validates legacy parameter names and lists them on the snippet", () => {
    expect(legacyParamError("ref", [])).toBeNull();
    expect(legacyParamError("Ref", [])).toBe("format");
    expect(legacyParamError("via", [])).toBe("reserved");
    expect(legacyParamError("utm_source", [])).toBe("reserved");
    expect(legacyParamError("ref", ["ref"])).toBe("duplicate");
    expect(legacyParamError("f", ["a", "b", "c", "d", "e"])).toBe("too_many");
    expect(snippetTag("https://r.acme.com", { legacyParams: [], outboundDomains: [] })).toBe(
      '<script async src="https://r.acme.com/v1/br.js"></script>',
    );
    expect(
      snippetTag("https://r.acme.com", {
        legacyParams: ["ref", "fpr"],
        outboundDomains: ["app.acme.example.com"],
      }),
    ).toBe(
      '<script async src="https://r.acme.com/v1/br.js" data-params="ref,fpr" data-outbound="app.acme.example.com"></script>',
    );
  });
});

const hrefOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

function redirectTo(location: string | null, status = 302): typeof fetch {
  return async () => new Response(null, { status, headers: location ? { location } : {} });
}

const unreachable: typeof fetch = async () => {
  throw new Error("ENOTFOUND");
};
const echo: typeof fetch = async (input) => {
  const code = hrefOf(input).split("/r/")[1];
  return new Response(null, { status: 302, headers: { location: `/?via=${code}` } });
};
const viaRef: typeof fetch = async (input) => {
  const code = hrefOf(input).split("/r/")[1];
  return new Response(null, {
    status: 301,
    headers: { location: `https://acme.example/?ref=${code}` },
  });
};

describe("referral link settings", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const now = NOW;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db
      .insert(users)
      .values({ id: "usr_o", email: "owner@acme.test", name: "Owner", role: "owner" });
  });
  afterAll(async () => {
    await drop();
  });

  it("only ever adds legacy parameters", async () => {
    expect(await addLegacyParams(db, { params: ["ref"], actorUserId: "usr_o" })).toEqual(["ref"]);
    expect(await addLegacyParams(db, { params: ["fpr", "ref"], actorUserId: "usr_o" })).toEqual([
      "ref",
      "fpr",
    ]);
    await expect(
      addLegacyParams(db, { params: ["via"], actorUserId: "usr_o" }),
    ).rejects.toMatchObject({ code: "param_reserved" });
    expect((await getLinkSettings(db)).legacyParams).toEqual(["ref", "fpr"]);
  });

  it("saves the short link format and checks the redirect on the owner's site", async () => {
    await expect(
      saveShortLinkTemplate(db, { template: "http://acme.com/r/{code}", actorUserId: "usr_o" }),
    ).rejects.toMatchObject({ code: "invalid_template" });
    expect(await checkShortLink(db, { fetch: redirectTo(null), now })).toEqual({
      ok: false,
      reason: "not_configured",
    });

    await saveShortLinkTemplate(db, {
      template: "https://acme.example/r/{code}",
      actorUserId: "usr_o",
    });
    expect(await checkShortLink(db, { fetch: redirectTo(null, 404), now })).toMatchObject({
      ok: false,
      reason: "no_redirect",
      status: 404,
    });
    expect(
      await checkShortLink(db, { fetch: redirectTo("https://acme.example/"), now }),
    ).toMatchObject({ ok: false, reason: "wrong_target" });
    expect(await checkShortLink(db, { fetch: unreachable, now })).toEqual({
      ok: false,
      reason: "unreachable",
    });

    // A correct rule: the test code comes back as ?via= (relative Location is fine).
    expect(await checkShortLink(db, { fetch: echo, now })).toMatchObject({ ok: true });
    expect((await getLinkSettings(db)).shortLinkVerifiedAt).toBeInstanceOf(Date);

    // A legacy parameter counts too; changing the format needs a new check.
    await addLegacyParams(db, { params: ["ref"], actorUserId: "usr_o" });
    expect(await checkShortLink(db, { fetch: viaRef, now })).toMatchObject({ ok: true });
    await saveShortLinkTemplate(db, {
      template: "https://acme.example/go/{code}",
      actorUserId: "usr_o",
    });
    expect((await getLinkSettings(db)).shortLinkVerifiedAt).toBeNull();

    await saveShortLinkTemplate(db, { template: null, actorUserId: "usr_o" });
    const [row] = await db.select().from(settings);
    expect(row?.shortLinkTemplate).toBeNull();
  });

  it("saves the owner's other domains for cross-domain links", async () => {
    expect(
      await saveOutboundDomains(db, {
        domains: ["https://App.Acme.example.com/", "acme.example"],
        actorUserId: "usr_o",
      }),
    ).toEqual(["app.acme.example.com", "acme.example"]);
    await expect(
      saveOutboundDomains(db, { domains: ["not a domain"], actorUserId: "usr_o" }),
    ).rejects.toMatchObject({ code: "invalid_domain" });
    expect((await getLinkSettings(db)).outboundDomains).toEqual([
      "app.acme.example.com",
      "acme.example",
    ]);
  });

  it("carries the program's window and attribution model to the browser, and public referral facts", async () => {
    const terms = programInput({
      name: "Acme",
      destinationUrl: "https://acme.example/",
      duration: { kind: "first_payment" },
      attributionWindowDays: 90,
      webProductIds: [],
    });
    const programId = await createProgramForTest(
      db,
      { ...terms, attributionModel: "first_click" },
      { actorUserId: "usr_o" },
    );
    const partnerId = await createPartnerForTest(
      db,
      programId,
      { name: "Alice Reviews", email: "alice@example.com" },
      { actorUserId: "usr_o" },
    );
    const [row] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const code = await findActiveCode(db, row?.code ?? "");
    expect(code).toMatchObject({ attributionWindowDays: 90, attributionModel: "first_click" });

    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: code!,
        source: "snippet",
        userAgent: "Mozilla/5.0",
      },
    );
    const target = new URL(redirectTarget(code!, clickId));
    expect(Object.fromEntries(target.searchParams)).toEqual({
      via: row?.code,
      betterrewards_referral: clickId,
      br_days: "90",
      br_first: "1",
    });

    expect(await referralForClick({ db, env: CLICK_ENV }, clickId)).toEqual({
      partner: { name: "Alice Reviews" },
      discount: null,
      promotionCode: null,
      mobileOffers: {
        appStoreOfferId: null,
        googlePlayOfferId: null,
        appStore: [],
        googlePlay: [],
        googlePlayProducts: [],
      },
    });
    await db
      .update(programs)
      .set({ discountBps: 2000, couponDuration: "repeating", couponDurationMonths: 3 })
      .where(eq(programs.id, programId));
    expect((await referralForClick({ db, env: CLICK_ENV }, clickId))?.discount).toEqual({
      percentOff: 20,
      duration: "repeating",
      months: 3,
    });

    await updateProgram(db, programId, { ...terms, attributionModel: "last_click" }, "usr_o");
    const lastClick = await findActiveCode(db, row?.code ?? "");
    expect(lastClick?.attributionModel).toBe("last_click");
    expect(new URL(redirectTarget(lastClick!, clickId)).searchParams.has("br_first")).toBe(false);

    await setPartnerStatus(db, null, partnerId, "suspended", "usr_o");
    expect(await referralForClick({ db, env: CLICK_ENV }, clickId)).toBeNull();
  });
});
