import {
  type AggregateReport,
  type Application,
  generateKeyPairStrings,
  hashEmailForMatch,
  HEADERS,
  importPrivateKey,
  importPublicKey,
  type InstanceCapabilities,
  instanceCapabilitiesSchema,
  type Key,
  oauthExchangeSchema,
  partnerLinkTicketSchema,
  PATHS,
  pkceChallenge,
  registerInstanceSchema,
  signRequest,
  signToken,
  upsertListingsSchema,
  upsertProductSchema,
  upsertPartnersIndexSchema,
  verifyRequest,
  verifyToken,
} from "@betterrewards/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readBillingPlatforms, saveBillingPlatforms } from "~/server/billing/platforms";
import type { Database } from "~/server/db/index";
import {
  billingProviderConfigs,
  networkApplications,
  networkConnection,
  partners,
  payoutProviderConfigs,
  programs,
  settings,
  users,
} from "~/server/db/schema/index";
import {
  completeConsent,
  completeOAuthConnect,
  completePartnerSso,
  connectNetwork,
  createPartnerLinkRedirect,
  decideNetworkApplication,
  DEFAULT_NETWORK_URL,
  disconnectNetwork,
  partnerNetworkLinkAvailable,
  getPartnerSummaryForNetwork,
  instanceCapabilitiesSnapshot,
  type NetworkConfig,
  networkConfig,
  registerFromEnv,
  networkStatus,
  reportToNetwork,
  resolveNetworkConfig,
  rotateNetworkKey,
  startOAuthConnect,
  syncNetwork,
  verifyNetworkQueryRequest,
} from "~/server/services/network";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const NETWORK = "http://127.0.0.1:3101";
const APP_URL = "https://rewards.saas.example.com";

/** A minimal network: verifies every signed request like the real one and records traffic. */
function fakeNetwork(signingKey: Key, publicKeyString: string) {
  const state = {
    instanceKey: null as Key | null,
    instanceId: "ins_fake",
    product: null as unknown,
    productUploads: 0,
    capabilities: null as InstanceCapabilities | null,
    capabilityUploads: 0,
    listings: [] as unknown[],
    uploads: 0,
    queue: [] as Application[],
    decisions: [] as { id: string; decision: string }[],
    reports: [] as { body: AggregateReport; key: string }[],
    disconnected: false,
    rotations: 0,
    bodies: [] as string[],
  };
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    state.bodies.push(body);
    const path = `${url.pathname}${url.search}`;
    if (path === PATHS.wellKnown) {
      return Response.json({ publicKey: publicKeyString, protocol: "v1" });
    }
    const key =
      path === PATHS.register
        ? await importPublicKey(registerInstanceSchema.parse(JSON.parse(body)).publicKey)
        : state.instanceKey;
    const signed = {
      method,
      path,
      timestamp: Number(headers.get(HEADERS.timestamp)),
      idempotencyKey: headers.get(HEADERS.idempotencyKey) ?? "",
      body,
    };
    if (
      !key ||
      !(await verifyRequest({
        publicKey: key,
        request: signed,
        signature: headers.get(HEADERS.signature) ?? "",
        now: new Date(signed.timestamp * 1000),
      }))
    ) {
      return Response.json({ error: { code: "bad_signature", message: "bad" } }, { status: 401 });
    }
    if (path === PATHS.register) {
      state.instanceKey = key;
      return Response.json({
        instanceId: state.instanceId,
        companyId: "cmp_fake",
        productId: "prd_fake",
        productSlug: "example-saas",
        companyName: "Example Company",
      });
    }
    if (headers.get(HEADERS.instanceId) !== state.instanceId) {
      return Response.json({ error: { code: "unknown_instance", message: "?" } }, { status: 401 });
    }
    if (method === "PUT" && path === PATHS.product) {
      state.product = upsertProductSchema.parse(JSON.parse(body));
      state.productUploads++;
      return Response.json({ ok: true });
    }
    if (method === "PUT" && path === PATHS.self) {
      state.capabilities = instanceCapabilitiesSchema.parse(JSON.parse(body));
      state.capabilityUploads++;
      return Response.json({ ok: true });
    }
    if (method === "PUT" && path === PATHS.listings) {
      state.listings = upsertListingsSchema.parse(JSON.parse(body)).listings;
      state.uploads++;
      return Response.json({ listed: state.listings.length });
    }
    if (method === "GET" && url.pathname === PATHS.applications) {
      const after = Number(url.searchParams.get("cursor") ?? "0");
      const page = state.queue.slice(after);
      return Response.json({ applications: page, cursor: String(after + page.length) });
    }
    const decision = /^\/v1\/applications\/([^/]+)\/decision$/.exec(url.pathname);
    if (method === "POST" && decision?.[1]) {
      state.decisions.push({ id: decision[1], decision: JSON.parse(body).decision });
      return Response.json({ ok: true });
    }
    if (method === "POST" && path === PATHS.reports) {
      state.reports.push({ body: JSON.parse(body), key: signed.idempotencyKey });
      return Response.json({ ok: true });
    }
    if (method === "POST" && path === PATHS.rotateKey) {
      state.instanceKey = await importPublicKey(JSON.parse(body).publicKey);
      state.rotations++;
      return Response.json({ ok: true });
    }
    if (method === "DELETE" && path === PATHS.self) {
      state.disconnected = true;
      return Response.json({ ok: true });
    }
    return Response.json({ error: { code: "not_found", message: path } }, { status: 404 });
  }) as typeof globalThis.fetch;
  return { state, fetch, signingKey };
}

