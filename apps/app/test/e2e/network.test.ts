import {
  type AggregateReport,
  type Application,
  generateKeyPairStrings,
  HEADERS,
  importPrivateKey,
  importPublicKey,
  type Key,
  PATHS,
  registerInstanceSchema,
  signToken,
  upsertListingsSchema,
  verifyRequest,
} from "@betterrewards/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { networkApplications, partners, programs, users } from "~/server/db/schema/index";
import {
  completeConsent,
  connectNetwork,
  decideNetworkApplication,
  disconnectNetwork,
  type NetworkConfig,
  networkConfig,
  reportToNetwork,
  rotateNetworkKey,
  syncNetwork,
} from "~/server/services/network";
import { createProgram } from "~/server/services/programs";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const NETWORK = "https://app.network.example";
const APP_URL = "https://rewards.saas.example.com";

/** A minimal network: verifies every signed request like the real one and records traffic. */
function fakeNetwork(signingKey: Key, publicKeyString: string) {
  const state = {
    instanceKey: null as Key | null,
    instanceId: "ins_fake",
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
      return Response.json({ instanceId: state.instanceId });
    }
    if (headers.get(HEADERS.instanceId) !== state.instanceId) {
      return Response.json({ error: { code: "unknown_instance", message: "?" } }, { status: 401 });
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
  it("is off unless both NETWORK_URL and NETWORK_PRIVATE_KEY are set", () => {
    expect(networkConfig({ APP_URL })).toBeNull();
    expect(networkConfig({ APP_URL, NETWORK_URL: NETWORK })).toBeNull();
    expect(networkConfig({ APP_URL, NETWORK_PRIVATE_KEY: "k".repeat(48) })).toBeNull();
    expect(
      networkConfig({
        APP_URL,
        NETWORK_URL: `${NETWORK}/path`,
        NETWORK_PRIVATE_KEY: "k".repeat(48),
      }),
    ).toMatchObject({ networkUrl: NETWORK });
  });
});

describe.skipIf(!hasTestDatabase)("network connection (instance side)", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let config: NetworkConfig;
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
    await db.insert(users).values({ id: "usr_owner", email: "owner@example.com", role: "owner" });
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
    const program = (name: string) =>
      createProgram(
        db,
        null,
        {
          name,
          destinationUrl: "https://www.saas.example.com/",
          rate: { type: "percent", bps: 2000 },
          duration: { kind: "fixed_months", months: 12 },
          holdDays: 30,
          attributionWindowDays: 60,
          discount: null,
          eligibleStripeProductIds: [],
        },
        "usr_owner",
      );
    listedProgram = await program("Listed");
    await program("Private");
    secondProgram = await program("Second");
    await db.update(programs).set({ networkListed: true }).where(eq(programs.id, listedProgram));
  });

  afterAll(async () => {
    await drop?.();
  });

  it("does nothing before connecting or with the integration off", async () => {
    expect(await syncNetwork(db, null, deps())).toEqual({ skipped: true });
    expect(await syncNetwork(db, config, deps())).toEqual({ skipped: true });
    expect(await reportToNetwork(db, config, deps())).toEqual({ sent: 0 });
    expect(network.state.bodies).toHaveLength(0);
  });

  it("connects with a registration code and refuses a second connection", async () => {
    await connectNetwork(
      db,
      config,
      { code: "brn-aaaa-bbbb-cccc", actorUserId: "usr_owner" },
      deps(),
    );
    expect(JSON.parse(network.state.bodies[0] ?? "{}")).toMatchObject({
      code: "BRN-AAAA-BBBB-CCCC",
      appUrl: APP_URL,
    });
    await expect(
      connectNetwork(db, config, { code: "BRN-AAAA-BBBB-CCCC", actorUserId: "usr_owner" }, deps()),
    ).rejects.toMatchObject({ code: "already_connected" });
  });

  it("publishes only listed programs, and only when they change", async () => {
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
    expect(network.state.listings).toEqual([
      expect.objectContaining({ programId: listedProgram, rate: { type: "percent", bps: 2000 } }),
    ]);
    const second = await syncNetwork(db, config, deps());
    expect(second).toMatchObject({ published: false, received: 0 });
    expect(network.state.uploads).toBe(1);
  });

  it("stores applications without email or partner rows, then sends decisions once", async () => {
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
    await disconnectNetwork(db, config, "usr_owner", deps());
    expect(network.state.disconnected).toBe(true);
    expect(await syncNetwork(db, config, deps())).toEqual({ skipped: true });
  });
});
