import { CLICK_ENV } from "../helpers/clicks";
import type {
  AppStoreConnectClient,
  AppStoreIntroductoryOffer,
  AppStoreIntroductoryOfferInput,
  AppStorePrice,
  AppStorePricePoint,
  AppStoreSubscription,
} from "@betterrewards/app-store";
import {
  GooglePlayApiError,
  type GooglePlayCatalogClient,
  type GooglePlayDiscountOfferInput,
  type GooglePlayOfferSummary,
  type GooglePlaySubscriptionProduct,
} from "@betterrewards/google-play";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type CanonicalBillingEvent,
  recordAndApplyCanonicalEvent,
} from "~/server/billing/canonical";
import { appleStoreApi } from "~/server/billing/providers/app-store/store";
import { googlePlayStoreApi } from "~/server/billing/providers/google-play/store";
import type { StoreApis } from "~/server/billing/store";
import type { Database } from "~/server/db/index";
import { referralCodes, storeProducts } from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { setProgramArchived } from "~/server/services/program-lifecycle";
import { listPrograms, updateProgram } from "~/server/services/programs";
import { importStoreCatalog } from "~/server/services/store-catalog";
import { listStoreOffers, syncProgramStoreOffers } from "~/server/services/store-offers";
import { storeProductEligible } from "~/server/services/terms";
import { findActiveCode, liveStoreOffers, recordClick } from "~/server/tracking/clicks";
import { createTestDatabase } from "../helpers/test-db";
import {
  createPartnerForTest,
  createProgramForTest,
  programInput,
  seedUser,
} from "../helpers/factories";

const NOW = new Date("2026-12-08T12:00:00Z");

const usd = (price: string, territory = "USA"): AppStorePrice => ({
  territory,
  currency: territory === "JPN" ? "JPY" : territory === "GBR" ? "GBP" : "USD",
  customerPrice: price,
  pricePointId: `pp_${territory}_${price}`,
});

const ladder = (territory: string, values: number[]): AppStorePricePoint[] =>
  values.map((value) => ({
    id: `pp_${territory}_${value}`,
    territory,
    customerPrice: String(value),
  }));

function sub(
  id: string,
  productId: string,
  period: AppStoreSubscription["period"],
): AppStoreSubscription {
  return {
    id,
    productId,
    name: productId,
    period,
    state: "APPROVED",
    groupId: "grp_1",
    groupName: "Plans",
  };
}

const key = (productId: string, basePlanId: string, offerId: string) =>
  `${productId}/${basePlanId}/${offerId}`;

