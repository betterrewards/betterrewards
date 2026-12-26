import { describe, expect, it } from "vitest";
import { createPaddleClient } from "../../apps/app/src/server/billing/providers/paddle/client";
import { createPaddlePromotionCodes } from "../../apps/app/src/server/billing/providers/paddle/promotion-codes";
import { checkCodeLookup } from "./code-lookup";

// Paddle Billing sandbox API checks (https://sandbox-api.paddle.com). Needs a sandbox API key
// with product, discount and notification-setting access in PADDLE_SANDBOX_API_KEY; without it
// the suite is skipped. Run with `pnpm test:sandbox paddle`.

const apiKey = process.env.PADDLE_SANDBOX_API_KEY?.trim() ?? "";

describe.skipIf(!apiKey)("paddle sandbox API client", () => {
  const client = createPaddleClient({ apiKey, mode: "sandbox" });

  it("verifies sandbox credentials", async () => {
    expect(await client.verifyCredentials()).toEqual({ ok: true, mode: "sandbox" });
  });

  it("lists products with their prices", async () => {
    const products = await client.listProducts();
    expect(Array.isArray(products)).toBe(true);
    for (const product of products) {
      expect(product.id).toMatch(/^pro_/);
      expect(Array.isArray(product.prices ?? [])).toBe(true);
    }
  });

  it("creates and archives a uniquely named discount", async () => {
    const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1_000_000).toString(36)}`;
    const code = `BRE2E${suffix}`.toUpperCase().slice(0, 32);
    const discount = await client.createDiscount({
      description: `BetterRewards sandbox test ${code}`,
      amount: "10",
      code,
      recur: false,
    });
    try {
      expect(discount.id).toMatch(/^dsc_/);
      expect(discount.code?.toLowerCase()).toBe(code.toLowerCase());
      const archived = await client.updateDiscount(discount.id, { status: "archived" });
      expect(archived.status).toBe("archived");
    } finally {
      await client.updateDiscount(discount.id, { status: "archived" }).catch(() => undefined);
    }
  });

  it("finds a discount code by its text", async () => {
    expect.hasAssertions();
    await checkCodeLookup(createPaddlePromotionCodes(client), ({ id }) =>
      client.updateDiscount(id, { status: "archived" }),
    );
  });

  it("creates and deletes a webhook notification destination", async () => {
    const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1_000_000).toString(36)}`;
    const created = await client.createWebhookEndpoint({
      destination: `https://rewards.example.com/api/webhooks/billing/paddle-${suffix}`,
      description: `BetterRewards sandbox test ${suffix}`,
      subscribedEvents: ["transaction.completed"],
    });
    try {
      expect(created.id).toMatch(/^ntfset_/);
      expect(created.endpoint_secret_key).toBeTruthy();
    } finally {
      await client.deleteWebhookEndpoint(created.id).catch(() => undefined);
    }
  });
});