describe("network config", () => {
  it("is off unless NETWORK_PRIVATE_KEY is set and defaults to betterrewards.network", () => {
    expect(networkConfig({ APP_URL })).toBeNull();
    expect(networkConfig({ APP_URL, NETWORK_URL: NETWORK })).toBeNull();
    expect(networkConfig({ APP_URL, NETWORK_PRIVATE_KEY: "k".repeat(48) })).toMatchObject({
      networkUrl: DEFAULT_NETWORK_URL,
    });
    expect(
      networkConfig({
        APP_URL,
        NETWORK_URL: `${NETWORK}/path`,
        NETWORK_PRIVATE_KEY: "k".repeat(48),
      }),
    ).toMatchObject({ networkUrl: NETWORK });
  });
});

describe("network connection (instance side)", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let config: NetworkConfig;
  let baseConfig: NetworkConfig;
  let network: ReturnType<typeof fakeNetwork>;
  let networkKeys: { publicKey: string; privateKey: string };
  let listedProgram = "";
  let secondProgram = "";
  let instanceKeys: { publicKey: string; privateKey: string };
  let now = new Date("2026-06-10T08:00:00.000Z");
  const deps = () => ({ fetch: network.fetch, now: () => now });

  const application = (id: string, profileId: string, programId = listedProgram): Application => ({
    applicationId: id,
    programId,
    profileId,
    displayName: `Partner ${profileId}`,
    verified: true,
    channels: [{ url: "https://www.youtube.com/@example", type: "YouTube" }],
    note: "Reviews dev tools",
    createdAt: now.toISOString(),
  });

  async function assertion(overrides: Record<string, unknown> = {}, key?: Key) {
    return signToken(key ?? (await importPrivateKey(networkKeys.privateKey)), {
      v: 1,
      instanceId: "ins_fake",
      profileId: "pro_1",
      consentId: "cns_1",
      email: "Pat@Example.com",
      displayName: "Pat Example",
      state: "state-value-0123456789",
      exp: Math.floor(now.getTime() / 1000) + 600,
      ...overrides,
    });
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    instanceKeys = await generateKeyPairStrings();
    networkKeys = await generateKeyPairStrings();
    network = fakeNetwork(await importPrivateKey(networkKeys.privateKey), networkKeys.publicKey);
    const resolved = networkConfig({
      APP_URL,
      NETWORK_URL: NETWORK,
      NETWORK_PRIVATE_KEY: instanceKeys.privateKey,
    });
    if (!resolved) throw new Error("config");
    config = resolved;
    baseConfig = resolved;
    const program = (name: string) =>
      createProgramForTest(db, {
        name,
        destinationUrl: "https://www.saas.example.com/",
        duration: { kind: "fixed_months", months: 12 },
        attributionWindowDays: 60,
        webProductIds: [],
      });
    listedProgram = await program("Listed");
    await program("Private");
    secondProgram = await program("Second");
    await db.update(programs).set({ networkListed: true }).where(eq(programs.id, listedProgram));
    await db.update(settings).set({
      businessName: "Example SaaS",
      websiteUrl: "https://www.saas.example.com",
      logoUrl: "https://www.saas.example.com/logo.png",
      about: "Tools for independent businesses.",
    });
  });

  afterAll(async () => {
    await drop?.();
  });

  const connect = () =>
    connectNetwork(db, config, { code: "brn-aaaa-bbbb-cccc", actorUserId: "usr_owner" }, deps());

  async function seedApplications() {
    await connect();
    network.state.queue.push(
      {
        ...application("apl_1", "pro_1"),
        reputation: {
          level: "rising",
          companies: 1,
          referrals: 3,
          activeCustomers: 2,
          voidRate: 0,
        },
      },
      application("apl_2", "pro_2"),
    );
    await syncNetwork(db, config, deps());
  }

  async function decideApplications() {
    await decideNetworkApplication(
      db,
      { id: "apl_1", decision: "approved", actorUserId: "usr_owner" },
      now,
    );
    await decideNetworkApplication(
      db,
      { id: "apl_2", decision: "rejected", actorUserId: "usr_owner" },
      now,
    );
  }

  const runConsent = async (token: string, cookie: string | undefined = "state-value-0123456789") =>
    completeConsent(db, null, config, { assertion: token, state: cookie }, deps());

  /** The full chain earlier tests used to leave behind: application -> decisions -> partner. */
  async function seedLinkedPartner() {
    await seedApplications();
    await decideApplications();
    return runConsent(await assertion());
  }

  // Connection, application and partner state are per-test: reset them so order
  // does not matter (the OAuth describe below does the same for its own state).
  beforeEach(async () => {
    config = baseConfig;
    now = new Date("2026-06-10T08:00:00.000Z");
    await db.delete(networkConnection);
    await db.delete(networkApplications);
    await db.delete(partners);
    await db.update(settings).set({
      businessName: "Example SaaS",
      websiteUrl: "https://www.saas.example.com",
      logoUrl: "https://www.saas.example.com/logo.png",
      about: "Tools for independent businesses.",
    });
    await db.update(programs).set({ networkListed: false });
    await db.update(programs).set({ networkListed: true }).where(eq(programs.id, listedProgram));
    Object.assign(network.state, {
      instanceKey: null,
      product: null,
      productUploads: 0,
      capabilities: null,
      capabilityUploads: 0,
      listings: [],
      uploads: 0,
      queue: [],
      decisions: [],
      reports: [],
      disconnected: false,
      rotations: 0,
      bodies: [],
    });
  });

  it("does nothing before connecting or with the integration off", async () => {
    expect(await syncNetwork(db, null, deps())).toEqual({ skipped: true });
    expect(await syncNetwork(db, config, deps())).toEqual({ skipped: true });
    expect(await reportToNetwork(db, config, deps())).toEqual({ sent: 0 });
    expect(network.state.bodies).toHaveLength(0);
  });

  it("connects with a registration code and refuses a second connection", async () => {
    const connected = await connect();
    expect(connected).toEqual({
      instanceId: "ins_fake",
      companyId: "cmp_fake",
      productId: "prd_fake",
      productSlug: "example-saas",
      companyName: "Example Company",
    });
    expect(JSON.parse(network.state.bodies[0] ?? "{}")).toMatchObject({
      code: "BRN-AAAA-BBBB-CCCC",
      appUrl: APP_URL,
      name: "Example SaaS",
    });
    const [connection] = await db.select().from(networkConnection);
    expect(connection).toMatchObject({
      instanceId: "ins_fake",
      companyId: "cmp_fake",
      productId: "prd_fake",
      productSlug: "example-saas",
      companyName: "Example Company",
      productHash: null,
    });
    await expect(
      connectNetwork(db, config, { code: "BRN-AAAA-BBBB-CCCC", actorUserId: "usr_owner" }, deps()),
    ).rejects.toMatchObject({ code: "already_connected" });
  });

  // Counts registrations, and can refuse the code as the network does once it is used.
  function registering(refuse = false) {
    const calls = { register: 0 };
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === PATHS.register) {
        calls.register += 1;
        if (refuse) {
          return Response.json(
            {
              error: { code: "invalid_code", message: "Registration code is invalid or expired" },
            },
            { status: 400 },
          );
        }
      }
      return network.fetch(input, init);
    }) as typeof globalThis.fetch;
    return { calls, deps: { fetch, now: () => now } };
  }

  describe("NETWORK_REGISTRATION_CODE", () => {
    it("registers an instance that was never connected, then syncs as usual", async () => {
      config = { ...baseConfig, registrationCode: "BRN-AAAA-BBBB-CCCC" };
      const { calls, deps: registeringDeps } = registering();
      const uploads = network.state.productUploads;
      const result = await syncNetwork(db, config, registeringDeps);
      expect(result).toMatchObject({ skipped: false });
      expect(calls.register).toBe(1);
      expect(network.state.productUploads).toBe(uploads + 1);
      const [connection] = await db.select().from(networkConnection);
      expect(connection).toMatchObject({ instanceId: "ins_fake", status: "connected" });

      await syncNetwork(db, config, registeringDeps);
      expect(calls.register).toBe(1);
    });

    it("leaves an owner who disconnected disconnected", async () => {
      await connect();
      await disconnectNetwork(db, config, "usr_owner", deps());
      config = { ...baseConfig, registrationCode: "BRN-AAAA-BBBB-CCCC" };
      const { calls, deps: registeringDeps } = registering();
      expect(await syncNetwork(db, config, registeringDeps)).toEqual({ skipped: true });
      expect(calls.register).toBe(0);
    });

    it("logs a refused code and stays unconnected", async () => {
      config = { ...baseConfig, registrationCode: "BRN-USED-USED-USED" };
      const { calls, deps: registeringDeps } = registering(true);
      expect(await registerFromEnv(db, config, registeringDeps)).toBe(false);
      expect(await syncNetwork(db, config, registeringDeps)).toEqual({ skipped: true });
      expect(calls.register).toBe(2);
      expect(await db.select().from(networkConnection)).toEqual([]);
    });

    it("comes from the environment", () => {
      expect(
        networkConfig({
          APP_URL,
          NETWORK_PRIVATE_KEY: "k".repeat(48),
          NETWORK_REGISTRATION_CODE: "BRN-AAAA-BBBB-CCCC",
        }),
      ).toMatchObject({ registrationCode: "BRN-AAAA-BBBB-CCCC" });
    });
  });

  it("publishes only listed programs, and only when they change", async () => {
    await connect();
    network.state.queue.push(
      {
        ...application("apl_1", "pro_1"),
        reputation: {
          level: "rising",
          companies: 1,
          referrals: 3,
          activeCustomers: 2,
          voidRate: 0,
        },
      },
      application("apl_2", "pro_2"),
    );
    const first = await syncNetwork(db, config, deps());
    expect(first).toMatchObject({ published: true, received: 2 });
    expect(network.state.product).toEqual({
      name: "Example SaaS",
      websiteUrl: "https://www.saas.example.com",
      logoUrl: "https://www.saas.example.com/logo.png",
      about: "Tools for independent businesses.",
    });
    expect(network.state.productUploads).toBe(1);
    expect(network.state.listings).toEqual([
      expect.objectContaining({
        programId: listedProgram,
        rate: { type: "percent", bps: 2000 },
        attributionWindowDays: 60,
        appStoreOffer: false,
        googlePlayOffer: false,
      }),
    ]);
    expect(network.state.capabilities).toMatchObject({
      billing: [],
      tracking: { webSnippetVerified: false, webAttributionVerified: false },
      autoApprovePartners: false,
    });
    expect(network.state.capabilityUploads).toBe(1);
    const second = await syncNetwork(db, config, deps());
    expect(second).toMatchObject({ published: false, received: 0 });
    expect(network.state.uploads).toBe(1);
    expect(network.state.capabilityUploads).toBe(1);
    expect(network.state.productUploads).toBe(1);

    await db
      .update(settings)
      .set({ businessName: "Example SaaS Updated", about: "Updated product description." });
    await syncNetwork(db, config, deps());
    expect(network.state.productUploads).toBe(2);
    expect(network.state.product).toMatchObject({
      name: "Example SaaS Updated",
      about: "Updated product description.",
    });

    // Enabling billing & payout providers updates the capabilities hash and syncs immediately.
    await db.insert(billingProviderConfigs).values([
      {
        provider: "app_store",
        enabled: true,
        mode: "live",
        config: { bundleId: "com.acme.ios" },
      },
      {
        provider: "google_play",
        enabled: true,
        mode: "sandbox",
        config: { packageName: "com.acme.android" },
      },
      {
        provider: "revenuecat",
        enabled: true,
        mode: "sandbox",
        config: { webhookSecret: "rc_test_secret" },
      },
    ]);
    await db.insert(payoutProviderConfigs).values({
      provider: "wise",
      enabled: true,
      mode: "live",
      config: { profileId: "12345" },
    });
    await db
      .update(settings)
      .set({ autoApprovePartners: true, payoutDay: 5, installVerifiedAt: now });
    await syncNetwork(db, config, deps());
    expect(network.state.capabilityUploads).toBe(2);
    expect(network.state.capabilities).toEqual({
      billing: [
        {
          provider: "app_store",
          mode: "live",
          verified: true,
          platforms: ["ios"],
        },
        {
          provider: "google_play",
          mode: "sandbox",
          verified: true,
          platforms: ["android"],
        },
        {
          provider: "revenuecat",
          mode: "sandbox",
          verified: true,
          platforms: ["ios", "android"],
        },
      ],
      tracking: { webSnippetVerified: true, webAttributionVerified: false },
      payouts: {
        methods: ["bank_transfer", "wise", "alipay"],
        automatedProviders: ["wise"],
        payoutDay: 5,
      },
      autoApprovePartners: true,
    });
    await db.delete(billingProviderConfigs);
    await db.delete(payoutProviderConfigs);
    await db
      .update(settings)
      .set({ autoApprovePartners: false, payoutDay: 1, installVerifiedAt: null });
  });

  it("refuses to sync product settings that violate network limits", async () => {
    await connect();
    const requests = network.state.bodies.length;
    await db.update(settings).set({ websiteUrl: "http://www.saas.example.com" });
    try {
      await expect(syncNetwork(db, config, deps())).rejects.toThrow(
        "Fix Website in Settings before connecting to the network.",
      );
      expect(network.state.bodies).toHaveLength(requests);
    } finally {
      await db.update(settings).set({ websiteUrl: "https://www.saas.example.com" });
    }
  });

  it("reports RevenueCat from environment configuration as a billing capability", async () => {
    const capabilities = await instanceCapabilitiesSnapshot(db, {
      authSecret: "test-auth-secret",
      env: { REVENUECAT_WEBHOOK_SECRET: "rc_env_secret", REVENUECAT_MODE: "live" },
    });
    expect(capabilities.billing).toContainEqual({
      provider: "revenuecat",
      mode: "live",
      verified: true,
      platforms: ["ios", "android"],
    });
  });

  it("reports the platforms chosen for each provider", async () => {
    await saveBillingPlatforms(db, {
      provider: "revenuecat",
      platforms: ["ios", "android"],
      actorUserId: "usr_owner",
    });
    await saveBillingPlatforms(db, {
      provider: "stripe",
      platforms: ["web"],
      actorUserId: "usr_owner",
    });
    const capabilities = await instanceCapabilitiesSnapshot(db, {
      authSecret: "test-auth-secret",
      env: { REVENUECAT_WEBHOOK_SECRET: "rc_env_secret", REVENUECAT_MODE: "live" },
    });
    expect(capabilities.billing).toContainEqual({
      provider: "revenuecat",
      mode: "live",
      verified: true,
      platforms: ["ios", "android"],
    });
    expect(await readBillingPlatforms(db, "stripe")).toEqual(["web"]);
  });

  it("stores applications without email or partner rows, then sends decisions once", async () => {
    await seedApplications();
    const rows = await db.select().from(networkApplications).orderBy(networkApplications.id);
    expect(rows.map((row) => row.status)).toEqual(["pending", "pending"]);
    expect(rows[0]?.reputation).toMatchObject({ level: "rising", referrals: 3 });
    expect(rows[1]?.reputation).toBeNull();
    expect(await db.select().from(partners)).toHaveLength(0);

    await decideNetworkApplication(db, {
      id: "apl_1",
      decision: "approved",
      actorUserId: "usr_owner",
    });
    await decideNetworkApplication(db, {
      id: "apl_2",
      decision: "rejected",
      actorUserId: "usr_owner",
    });
    await expect(
      decideNetworkApplication(db, { id: "apl_2", decision: "approved", actorUserId: "usr_owner" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await syncNetwork(db, config, deps());
    await syncNetwork(db, config, deps());
    expect(network.state.decisions).toEqual([
      { id: "apl_1", decision: "approved" },
      { id: "apl_2", decision: "rejected" },
    ]);
  });

  it("creates the partner only from a valid consent assertion", async () => {
    await seedApplications();
    await decideApplications();
    const state = "state-value-0123456789";
    const run = async (token: string, cookie: string | undefined = state) =>
      completeConsent(db, null, config, { assertion: token, state: cookie }, deps());

    await expect(run(await assertion(), "other-state-0000000000")).rejects.toMatchObject({
      code: "bad_state",
    });
    await expect(
      run(await assertion({ exp: Math.floor(now.getTime() / 1000) - 1 })),
    ).rejects.toMatchObject({ code: "expired" });
    await expect(run(await assertion({ instanceId: "ins_other" }))).rejects.toMatchObject({
      code: "bad_assertion",
    });
    const forger = await generateKeyPairStrings();
    await expect(
      run(await assertion({}, await importPrivateKey(forger.privateKey))),
    ).rejects.toMatchObject({ code: "bad_assertion" });
    await expect(run(await assertion({ profileId: "pro_2" }))).rejects.toMatchObject({
      code: "not_approved",
    });

    const { created, email, programId } = await run(await assertion());
    expect(email).toBe("pat@example.com");
    expect(programId).toBe(listedProgram);
    expect(created).toHaveLength(1);
    const partnerId = created[0] ?? "";
    const [partner] = await db.select().from(partners).where(eq(partners.id, partnerId));
    expect(partner).toMatchObject({
      status: "approved",
      email: "pat@example.com",
      name: "Pat Example",
      networkProfileId: "pro_1",
      programId: listedProgram,
    });
    // Repeating the flow creates nothing new.
    expect((await run(await assertion())).created).toEqual([]);
  });

  it("adds a membership per program once the partner's details are known", async () => {
    await seedLinkedPartner();
    network.state.queue.push(application("apl_3", "pro_1", secondProgram));
    await syncNetwork(db, config, deps());
    const { created } = await decideNetworkApplication(
      db,
      { id: "apl_3", decision: "approved", actorUserId: "usr_owner" },
      now,
    );
    expect(created).toHaveLength(1);
    const memberships = await db
      .select()
      .from(partners)
      .where(eq(partners.networkProfileId, "pro_1"))
      .orderBy(partners.createdAt);
    expect(memberships.map((row) => [row.programId, row.email, row.status])).toEqual([
      [listedProgram, "pat@example.com", "approved"],
      [secondProgram, "pat@example.com", "approved"],
    ]);
  });

  it("reports daily counts with only linked partners and no personal data", async () => {
    await seedLinkedPartner();
    network.state.queue.push(application("apl_3", "pro_1", secondProgram));
    await syncNetwork(db, config, deps());
    await decideNetworkApplication(
      db,
      { id: "apl_3", decision: "approved", actorUserId: "usr_owner" },
      now,
    );
    now = new Date("2026-06-12T01:00:00.000Z");
    const result = await reportToNetwork(db, config, deps());
    expect(result).toEqual({ sent: 1 });
    const [report] = network.state.reports;
    expect(report?.key).toBe("report-ins_fake-2026-06-11");
    expect(report?.body).toMatchObject({
      instanceId: "ins_fake",
      periodStart: "2026-06-11T00:00:00.000Z",
      periodEnd: "2026-06-12T00:00:00.000Z",
      // Two memberships, one partner entry.
      partners: [{ profileId: "pro_1", referrals: 0, activeCustomers: 0 }],
    });
    expect(JSON.stringify(network.state.reports)).not.toMatch(/@|cus_|acct_/);
    expect(await reportToNetwork(db, config, deps())).toEqual({ sent: 0 });
  });

  it("rotates the key: syncing continues with the previous key until the rotation", async () => {
    await connect();
    const next = await generateKeyPairStrings();
    const rotating = networkConfig({
      APP_URL,
      NETWORK_URL: NETWORK,
      NETWORK_PRIVATE_KEY: next.privateKey,
      NETWORK_PREVIOUS_PRIVATE_KEY: instanceKeys.privateKey,
    });
    const newOnly = networkConfig({
      APP_URL,
      NETWORK_URL: NETWORK,
      NETWORK_PRIVATE_KEY: next.privateKey,
    });
    if (!rotating || !newOnly) throw new Error("config");
    await expect(syncNetwork(db, newOnly, deps())).rejects.toMatchObject({ code: "key_mismatch" });
    await syncNetwork(db, rotating, deps());
    await rotateNetworkKey(db, rotating, "usr_owner", deps());
    expect(network.state.rotations).toBe(1);
    await syncNetwork(db, newOnly, deps());
    config = newOnly;
  });

  it("disconnects and stops syncing", async () => {
    await connect();
    await disconnectNetwork(db, config, "usr_owner", deps());
    expect(network.state.disconnected).toBe(true);
    expect(await syncNetwork(db, config, deps())).toEqual({ skipped: true });
    // Env settings alone must not offer partners a link that can only fail.
    expect(await partnerNetworkLinkAvailable(db, { ...config, matchKey: "match-key" })).toBe(false);
  });
});

describe("OAuth2 connect, emailHash claim, REST summary and partner SSO", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId = "";
  let directPartnerId = "";
  let networkSigningKey: Key;
  let networkPublicKeyStr = "";
  let registeredInstancePubKey: Key | null = null;
  const matchKey = "m".repeat(48);
  const authSecret = "s".repeat(32);
  const now = new Date("2026-07-01T10:00:00.000Z");

  const state = {
    product: null as unknown,
    listings: [] as unknown[],
    partnerIndex: [] as unknown[],
    claims: [] as { claimId: string; profileId: string; emailHash: string; createdAt: string }[],
    expectedChallenge: "",
  };

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    const path = `${url.pathname}${url.search}`;
    if (path === PATHS.wellKnown) {
      return Response.json({ publicKey: networkPublicKeyStr, protocol: "v1" });
    }
    if (method === "POST" && path === PATHS.oauthExchange) {
      const parsed = oauthExchangeSchema.parse(JSON.parse(body));
      if ((await pkceChallenge(parsed.codeVerifier)) !== state.expectedChallenge) {
        return Response.json(
          { error: { code: "bad_pkce", message: "PKCE mismatch" } },
          { status: 400 },
        );
      }
      registeredInstancePubKey = await importPublicKey(parsed.publicKey);
      return Response.json({
        instanceId: "ins_oauth",
        companyId: "cmp_oauth",
        productId: "prd_oauth",
        productSlug: "acme",
        companyName: "Acme Company",
        matchKey,
      });
    }
    if (method === "PUT" && path === PATHS.product) {
      state.product = upsertProductSchema.parse(JSON.parse(body));
      return Response.json({ ok: true });
    }
    if (method === "PUT" && path === PATHS.self) {
      instanceCapabilitiesSchema.parse(JSON.parse(body));
      return Response.json({ ok: true });
    }
    if (method === "PUT" && path === PATHS.listings) {
      state.listings = upsertListingsSchema.parse(JSON.parse(body)).listings;
      return Response.json({ listed: state.listings.length });
    }
    if (method === "PUT" && path === PATHS.partnersIndex) {
      state.partnerIndex = upsertPartnersIndexSchema.parse(JSON.parse(body)).partners;
      return Response.json({ indexed: state.partnerIndex.length });
    }
    if (method === "GET" && url.pathname === PATHS.applications) {
      return Response.json({ applications: [], cursor: "0" });
    }
    if (method === "GET" && url.pathname === PATHS.claims) {
      const after = Number(url.searchParams.get("cursor") ?? "0");
      const page = state.claims.slice(after);
      return Response.json({ claims: page, cursor: String(after + page.length) });
    }
    return Response.json({ error: { code: "not_found", message: path } }, { status: 404 });
  }) as typeof globalThis.fetch;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values({
      id: "usr_owner",
      email: "owner@acme.example.com",
      name: "Owner",
      emailVerified: true,
      role: "owner",
    });
    await db.insert(users).values({
      id: "usr_alice",
      email: "alice@creator.example.com",
      name: "Alice",
      emailVerified: true,
      role: "partner",
    });
    await db.update(settings).set({
      businessName: "Acme SaaS",
      websiteUrl: "https://acme.example.com",
      logoUrl: "https://acme.example.com/logo.png",
      about: "Developer tools for modern teams.",
    });
    programId = await createProgramForTest(db, {
      name: "Acme Pro",
      destinationUrl: "https://acme.example.com",
      rate: { type: "percent", bps: 3000 },
      webProductIds: [],
    });
    directPartnerId = await createPartnerForTest(db, programId, {
      name: "Alice",
      email: "alice@creator.example.com",
    });
    await db.update(partners).set({ userId: "usr_alice" }).where(eq(partners.id, directPartnerId));
    const keys = await generateKeyPairStrings();
    networkSigningKey = await importPrivateKey(keys.privateKey);
    networkPublicKeyStr = keys.publicKey;
  });

  afterAll(async () => {
    await drop();
  });

  async function connectViaOAuth() {
    const env = { APP_URL, NETWORK_URL: NETWORK, AUTH_SECRET: authSecret };
    const started = await startOAuthConnect(db, env);
    const authUrl = new URL(started.url);
    state.expectedChallenge = authUrl.searchParams.get("code_challenge") ?? "";
    const connected = await completeOAuthConnect(
      db,
      env,
      {
        code: "oauth_code_1234567890",
        state: authUrl.searchParams.get("state") ?? "",
        cookie: started.cookieValue,
        actorUserId: "usr_owner",
      },
      { fetch: mockFetch, now: () => now },
    );
    return { started, authUrl, connected };
  }

  async function linkAliceViaClaim() {
    const env = { APP_URL, NETWORK_URL: NETWORK, AUTH_SECRET: authSecret };
    const resolved = await resolveNetworkConfig(db, env);
    const emailHash = await hashEmailForMatch(matchKey, "alice@creator.example.com");
    state.claims.push({
      claimId: "clm_1",
      profileId: "pro_alice",
      emailHash,
      createdAt: now.toISOString(),
    });
    return syncNetwork(db, resolved, { fetch: mockFetch, now: () => now });
  }

  // Connection/claim state is per-test: reset it so order does not matter.
  beforeEach(async () => {
    await db.delete(networkConnection);
    await db
      .update(partners)
      .set({ networkProfileId: null })
      .where(eq(partners.id, directPartnerId));
    state.product = null;
    state.listings = [];
    state.partnerIndex = [];
    state.claims = [];
    state.expectedChallenge = "";
    registeredInstancePubKey = null;
  });

  it("connects via OAuth2 + PKCE without env key, lists active programs and syncs emailHash index", async () => {
    const env = { APP_URL, NETWORK_URL: NETWORK, AUTH_SECRET: authSecret };
    const startedPromise = startOAuthConnect(db, env);
    const started = await startedPromise;
    const authUrl = new URL(started.url);
    expect(authUrl.searchParams.get("name")).toBe("Acme SaaS");
    expect(authUrl.searchParams.get("website_url")).toBe("https://acme.example.com");
    expect(authUrl.searchParams.get("logo_url")).toBe("https://acme.example.com/logo.png");
    // About is synced right after connecting, so it is not carried in the URL.
    expect(authUrl.searchParams.get("about")).toBeNull();
    state.expectedChallenge = authUrl.searchParams.get("code_challenge") ?? "";
    const stateParam = authUrl.searchParams.get("state") ?? "";

    const connected = await completeOAuthConnect(
      db,
      env,
      {
        code: "oauth_code_1234567890",
        state: stateParam,
        cookie: started.cookieValue,
        actorUserId: "usr_owner",
      },
      { fetch: mockFetch, now: () => now },
    );
    expect(connected).toEqual({
      instanceId: "ins_oauth",
      companyId: "cmp_oauth",
      productId: "prd_oauth",
      productSlug: "acme",
      companyName: "Acme Company",
    });
    expect(state.product).toEqual({
      name: "Acme SaaS",
      websiteUrl: "https://acme.example.com",
      logoUrl: "https://acme.example.com/logo.png",
      about: "Developer tools for modern teams.",
    });
    expect(state.listings.length).toBeGreaterThanOrEqual(1);
    expect(state.partnerIndex.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(state.partnerIndex)).not.toContain("alice@creator.example.com");

    const [connection] = await db.select().from(networkConnection);
    expect(connection).toMatchObject({
      instanceId: "ins_oauth",
      companyId: "cmp_oauth",
      productId: "prd_oauth",
      productSlug: "acme",
      companyName: "Acme Company",
    });
    const status = await networkStatus(db, env);
    expect(status).toMatchObject({
      productName: "Acme SaaS",
      connection: {
        productId: "prd_oauth",
        productSlug: "acme",
        companyName: "Acme Company",
        productConsoleUrl: `${NETWORK}/companies/cmp_oauth/products/prd_oauth`,
      },
    });

    const resolved = await resolveNetworkConfig(db, env);
    expect(resolved).toMatchObject({ networkUrl: NETWORK, matchKey });
  });

  it("links an existing direct partner when claimed by emailHash on Network", async () => {
    await connectViaOAuth();
    const result = await linkAliceViaClaim();
    expect(result).toMatchObject({ skipped: false, claimed: 1 });
    const [row] = await db
      .select({ networkProfileId: partners.networkProfileId })
      .from(partners)
      .where(eq(partners.id, directPartnerId));
    expect(row?.networkProfileId).toBe("pro_alice");
  });

  it("serves RESTful GET partner summary to signed network requests and rejects replays", async () => {
    await connectViaOAuth();
    await linkAliceViaClaim();
    const env = { APP_URL, NETWORK_URL: NETWORK, AUTH_SECRET: authSecret };
    const resolved = await resolveNetworkConfig(db, env);
    const path = PATHS.instancePartnerSummary("pro_alice");
    const timestamp = Math.floor(now.getTime() / 1000);
    const idempotencyKey = "query_nonce_0001";
    const signature = await signRequest(networkSigningKey, {
      method: "GET",
      path,
      timestamp,
      idempotencyKey,
      body: "",
    });
    const req = new Request(`${APP_URL}${path}`, {
      method: "GET",
      headers: {
        [HEADERS.instanceId]: "ins_oauth",
        [HEADERS.timestamp]: String(timestamp),
        [HEADERS.idempotencyKey]: idempotencyKey,
        [HEADERS.signature]: signature,
      },
    });
    await expect(
      verifyNetworkQueryRequest(db, resolved, req, { fetch: mockFetch, now: () => now }),
    ).resolves.toEqual({ instanceId: "ins_oauth" });
    await expect(
      verifyNetworkQueryRequest(db, resolved, req, { fetch: mockFetch, now: () => now }),
    ).rejects.toMatchObject({ code: "replayed", status: 401 });

    const summary = await getPartnerSummaryForNetwork(db, {}, "pro_alice", now);
    expect(summary).toMatchObject({
      profileId: "pro_alice",
      hasPayee: false,
      memberships: [{ partnerId: directPartnerId, programId, status: "approved" }],
    });
    expect(await getPartnerSummaryForNetwork(db, {}, "pro_unknown", now)).toBeNull();
  });

  it("signs partner link tickets and enforces partner-only single-use SSO", async () => {
    await connectViaOAuth();
    await linkAliceViaClaim();
    const env = { APP_URL, NETWORK_URL: NETWORK, AUTH_SECRET: authSecret };
    const resolved = await resolveNetworkConfig(db, env);
    expect(await partnerNetworkLinkAvailable(db, resolved)).toBe(true);
    expect(await partnerNetworkLinkAvailable(db, resolved && { ...resolved, matchKey: null })).toBe(
      false,
    );
    expect(await partnerNetworkLinkAvailable(db, null)).toBe(false);
    const linkUrl = await createPartnerLinkRedirect(
      db,
      resolved,
      { id: "usr_alice", email: "alice@creator.example.com", name: "Alice" },
      now,
    );
    const parsedUrl = new URL(linkUrl);
    const ticket = parsedUrl.searchParams.get("ticket") ?? "";
    if (!registeredInstancePubKey) throw new Error("missing key");
    const ticketPayload = partnerLinkTicketSchema.parse(
      await verifyToken(registeredInstancePubKey, ticket),
    );
    expect(ticketPayload.instanceId).toBe("ins_oauth");
    expect(ticketPayload.emailHash).toBe(
      await hashEmailForMatch(matchKey, "alice@creator.example.com"),
    );

    // Valid partner SSO succeeds once and rejects replay
    const ssoToken = await signToken(networkSigningKey, {
      v: 1,
      instanceId: "ins_oauth",
      profileId: "pro_alice",
      email: "alice@creator.example.com",
      jti: "sso_jti_unique_0001",
      exp: Math.floor(now.getTime() / 1000) + 60,
    });
    const sso = await completePartnerSso(
      db,
      resolved,
      { assertion: ssoToken },
      { fetch: mockFetch, now: () => now },
    );
    expect(sso).toEqual({ userId: "usr_alice", programId });
    await expect(
      completePartnerSso(
        db,
        resolved,
        { assertion: ssoToken },
        { fetch: mockFetch, now: () => now },
      ),
    ).rejects.toMatchObject({ code: "replayed", status: 409 });

    const targetedSsoToken = await signToken(networkSigningKey, {
      v: 1,
      instanceId: "ins_oauth",
      profileId: "pro_alice",
      email: "alice@creator.example.com",
      jti: "sso_jti_target_0002",
      target: "payout-method",
      exp: Math.floor(now.getTime() / 1000) + 60,
    });
    await expect(
      completePartnerSso(
        db,
        resolved,
        { assertion: targetedSsoToken },
        { fetch: mockFetch, now: () => now },
      ),
    ).resolves.toEqual({ userId: "usr_alice", programId, target: "payout-method" });

    // Unknown navigation metadata is forward-compatible and falls back to the portal.
    const futureTargetSsoToken = await signToken(networkSigningKey, {
      v: 1,
      instanceId: "ins_oauth",
      profileId: "pro_alice",
      email: "alice@creator.example.com",
      jti: "sso_jti_future_0003",
      target: "future-page",
      exp: Math.floor(now.getTime() / 1000) + 60,
    });
    await expect(
      completePartnerSso(
        db,
        resolved,
        { assertion: futureTargetSsoToken },
        { fetch: mockFetch, now: () => now },
      ),
    ).resolves.toEqual({ userId: "usr_alice", programId });

    // Hard rule: owner/admin email is NEVER allowed to SSO
    const ownerPartnerId = await createPartnerForTest(db, programId, {
      name: "Owner",
      email: "owner@acme.example.com",
    });
    await db
      .update(partners)
      .set({ networkProfileId: "pro_owner" })
      .where(eq(partners.id, ownerPartnerId));
    const ownerSsoToken = await signToken(networkSigningKey, {
      v: 1,
      instanceId: "ins_oauth",
      profileId: "pro_owner",
      email: "owner@acme.example.com",
      jti: "sso_jti_owner_0002",
      exp: Math.floor(now.getTime() / 1000) + 60,
    });
    await expect(
      completePartnerSso(
        db,
        resolved,
        { assertion: ownerSsoToken },
        { fetch: mockFetch, now: () => now },
      ),
    ).rejects.toMatchObject({ code: "staff_sso_forbidden", status: 403 });
  });
});