/** App Store Connect in memory: subscriptions, prices, price points and introductory offers. */
function fakeAppStore() {
  const subscriptions: AppStoreSubscription[] = [
    sub("sub_pm", "pro_monthly", "ONE_MONTH"),
    sub("sub_pm_ref", "pro_monthly_ref", "ONE_MONTH"),
    sub("sub_py", "pro_yearly", "ONE_YEAR"),
    sub("sub_py_ref", "pro_yearly_ref", "ONE_YEAR"),
    { ...sub("sub_old", "pro_old", "ONE_MONTH"), state: "DEVELOPER_REMOVED_FROM_SALE" },
  ];
  const prices: Record<string, AppStorePrice[]> = {
    sub_pm: [usd("9.99"), usd("1600", "JPN"), usd("8.99", "GBR")],
    // The referral product: Japan priced differently from the product it stands in for.
    sub_pm_ref: [usd("9.99"), usd("1500", "JPN"), usd("8.99", "GBR")],
    sub_py: [usd("99.99")],
    sub_py_ref: [usd("99.99")],
    sub_old: [usd("4.99")],
  };
  const points: AppStorePricePoint[] = [
    ...ladder("USA", [5.99, 6.99, 7.49, 7.99, 8.99, 9.99, 79.99, 84.99, 99.99]),
    ...ladder("JPN", [1000, 1100, 1200, 1300, 1500]),
    ...ladder("GBR", [5.99, 6.99, 7.99, 8.99]),
  ];
  // Someone else's free trial on the referral product in the UK.
  const offers = new Map<string, AppStoreIntroductoryOffer[]>([
    [
      "sub_pm_ref",
      [
        {
          id: "intro_owner_trial",
          territory: "GBR",
          offerMode: "FREE_TRIAL",
          duration: "ONE_WEEK",
          numberOfPeriods: 1,
          startDate: null,
          endDate: null,
          pricePointId: null,
        },
      ],
    ],
  ]);
  const created: (AppStoreIntroductoryOfferInput & { id: string })[] = [];
  const deleted: string[] = [];
  let seq = 0;

  const client: AppStoreConnectClient = {
    listApps: async () => [{ id: "app_1", bundleId: "com.example.app", name: "Example" }],
    getNotificationUrls: async () => ({
      production: null,
      productionVersion: null,
      sandbox: null,
      sandboxVersion: null,
    }),
    findAppId: async (bundleId) => (bundleId === "com.example.app" ? "app_1" : null),
    listSubscriptions: async () => subscriptions,
    listCurrentPrices: async (id) => prices[id] ?? [],
    listPricePoints: async (_id, territories) =>
      points.filter((point) => territories.includes(point.territory)),
    listIntroductoryOffers: async (id) => offers.get(id) ?? [],
    createIntroductoryOffer: async (input) => {
      const id = `intro_${++seq}`;
      created.push({ ...input, id });
      offers.set(input.subscriptionId, [
        ...(offers.get(input.subscriptionId) ?? []),
        {
          id,
          territory: input.territory,
          offerMode: input.offerMode,
          duration: input.duration,
          numberOfPeriods: input.numberOfPeriods,
          startDate: null,
          endDate: null,
          pricePointId: input.pricePointId ?? null,
        },
      ]);
      return { id };
    },
    deleteIntroductoryOffer: async (id) => {
      deleted.push(id);
      for (const [subscriptionId, list] of offers) {
        offers.set(
          subscriptionId,
          list.filter((offer) => offer.id !== id),
        );
      }
    },
  };
  return { client, offers, created, deleted, subscriptions };
}

/** Google Play in memory: base plans and the offers made on them. */
function fakePlay() {
  const regions = ["US", "JP", "DE"];
  const plan = (basePlanId: string, billingPeriod: string | null, state = "ACTIVE") => ({
    basePlanId,
    state,
    billingPeriod,
    regionCodes: billingPeriod ? regions : [],
    referencePrice: billingPeriod
      ? {
          regionCode: "US",
          price: {
            currencyCode: "USD",
            units: billingPeriod === "P1Y" ? "99" : "9",
            nanos: 990_000_000,
          },
        }
      : null,
  });
  const subscriptions: GooglePlaySubscriptionProduct[] = [
    {
      productId: "pro",
      name: "Pro",
      basePlans: [plan("monthly", "P1M"), plan("yearly", "P1Y"), plan("prepaid", null, "DRAFT")],
    },
  ];
  const offers = new Map<
    string,
    GooglePlayOfferSummary & { input: GooglePlayDiscountOfferInput }
  >();
  const log: string[] = [];
  const setState = (k: string, state: GooglePlayOfferSummary["state"]) => {
    const offer = offers.get(k);
    if (!offer) throw new Error(`no offer ${k}`);
    offers.set(k, { ...offer, state });
  };
  const client: GooglePlayCatalogClient = {
    packageName: "com.example.app",
    listSubscriptions: async () => subscriptions,
    getRegionsVersion: async () => "2026/01",
    getOffer: async (productId, basePlanId, offerId) => {
      const offer = offers.get(key(productId, basePlanId, offerId));
      return offer ? { offerId: offer.offerId, state: offer.state, tags: offer.tags } : null;
    },
    createDiscountOffer: async (input) => {
      log.push(`create ${input.offerId}`);
      const summary = { offerId: input.offerId, state: "DRAFT" as const, tags: input.tags ?? [] };
      offers.set(key(input.productId, input.basePlanId, input.offerId), { ...summary, input });
      return summary;
    },
    activateOffer: async (productId, basePlanId, offerId) => {
      log.push(`activate ${offerId}`);
      setState(key(productId, basePlanId, offerId), "ACTIVE");
    },
    deactivateOffer: async (productId, basePlanId, offerId) => {
      log.push(`deactivate ${offerId}`);
      setState(key(productId, basePlanId, offerId), "INACTIVE");
    },
  };
  return { client, offers, log, subscriptions };
}

