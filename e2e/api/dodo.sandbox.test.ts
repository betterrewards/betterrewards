import { describe, expect, it } from "vitest";
import {
  createDodoClient,
  verifyDodoApiKey,
  type DodoClient,
} from "../../apps/app/src/server/billing/providers/dodo/client";
import { createDodoPromotionCodeIssuer } from "../../apps/app/src/server/billing/providers/dodo/promotion-codes";
import { checkCodeLookup } from "./code-lookup";

// Real Dodo Payments test-mode regression test (https://test.dodopayments.com). Skips when no
// test key is configured. Docs: https://docs.dodopayments.com/api-reference/introduction
const apiKey =
  process.env.DODO_SANDBOX_API_KEY?.trim() || process.env.DODO_TEST_API_KEY?.trim() || "";

const RUN = Date.now().toString(36).slice(-8).toUpperCase();

describe.skipIf(!apiKey)("dodo payments sandbox", () => {
  let client: DodoClient;

  it("accepts the test key and detects sandbox mode", async () => {
    const account = await verifyDodoApiKey({ apiKey });
    expect(account.mode).toBe("sandbox");
    expect(account.liveMode).toBe(false);
    expect(account.businessId).toBeTruthy();
    client = createDodoClient({ apiKey, mode: "sandbox" });
  });

  it("lists the product catalog", async () => {
    const catalog = await client.listCatalog();
    expect(Array.isArray(catalog)).toBe(true);
    for (const product of catalog) {
      expect(product.id).toBeTruthy();
      expect(Array.isArray(product.prices)).toBe(true);
    }
  });

  it("creates, updates and disables a uniquely named discount, cleaning up", async () => {
    const code = `BR${RUN}`.slice(0, 16);
    let discountId: string | null = null;
    try {
      const created = await client.createDiscount({
        type: "percentage",
        amount: 1250,
        code,
        name: `BetterRewards sandbox ${RUN}`,
        restricted_to: [],
        metadata: { test_run: `br-${RUN}` },
      });
      discountId = created.discount_id;
      expect(created.code).toBe(code);
      expect(created.amount).toBe(1250);
      expect(created.type).toBe("percentage");
      await expect(client.getDiscount(discountId)).resolves.toMatchObject({
        discount_id: discountId,
      });
      await expect(client.getDiscountByCode(code)).resolves.toMatchObject({
        discount_id: discountId,
      });
      const updated = await client.updateDiscount(discountId, {
        name: `BetterRewards sandbox ${RUN} updated`,
      });
      expect(updated.name).toContain("updated");
      const disabled = await client.disableDiscount(discountId);
      expect(new Date(String(disabled.expires_at)).getTime()).toBe(0);
    } finally {
      if (discountId) await client.deleteDiscount(discountId).catch(() => {});
    }
  });

  it("finds a discount code by its text, also one Dodo's own lookup refuses", async () => {
    const issuer = createDodoPromotionCodeIssuer(client);
    await checkCodeLookup(issuer, ({ id }) => client.deleteDiscount(id));

    const code = `B?${RUN}`.slice(0, 16);
    const created = await client.createDiscount({
      type: "percentage",
      amount: 1000,
      code,
      name: "betterrewards lookup check",
      subscription_cycles: 3,
    });
    try {
      const found = await issuer.findPromotionCodes([code]);
      const promo = found.get(code.toLowerCase());
      expect(promo?.id).toBe(created.discount_id);
      // The list gives what the discount does, as reading it alone would.
      expect(promo).toEqual(await issuer.retrievePromotionCode(created.discount_id));
    } finally {
      await client.deleteDiscount(created.discount_id);
    }
  });

  it("creates, reads and deletes a webhook endpoint, cleaning up", async () => {
    const url = `https://example.com/betterrewards-dodo-sandbox/${RUN.toLowerCase()}`;
    let webhookId: string | null = null;
    try {
      const created = await client.createWebhookEndpoint({
        url,
        description: `BetterRewards sandbox ${RUN}`,
        filter_types: ["payment.succeeded", "refund.succeeded", "dispute.opened"],
        metadata: { created_by: "betterrewards-sandbox" },
      });
      webhookId = created.id;
      expect(created.id).toBeTruthy();
      expect(created.url).toBe(url);
      const found = await client.listWebhookEndpoints();
      expect(found.some((endpoint) => endpoint.id === webhookId)).toBe(true);
      const secret = await client.getWebhookSecret(webhookId);
      expect(secret.length).toBeGreaterThan(0);
    } finally {
      if (webhookId) await client.deleteWebhookEndpoint(webhookId).catch(() => {});
    }
  });
});
