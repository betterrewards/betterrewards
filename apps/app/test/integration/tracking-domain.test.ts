import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "~/server/context";
import type { Database } from "~/server/db/index";
import { auditEvents, programs, referralCodes, settings, users } from "~/server/db/schema/index";
import type { DomainsBinding } from "~/server/runtime";
import { partnerAccountSummary } from "~/server/services/instance-info";
import { sendNotification } from "~/server/services/notifications";
import { readSettings } from "~/server/services/settings";
import {
  readLiveTrackingDomain,
  saveTrackingDomain,
  trackingDomainData,
  verifyTrackingDomain,
} from "~/server/services/tracking-domain";
import { handleTrackingHost } from "~/server/tracking/redirect";
import { createPartnerForTest, createProgramForTest, programInput } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

const AUTH_SECRET = "s".repeat(32);
const env = { APP_URL: "https://rewards.example.com", AUTH_SECRET };
const DOMAIN = "go.acme.example.com";

describe("the short-link domain saved in the console", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let partnerId: string;
  let code: string;

  const save = (domain: string | null, domains: DomainsBinding | null = null) =>
    saveTrackingDomain({ db, env, domains }, { domain, actorUserId: "usr_o" });
  const open = (host: string, path: string) =>
    handleTrackingHost(
      new Request(`https://${host}${path}`, { headers: { host } }),
      { db, env: { ...env, TRUST_PROXY: false, TRUST_PROXY_HOPS: 1 } } as unknown as AppContext,
      "203.0.113.9",
    );
  const token = async () => (await open(DOMAIN, "/_br/check"))?.text() ?? "";
  const verify = (given: string, domain = DOMAIN) =>
    verifyTrackingDomain(
      { db, authSecret: AUTH_SECRET, now: new Date() },
      { domain, token: given, actorUserId: "usr_o" },
    );

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db
      .insert(users)
      .values({ id: "usr_o", email: "owner@acme.test", name: "Owner", role: "owner" });
    const programId = await createProgramForTest(
      db,
      programInput({ destinationUrl: "https://acme.example.com/pricing", webProductIds: [] }),
      { actorUserId: "usr_o" },
    );
    partnerId = await createPartnerForTest(
      db,
      programId,
      { name: "Ada", email: "ada@example.com" },
      { actorUserId: "usr_o" },
    );
    const [row] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    code = row!.code;
  });
  afterAll(() => drop());
  beforeEach(async () => {
    await db.update(settings).set({
      trackingDomain: null,
      trackingDomainVerifiedAt: null,
      websiteUrl: "https://www.acme.example.com",
      contactEmail: null,
    });
  });

  it("gives partners links on it only once the check passed", async () => {
    await save(`https://${DOMAIN.toUpperCase()}/`);
    const shortUrl = async () =>
      (await partnerAccountSummary(db, {}, partnerId))?.memberships[0]?.shortUrl;
    expect(await readLiveTrackingDomain(db, {})).toBeNull();
    expect(await shortUrl()).toBeNull();

    expect(await verify("wrong")).toBe(false);
    expect(await verify(await token(), "other.example.com")).toBe(false);
    expect(await readLiveTrackingDomain(db, {})).toBeNull();

    expect(await verify(await token())).toBe(true);
    expect(await shortUrl()).toBe(`https://${DOMAIN}/${code}`);
    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "links.tracking_domain_verified"));
    expect(audit?.data).toEqual({ domain: DOMAIN });

    // Another domain starts over.
    await save("links.acme.example.com");
    expect(await shortUrl()).toBeNull();
  });

  it("says which phones the short links take to the app", async () => {
    const phones = async () =>
      (await partnerAccountSummary(db, {}, partnerId))?.memberships[0]?.shortLinkApps;
    await save(DOMAIN);
    await db.update(settings).set({ appStoreId: "1234567890" });
    await db.update(programs).set({ appLinks: true });
    // Not checked yet: partners have no such link.
    expect(await phones()).toEqual([]);
    await verify(await token());
    expect(await phones()).toEqual(["ios"]);
    await db.update(settings).set({ androidPackageName: "com.acme.app" });
    expect(await phones()).toEqual(["ios", "android"]);
    // The program keeps phones on the website.
    await db.update(programs).set({ appLinks: false });
    expect(await phones()).toEqual([]);
    await db.update(settings).set({ appStoreId: null, androidPackageName: null });
  });

  it("serves short links on it, and nothing on other hosts", async () => {
    await save(DOMAIN);
    const link = await open(DOMAIN, `/${code}`);
    expect(link?.status).toBe(302);
    expect(link?.headers.get("location")).toContain(`via=${code}`);
    expect((await open(DOMAIN, "/"))?.headers.get("location")).toBe("https://rewards.example.com/");
    // The app itself: its own address, and any other one the server is reached at.
    expect(await open("rewards.example.com", `/${code}`)).toBeNull();
    expect(await open("other.example.com", `/${code}`)).toBeNull();
    await save(null);
    expect(await open(DOMAIN, `/${code}`)).toBeNull();
  });

  it("refuses what cannot be a short-link domain", async () => {
    await expect(save("not a domain")).rejects.toMatchObject({ code: "invalid_domain" });
    await expect(save("go.example.com:8080")).rejects.toMatchObject({ code: "invalid_domain" });
    await expect(save("203.0.113.9")).rejects.toMatchObject({ code: "invalid_domain" });
    await expect(save("rewards.example.com")).rejects.toMatchObject({ code: "domain_is_app" });
    await expect(save("acme.example.com")).rejects.toMatchObject({ code: "domain_is_website" });
    await expect(
      saveTrackingDomain(
        { db, env: { ...env, TRACKING_DOMAIN: "go.example.com" }, domains: null },
        { domain: DOMAIN, actorUserId: "usr_o" },
      ),
    ).rejects.toMatchObject({ code: "managed_by_env" });
  });

  it("has the host connect it, and let go of the one before", async () => {
    const setup = { target: "links.host.example", ready: false, problem: null };
    const domains = {
      connect: vi.fn<DomainsBinding["connect"]>(async () => ({ ok: true, setup })),
      status: vi.fn<DomainsBinding["status"]>(async () => setup),
      disconnect: vi.fn<DomainsBinding["disconnect"]>(async () => {}),
    };
    await save(DOMAIN, domains);
    expect(domains.connect).toHaveBeenCalledWith(DOMAIN);
    expect((await trackingDomainData({}, await readSettings(db), domains)).setup).toEqual(setup);

    domains.connect.mockResolvedValueOnce({ ok: false, reason: "taken" });
    await expect(save("taken.example.com", domains)).rejects.toMatchObject({
      code: "domain_taken",
    });
    expect((await readSettings(db))?.trackingDomain).toBe(DOMAIN);

    domains.status.mockRejectedValueOnce(new Error("down"));
    expect((await trackingDomainData({}, await readSettings(db), domains)).setup).toBeNull();

    await save(null, domains);
    expect(domains.disconnect).toHaveBeenCalledWith(DOMAIN);
  });

  it("puts the short link and the reply address into partners' emails", async () => {
    await save(DOMAIN);
    await verify(await token());
    await db.update(settings).set({ contactEmail: "partners@acme.test" });
    const sent: { to: string; text: string; html: string; replyTo?: string }[] = [];
    const deps = {
      db,
      appUrl: env.APP_URL,
      mailer: { send: async (mail: (typeof sent)[number]) => void sent.push(mail) },
    };
    await sendNotification(deps, { type: "partner_approved", partnerId });
    expect(sent[0]?.text).toContain(`https://${DOMAIN}/${code}`);
    expect(sent[0]?.replyTo).toBe("partners@acme.test");
    expect(sent[0]?.html).toContain("Just reply to this email");
    expect(sent[0]?.text).toContain("Just reply to this email");

    // Without an address there is no one to answer to, and the email does not say so.
    await db.update(settings).set({ contactEmail: null });
    await sendNotification(deps, { type: "partner_approved", partnerId });
    expect(sent[1]).not.toHaveProperty("replyTo");
    expect(sent[1]?.html).not.toContain("reply to this email");
  });
});
