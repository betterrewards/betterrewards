import { describe, expect, it } from "vitest";
import {
  createCreemClient,
  creemModeFromKey,
} from "../../apps/app/src/server/billing/providers/creem/client";
import { createCreemPromotionCodes } from "../../apps/app/src/server/billing/providers/creem/promotion-codes";
import { checkCodeLookup } from "./code-lookup";

// Real Creem sandbox API regression test (https://test-api.creem.io/v1).
// Verifies the key, lists the catalog, creates and disables a uniquely named discount and
// creates and deletes a webhook endpoint. Skips cleanly unless CREEM_SANDBOX_API_KEY is set.

const apiKey = process.env.CREEM_SANDBOX_API_KEY?.trim() ?? "";
const run = Date.now().toString(36).slice(-7).toUpperCase();

describe.skipIf(!apiKey)("creem sandbox API", () => {
  const client = createCreemClient({ apiKey, mode: "sandbox" });
  let productId = "";

  it("verifies the sandbox key", async () => {
    expect(creemModeFromKey(apiKey)).toBe("sandbox");
    expect(await client.verifyCredentials()).toBe(true);
  });

  it("lists the catalog with prices", async () => {
    const catalog = await client.listCatalog();
    expect(Array.isArray(catalog)).toBe(true);
    productId = catalog.find((product) => product.active)?.id ?? catalog[0]?.id ?? "";
    for (const product of catalog) {
      expect(product.id).toBeTruthy();
      expect(Array.isArray(product.prices)).toBe(true);
    }
  });

  it("creates and disables a uniquely named discount, then cleans up", async ({ skip }) => {
    skip(!productId, "the sandbox store has no product to attach the discount to");
    const code = `BR${run}`;
    const discount = await client.createDiscount({
      name: `br-test-${run}`,
      code,
      percentOff: 10,
      duration: "once",
      appliesToProducts: [productId],
    });
    try {
      expect(discount.id).toBeTruthy();
      expect(discount.code?.toUpperCase()).toBe(code);
      expect(await client.findActiveDiscountByCode(code)).toMatchObject({ id: discount.id });
      // Off = deleted (Creem lets a discount's name change, nothing else); the code is free
      // again, so turning it on makes it anew.
      await client.disableDiscount(discount.id);
      expect(await client.findActiveDiscountByCode(code)).toBeNull();
      const again = await client.createDiscount({
        name: `br-test-${run}`,
        code,
        percentOff: 10,
        duration: "once",
        appliesToProducts: [productId],
      });
      expect(await client.findActiveDiscountByCode(code)).toMatchObject({ id: again.id });
      await client.deleteDiscount(again.id);
    } finally {
      await client.deleteDiscount(discount.id).catch(() => undefined);
    }
  });

  it("finds a discount code by its text", async ({ skip }) => {
    expect.hasAssertions();
    skip(!productId, "the sandbox store has no product to attach the discount to");
    await checkCodeLookup(createCreemPromotionCodes(client), ({ id }) =>
      // Turned off is deleted already.
      client.deleteDiscount(id).catch(() => undefined),
    );
  });

  it("creates, reads and deletes a webhook endpoint, then cleans up", async () => {
    const endpoint = await client.createWebhook({
      url: `https://example.com/api/webhooks/billing/creem?run=${run}`,
      events: ["checkout.completed", "refund.created"],
      name: `br-test-${run}`,
    });
    try {
      expect(endpoint.id).toBeTruthy();
      expect(endpoint.secret).toBeTruthy();
      const listed = await client.listWebhooks();
      expect(listed.some((webhook) => webhook.id === endpoint.id)).toBe(true);
      expect(await client.getWebhookSecret(endpoint.id)).toBeTruthy();
    } finally {
      await client.deleteWebhook(endpoint.id).catch(() => undefined);
    }
  });
});