const TERMS = programInput({
  name: "Launch",
  slug: "launch",
  destinationUrl: "https://app.example.com/",
  rate: { type: "percent", bps: 3000 },
  webProductIds: [],
});

describe("store catalog and referral offers", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let apple = fakeAppStore();
  let play = fakePlay();
  // A sync reads Play's catalog once, so each run gets fresh store APIs, as the job does.
  const storeApis = (): StoreApis => ({
    app_store: appleStoreApi({ client: apple.client, bundleId: "com.example.app" }),
    google_play: googlePlayStoreApi(play.client),
  });
  const sync = (programId: string, over: StoreApis = {}) =>
    syncProgramStoreOffers({ db, apis: { ...storeApis(), ...over }, now: () => NOW }, programId);

  /** Store product ids by `provider productId[:basePlanId]`. */
  const ids = async () =>
    new Map(
      (await db.select().from(storeProducts)).map((row) => [
        `${row.provider} ${row.productId}${row.basePlanId ? `:${row.basePlanId}` : ""}`,
        row.id,
      ]),
    );
  const id = async (name: string) => {
    const found = (await ids()).get(name);
    if (!found) throw new Error(`no store product ${name}`);
    return found;
  };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db, { id: "usr_o" });
    // Catalog first: dependent tests look products up by name, in any order.
    await importStoreCatalog(db, storeApis(), "usr_o");
  });

  // The tests run in any order: none may see the offers another one made.
  beforeEach(() => {
    apple = fakeAppStore();
    play = fakePlay();
  });

  afterAll(async () => {
    await drop?.();
  });

  it("imports App Store subscriptions and Play base plans with their billing periods", async () => {
    const result = await importStoreCatalog(db, storeApis(), "usr_o");
    expect(result).toEqual({ imported: { app_store: 5, google_play: 3 }, errors: [] });
    const rows = await db.select().from(storeProducts);
    const row = (provider: string, productId: string, basePlanId = "") =>
      rows.find(
        (r) => r.provider === provider && r.productId === productId && r.basePlanId === basePlanId,
      );
    expect(row("app_store", "pro_monthly")).toMatchObject({
      billingPeriod: "P1M",
      referencePriceMinor: 999,
      referenceCurrency: "usd",
      externalRef: "sub_pm",
      groupName: "Plans",
      active: true,
    });
    expect(row("app_store", "pro_yearly")?.billingPeriod).toBe("P1Y");
    expect(row("app_store", "pro_old")?.active).toBe(false);
    expect(row("google_play", "pro", "monthly")).toMatchObject({
      billingPeriod: "P1M",
      referencePriceMinor: 999,
      referenceCurrency: "usd",
      active: true,
    });
    expect(row("google_play", "pro", "prepaid")).toMatchObject({
      billingPeriod: null,
      active: false,
    });

    // A store that refuses keeps its catalog; the other still imports.
    const broken: StoreApis = {
      app_store: appleStoreApi({ client: apple.client, bundleId: "com.example.other" }),
      google_play: googlePlayStoreApi(play.client),
    };
    const again = await importStoreCatalog(db, broken, "usr_o");
    expect(again.imported).toEqual({ app_store: null, google_play: 3 });
    expect(again.errors).toEqual([
      { provider: "app_store", message: expect.stringContaining("com.example.other") },
    ]);
    expect(await db.$count(storeProducts)).toBe(8);
  });

  it("only takes known products, and App Store referral products of the same period", async () => {
    const create = (selection: { id: string; referralProductId?: string | null }[]) =>
      createProgramForTest(
        db,
        { ...TERMS, slug: undefined, discount: null, storeProducts: selection },
        { actorUserId: "usr_o" },
      );
    await expect(create([{ id: "spr_missing" }])).rejects.toMatchObject({
      code: "unknown_store_product",
    });
    await expect(
      create([
        {
          id: await id("google_play pro:monthly"),
          referralProductId: await id("google_play pro:yearly"),
        },
      ]),
    ).rejects.toMatchObject({ code: "invalid_referral_product" });
    await expect(
      create([
        {
          id: await id("app_store pro_monthly"),
          referralProductId: await id("app_store pro_monthly"),
        },
      ]),
    ).rejects.toMatchObject({ code: "invalid_referral_product" });
    await expect(
      create([
        {
          id: await id("app_store pro_monthly"),
          referralProductId: await id("app_store pro_yearly_ref"),
        },
      ]),
    ).rejects.toMatchObject({ code: "invalid_referral_product" });
    // A discount lasts at most a year.
    await expect(
      createProgramForTest(
        db,
        { ...TERMS, slug: undefined, discount: { bps: 2000, duration: "repeating", months: 13 } },
        { actorUserId: "usr_o" },
      ),
    ).rejects.toMatchObject({ code: "invalid_discount" });
  });

  it("gives the discount in both stores, keeps it in step, and takes it down", async () => {
    const selection = [
      { id: await id("google_play pro:monthly") },
      { id: await id("google_play pro:yearly") },
      {
        id: await id("app_store pro_monthly"),
        referralProductId: await id("app_store pro_monthly_ref"),
      },
      { id: await id("app_store pro_yearly"), referralProductId: null },
    ];
    const programId = await createProgramForTest(
      db,
      {
        ...TERMS,
        discount: { bps: 2000, duration: "repeating", months: 3 },
        storeProducts: selection,
      },
      { actorUserId: "usr_o" },
    );

    const first = await sync(programId);
    expect(first.map((r) => r.status)).toEqual(["active", "active", "active"]);

    // Google Play: one offer per base plan in the plan's own period, sold right away.
    const monthly = play.offers.get("pro/monthly/br-launch-2000-3");
    expect(monthly).toMatchObject({ state: "ACTIVE", tags: ["betterrewards"] });
    expect(monthly?.input).toMatchObject({
      regionsVersion: "2026/01",
      regionCodes: ["US", "JP", "DE"],
      phase: { duration: "P1M", recurrenceCount: 3, relativeDiscount: 0.2 },
    });
    expect(play.offers.get("pro/yearly/br-launch-2000-1")?.input.phase).toEqual({
      duration: "P1Y",
      recurrenceCount: 1,
      relativeDiscount: 0.2,
    });

    // App Store: introductory offers on the referral product, at the nearest lower price point;
    // the UK keeps the owner's own trial.
    expect(
      apple.created.map((offer) => [offer.subscriptionId, offer.territory, offer.pricePointId]),
    ).toEqual([
      ["sub_pm_ref", "USA", "pp_USA_7.99"],
      ["sub_pm_ref", "JPN", "pp_JPN_1200"],
    ]);
    expect(apple.created[0]).toMatchObject({
      offerMode: "PAY_AS_YOU_GO",
      duration: "ONE_MONTH",
      numberOfPeriods: 3,
    });
    const views = await listStoreOffers(db);
    const appleView = views.find((v) => v.provider === "app_store" && v.programId === programId);
    expect(appleView).toMatchObject({
      status: "active",
      targetProductId: "pro_monthly_ref",
      territories: 2,
      otherOffer: ["GBR"],
      priceMismatch: ["JPN"],
      percentOffRange: [20, 20],
    });
    // An App Store product without a referral product only earns commissions.
    expect(views.filter((v) => v.programId === programId)).toHaveLength(3);

    // The app is told which product to sell and which Play offer to use.
    expect(await liveStoreOffers(db, programId)).toEqual({
      appStore: [{ productId: "pro_monthly", referralProductId: "pro_monthly_ref" }],
      googlePlay: expect.arrayContaining([
        { productId: "pro", basePlanId: "monthly", offerId: "br-launch-2000-3" },
        { productId: "pro", basePlanId: "yearly", offerId: "br-launch-2000-1" },
      ]),
      googlePlayProducts: [],
    });

    // Running again changes nothing.
    const before = { apple: apple.created.length, play: play.log.length };
    await sync(programId);
    expect({ apple: apple.created.length, play: play.log.length }).toEqual(before);

    // New terms (no Stripe coupon, so they may change): old offers come down, new ones go up.
    await updateProgram(
      db,
      programId,
      {
        ...TERMS,
        discount: { bps: 2500, duration: "repeating", months: 3 },
        storeProducts: selection,
      },
      "usr_o",
    );
    await sync(programId);
    expect(play.offers.get("pro/monthly/br-launch-2000-3")?.state).toBe("INACTIVE");
    expect(play.offers.get("pro/monthly/br-launch-2500-3")?.state).toBe("ACTIVE");
    expect(apple.deleted).toEqual(["intro_1", "intro_2"]);
    expect(apple.offers.get("sub_pm_ref")?.map((offer) => offer.territory)).toEqual([
      "GBR",
      "USA",
      "JPN",
    ]);
    expect(apple.created.at(-2)?.pricePointId).toBe("pp_USA_7.49");

    // A product no longer picked loses its offer.
    await updateProgram(
      db,
      programId,
      {
        ...TERMS,
        discount: { bps: 2500, duration: "repeating", months: 3 },
        storeProducts: selection.filter((row) => row.id !== selection[1]!.id),
      },
      "usr_o",
    );
    await sync(programId);
    expect(play.offers.get("pro/yearly/br-launch-2500-1")?.state).toBe("INACTIVE");

    // Closing the program takes everything down, and leaves the owner's trial alone.
    await setProgramArchived(db, null, programId, true, "usr_o");
    const closed = await sync(programId);
    expect(closed.every((r) => r.status === "removed")).toBe(true);
    expect(play.offers.get("pro/monthly/br-launch-2500-3")?.state).toBe("INACTIVE");
    expect(apple.offers.get("sub_pm_ref")?.map((offer) => offer.id)).toEqual(["intro_owner_trial"]);
    expect(await liveStoreOffers(db, programId)).toEqual({
      appStore: [],
      googlePlay: [],
      googlePlayProducts: [],
    });
  });

  it("says what a store cannot do instead of guessing", async () => {
    const programId = await createProgramForTest(
      db,
      {
        ...TERMS,
        slug: "limits",
        discount: { bps: 2000, duration: "repeating", months: 3 },
        storeProducts: [
          { id: await id("google_play pro:monthly") },
          {
            id: await id("app_store pro_yearly"),
            referralProductId: await id("app_store pro_yearly_ref"),
          },
        ],
      },
      { actorUserId: "usr_o" },
    );
    // No App Store Connect key: Play still syncs, the App Store row says why it did not.
    const results = await sync(programId, { app_store: undefined });
    expect(results.find((r) => r.provider === "google_play")?.status).toBe("active");
    expect(results.find((r) => r.provider === "app_store")).toMatchObject({
      status: "failed",
      message: expect.stringContaining("App Store Connect API key"),
    });
    const reasons = async () =>
      (await listStoreOffers(db))
        .filter((view) => view.programId === programId)
        .map((view) => [view.provider, view.status, view.errorCode])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(await reasons()).toEqual([
      ["app_store", "failed", "not_connected"],
      ["google_play", "active", null],
    ]);

    // A store that refuses (here, Play without Manage store presence) says why.
    const refusing: GooglePlayCatalogClient = {
      ...play.client,
      createDiscountOffer: async () => {
        throw new GooglePlayApiError(403, "The caller does not have permission");
      },
    };
    await updateProgram(
      db,
      programId,
      {
        ...TERMS,
        discount: { bps: 2500, duration: "repeating", months: 3 },
      },
      "usr_o",
    );
    await sync(programId, { app_store: undefined, google_play: googlePlayStoreApi(refusing) });
    expect((await reasons())[1]).toEqual(["google_play", "failed", "permission"]);
    // The offer made for the earlier terms came down before the new one was refused.
    expect(play.offers.get("pro/monthly/br-limits-2000-3")?.state).toBe("INACTIVE");

    // A base plan without a billing period has nothing to repeat the discount over.
    const monthly = eq(storeProducts.id, await id("google_play pro:monthly"));
    await db.update(storeProducts).set({ billingPeriod: null }).where(monthly);
    await sync(programId);
    expect((await reasons())[1]).toEqual(["google_play", "unsupported", "unsupported_period"]);
    await db.update(storeProducts).set({ billingPeriod: "P1M" }).where(monthly);
  });

  it("makes no Play offer where the owner turned it off, and still pays on the product", async () => {
    const discount = { bps: 2000, duration: "repeating" as const, months: 3 };
    const monthly = await id("google_play pro:monthly");
    const yearly = await id("google_play pro:yearly");
    const programId = await createProgramForTest(
      db,
      {
        ...TERMS,
        slug: "switch",
        discount,
        storeProducts: [{ id: monthly, createOffer: false }, { id: yearly }],
      },
      { actorUserId: "usr_o" },
    );
    const offer = () => play.offers.get("pro/monthly/br-switch-2000-3")?.state;
    const turn = async (createOffer: boolean) => {
      await updateProgram(
        db,
        programId,
        {
          ...TERMS,
          discount,
          storeProducts: [{ id: monthly, createOffer }, { id: yearly }],
        },
        "usr_o",
      );
      await sync(programId);
    };

    await sync(programId);
    expect([...play.offers.keys()]).toEqual(["pro/yearly/br-switch-2000-1"]);
    expect(await storeProductEligible(db, programId, "google_play", "pro")).toBe(true);
    const saved = (await listPrograms(db)).find((program) => program.id === programId);
    expect(new Map(saved?.storeProducts.map((row) => [row.id, row.createOffer]))).toEqual(
      new Map([
        [monthly, false],
        [yearly, true],
      ]),
    );

    await turn(true);
    expect(offer()).toBe("ACTIVE");
    await turn(false);
    expect(offer()).toBe("INACTIVE");
    expect((await liveStoreOffers(db, programId)).googlePlay).toEqual([
      { productId: "pro", basePlanId: "yearly", offerId: "br-switch-2000-1" },
    ]);
    await turn(true);
    expect(offer()).toBe("ACTIVE");
  });

  it("sells referred customers a product that already costs less, in either store", async () => {
    const discount = { bps: 2000, duration: "repeating" as const, months: 12 };
    const mapped = [
      {
        id: await id("app_store pro_monthly"),
        referralProductId: await id("app_store pro_monthly_ref"),
        createOffer: false,
      },
      {
        id: await id("google_play pro:monthly"),
        referralProductId: await id("google_play pro:yearly"),
        createOffer: false,
      },
    ];
    // Google Play bills these two over different periods; made the same for this test.
    const yearly = eq(storeProducts.id, await id("google_play pro:yearly"));
    const create = () =>
      createProgramForTest(
        db,
        { ...TERMS, slug: "cheaper", discount, storeProducts: mapped },
        { actorUserId: "usr_o" },
      );
    await expect(create()).rejects.toMatchObject({ code: "invalid_referral_product" });
    await db.update(storeProducts).set({ billingPeriod: "P1M" }).where(yearly);
    try {
      const programId = await create();
      await sync(programId);
      expect(apple.created).toEqual([]);
      expect([...play.offers.keys()]).toEqual([]);
      const offers = await liveStoreOffers(db, programId);
      expect(offers).toEqual({
        appStore: [{ productId: "pro_monthly", referralProductId: "pro_monthly_ref" }],
        googlePlay: [],
        googlePlayProducts: [
          {
            productId: "pro",
            basePlanId: "monthly",
            referralProductId: "pro",
            referralBasePlanId: "yearly",
          },
        ],
      });
      expect(await storeProductEligible(db, programId, "app_store", "pro_monthly_ref")).toBe(true);

      // Gone from the store: customers are back on the regular product.
      await db.update(storeProducts).set({ active: false }).where(yearly);
      expect((await liveStoreOffers(db, programId)).googlePlayProducts).toEqual([]);
    } finally {
      await db.update(storeProducts).set({ billingPeriod: "P1Y", active: true }).where(yearly);
    }
  });

  it("earns only on the products a program picked, and their referral products", async () => {
    const programId = await createProgramForTest(
      db,
      {
        ...TERMS,
        slug: "earn",
        discount: null,
        storeProducts: [
          { id: await id("google_play pro:monthly") },
          {
            id: await id("app_store pro_monthly"),
            referralProductId: await id("app_store pro_monthly_ref"),
          },
        ],
      },
      { actorUserId: "usr_o" },
    );
    expect(await storeProductEligible(db, programId, "google_play", "pro")).toBe(true);
    expect(await storeProductEligible(db, programId, "google_play", "other")).toBe(false);
    expect(await storeProductEligible(db, programId, "app_store", "pro_monthly_ref")).toBe(true);
    expect(await storeProductEligible(db, programId, "app_store", "pro_yearly")).toBe(false);
    expect(await storeProductEligible(db, programId, "revenuecat", "anything")).toBe(true);

    const partnerId = await createPartnerForTest(
      db,
      programId,
      { name: "Ada Reviews", email: "ada@example.com" },
      { actorUserId: "usr_o" },
    );
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: (await findActiveCode(db, code?.code ?? ""))!,
        source: "snippet",
        landingUrl: "https://app.example.com/?via=ada",
        userAgent: "Mozilla/5.0",
      },
    );
    const jobs: JobSender = { send: async () => "job" };
    const paid = (productId: string, n: number): CanonicalBillingEvent => ({
      kind: "transaction.succeeded",
      provider: "app_store",
      eventId: `evt_${n}`,
      eventType: "PURCHASE",
      environment: "Sandbox",
      transactionId: `tx_${n}`,
      originalTransactionId: `otx_${n}`,
      customerKey: `apple:otx_${n}`,
      candidateCustomerKeys: [`apple:otx_${n}`],
      paymentKey: `apple:tx_${n}`,
      productId,
      amountMinor: 999,
      currency: "usd",
      occurredAt: NOW,
      attribution: { clickId },
    });
    const apply = (event: CanonicalBillingEvent) =>
      recordAndApplyCanonicalEvent({
        db,
        jobs,
        env: { AUTH_SECRET: "x".repeat(32) },
        event,
        now: NOW,
      });
    expect(await apply(paid("pro_yearly", 1))).toMatchObject({
      outcome: { result: "skipped", reason: "product_not_eligible" },
    });
    expect(await apply(paid("pro_monthly_ref", 2))).toMatchObject({
      outcome: { result: "earned", amount: 299 },
    });
  });
});
