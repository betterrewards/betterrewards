import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { auditEvents, billingProviderConfigs, users } from "~/server/db/schema/index";
import { getAdminOnboardingStatus } from "~/server/services/onboarding";
import { saveStripeApiKey, saveStripeWebhookSecret } from "~/server/billing/providers/stripe/setup";
import {
  PERMISSIONS,
  type EnsureWebhookResult,
  type PermissionKey,
  type StripeAccount,
} from "~/server/billing/providers/stripe/account";
import {
  isPublicHttpsUrl,
  readStripeCredentials,
} from "~/server/billing/providers/stripe/credentials";
import { sealSecret, unsealSecret } from "~/server/crypto";
import { createTestDatabase } from "../helpers/test-db";

const SECRET = "s".repeat(32);
const KEY = ["rk", "test", "51Abcdefghijklmnopqrstuvwxyz0123"].join("_"); // split so secret scanners skip the fake key
const WEBHOOK_URL = "https://rewards.acme.example/api/webhooks/billing/stripe";

describe("stripe credential encryption", () => {
  it("round-trips and refuses a different AUTH_SECRET", () => {
    const sealed = sealSecret(SECRET, "betterrewards:billing-providers", KEY);
    expect(sealed).not.toContain(KEY);
    expect(unsealSecret(SECRET, "betterrewards:billing-providers", sealed)).toBe(KEY);
    expect(unsealSecret("x".repeat(32), "betterrewards:billing-providers", sealed)).toBeNull();
  });

  it("only treats public https addresses as reachable by Stripe", () => {
    expect(isPublicHttpsUrl("https://rewards.acme.example")).toBe(true);
    expect(isPublicHttpsUrl("http://rewards.acme.example")).toBe(false);
    expect(isPublicHttpsUrl("https://localhost:3000")).toBe(false);
    expect(isPublicHttpsUrl("https://127.0.0.1")).toBe(false);
    expect(isPublicHttpsUrl("https://192.168.1.20")).toBe(false);
  });
});

const unused = async (): Promise<never> => {
  throw new Error("not used");
};

function fakeAccount(options: {
  keyValid?: boolean;
  missing?: PermissionKey[];
  ensure?: (input: { existingId: string | null; haveSecret: boolean }) => EnsureWebhookResult;
}) {
  const calls: { existingId: string | null; haveSecret: boolean }[] = [];
  const permissions = Object.fromEntries(
    PERMISSIONS.map((permission) => [
      permission.key,
      !(options.missing ?? []).includes(permission.key),
    ]),
  ) as Record<PermissionKey, boolean>;
  const account: StripeAccount = {
    checkPermissions: async () => ({
      keyValid: options.keyValid ?? true,
      livemode: false,
      permissions,
      webhook: null,
    }),
    ensureWebhookEndpoint: async (input) => {
      calls.push(input);
      return (
        options.ensure?.(input) ?? { status: "created", id: "we_1", secret: "whsec_created123456" }
      );
    },
    listWebCatalog: unused,
    createCoupon: unused,
    createPromotionCode: unused,
    setPromotionCodeActive: unused,
    isPromotionCodeTaken: unused,
    retrievePromotionCode: unused,
    findPromotionCodes: unused,
    promotionCodeActive: unused,
  };
  return { account, calls };
}

describe("connecting Stripe from the setup page", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const env = { AUTH_SECRET: SECRET };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db
      .insert(users)
      .values({ id: "usr_o", email: "owner@acme.test", name: "Owner", role: "owner" });
  });
  afterAll(async () => {
    await drop();
  });
  beforeEach(async () => {
    await db.delete(billingProviderConfigs).where(eq(billingProviderConfigs.provider, "stripe"));
  });

  it("rejects secret keys, malformed keys and keys Stripe refuses, storing nothing", async () => {
    const { account } = fakeAccount({});
    const deps = { db, env, webhookUrl: WEBHOOK_URL, accountFor: () => account };
    await expect(
      saveStripeApiKey(deps, {
        apiKey: ["sk", "live", "abcdefghijklmnop"].join("_"),
        actorUserId: "usr_o",
      }),
    ).rejects.toMatchObject({ code: "use_restricted_key" });
    await expect(
      saveStripeApiKey(deps, { apiKey: "hello", actorUserId: "usr_o" }),
    ).rejects.toMatchObject({ code: "invalid_key" });
    const refused = fakeAccount({ keyValid: false });
    await expect(
      saveStripeApiKey(
        { ...deps, accountFor: () => refused.account },
        { apiKey: KEY, actorUserId: "usr_o" },
      ),
    ).rejects.toMatchObject({ code: "invalid_key" });
    expect((await readStripeCredentials(db, env)).apiKey).toBeNull();
  });

  it("stores the key encrypted, creates the webhook and is ready without a restart", async () => {
    const { account, calls } = fakeAccount({});
    const result = await saveStripeApiKey(
      { db, env, webhookUrl: WEBHOOK_URL, accountFor: () => account },
      { apiKey: KEY, actorUserId: "usr_o" },
    );
    expect(result).toMatchObject({ apiKeyLast4: "0123", webhook: "created" });
    expect(result.missingPermissions).toEqual([]);
    expect(calls).toEqual([{ existingId: null, haveSecret: false }]);

    const [row] = await db
      .select()
      .from(billingProviderConfigs)
      .where(eq(billingProviderConfigs.provider, "stripe"));
    expect(row?.secretsEncrypted).toBeTruthy();
    // Whole values: random ciphertext can contain a short prefix like "rk_".
    expect(row?.secretsEncrypted).not.toContain(KEY);
    expect(row?.secretsEncrypted).not.toContain("whsec_created123456");
    expect(row?.config.webhookEndpointId).toBe("we_1");

    expect(await readStripeCredentials(db, env)).toMatchObject({
      apiKey: KEY,
      apiKeySource: "database",
      apiKeyLast4: "0123",
      webhookSecret: "whsec_created123456",
      webhookSecretSource: "database",
      undecryptable: false,
    });
    expect((await getAdminOnboardingStatus(db)).billingProviders.stripe).toBe(true);
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "stripe.key_saved"));
    expect(JSON.stringify(audits)).not.toContain(KEY);

    // Saving again reuses the endpoint it made (its secret is known).
    const again = fakeAccount({
      ensure: (input) => ({ status: "exists", id: input.existingId ?? "" }),
    });
    const second = await saveStripeApiKey(
      { db, env, webhookUrl: WEBHOOK_URL, accountFor: () => again.account },
      { apiKey: KEY, actorUserId: "usr_o" },
    );
    expect(second.webhook).toBe("exists");
    expect(again.calls).toEqual([{ existingId: "we_1", haveSecret: true }]);
    expect((await readStripeCredentials(db, env)).webhookSecret).toBe("whsec_created123456");
  });

  it("falls back to a pasted secret when Stripe cannot reach the instance or the key cannot", async () => {
    const local = fakeAccount({});
    const result = await saveStripeApiKey(
      {
        db,
        env,
        webhookUrl: "http://localhost:3000/api/webhooks/billing/stripe",
        accountFor: () => local.account,
      },
      { apiKey: KEY, actorUserId: "usr_o" },
    );
    expect(result.webhook).toBe("needs_public_url");
    expect(local.calls).toHaveLength(0);

    const limited = fakeAccount({
      missing: ["disputes"],
      ensure: () => ({ status: "no_permission" }),
    });
    const second = await saveStripeApiKey(
      { db, env, webhookUrl: WEBHOOK_URL, accountFor: () => limited.account },
      { apiKey: KEY, actorUserId: "usr_o" },
    );
    expect(second).toMatchObject({ webhook: "no_permission", missingPermissions: ["Disputes"] });
    expect((await readStripeCredentials(db, env)).webhookSecret).toBeNull();

    await expect(
      saveStripeWebhookSecret({ db, env }, { secret: "nope", actorUserId: "usr_o" }),
    ).rejects.toMatchObject({ code: "invalid_secret" });
    await saveStripeWebhookSecret(
      { db, env },
      { secret: "whsec_pasted1234567", actorUserId: "usr_o" },
    );
    expect(await readStripeCredentials(db, env)).toMatchObject({
      webhookSecret: "whsec_pasted1234567",
      webhookSecretSource: "database",
      webhookEndpointId: null,
    });
  });

  it("lets environment variables win and refuses to overwrite them", async () => {
    const { account } = fakeAccount({});
    await saveStripeApiKey(
      { db, env, webhookUrl: WEBHOOK_URL, accountFor: () => account },
      { apiKey: KEY, actorUserId: "usr_o" },
    );
    const withEnv = {
      AUTH_SECRET: SECRET,
      STRIPE_API_KEY: ["rk", "live", "fromenvironment9999"].join("_"),
      STRIPE_WEBHOOK_SECRET: "whsec_fromenvironment",
    };
    expect(await readStripeCredentials(db, withEnv)).toMatchObject({
      apiKey: ["rk", "live", "fromenvironment9999"].join("_"),
      apiKeySource: "environment",
      apiKeyLast4: "9999",
      webhookSecret: "whsec_fromenvironment",
      webhookSecretSource: "environment",
    });
    await expect(
      saveStripeApiKey(
        { db, env: withEnv, webhookUrl: WEBHOOK_URL, accountFor: () => account },
        { apiKey: KEY, actorUserId: "usr_o" },
      ),
    ).rejects.toMatchObject({ code: "managed_by_environment" });
    await expect(
      saveStripeWebhookSecret(
        { db, env: withEnv },
        { secret: "whsec_pasted1234567", actorUserId: "usr_o" },
      ),
    ).rejects.toMatchObject({ code: "managed_by_environment" });
  });

  it("reports saved credentials that no longer decrypt after AUTH_SECRET changes", async () => {
    const { account } = fakeAccount({});
    await saveStripeApiKey(
      { db, env, webhookUrl: WEBHOOK_URL, accountFor: () => account },
      { apiKey: KEY, actorUserId: "usr_o" },
    );
    expect(await readStripeCredentials(db, { AUTH_SECRET: "r".repeat(32) })).toMatchObject({
      apiKey: null,
      webhookSecret: null,
      undecryptable: true,
    });
  });
});
