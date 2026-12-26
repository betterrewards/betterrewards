import { afterAll, describe, expect, it } from "vitest";
import { createPolarClient } from "../../apps/app/src/server/billing/providers/polar/client";
import { createPolarPromotionCodes } from "../../apps/app/src/server/billing/providers/polar/promotion-codes";
import { checkCodeLookup } from "./code-lookup";

// Polar sandbox API check (https://sandbox-api.polar.sh/v1): verifies the access token, reads the
// catalog, and creates/disables/deletes a uniquely named discount and webhook endpoint.
// Skipped unless POLAR_SANDBOX_ACCESS_TOKEN is set; never touches production.

const token = process.env.POLAR_SANDBOX_ACCESS_TOKEN?.trim();
const run = token ? describe : describe.skip;

run("polar sandbox API", () => {
  const client = createPolarClient({ apiKey: token ?? "", mode: "sandbox" });
  let discountId: string | null = null;
  let endpointId: string | null = null;

  afterAll(async () => {
    if (discountId) await client.deleteDiscount(discountId).catch(() => {});
    if (endpointId) await client.deleteWebhookEndpoint(endpointId).catch(() => {});
  });

  it("accepts the token and lists the catalog", async () => {
    await expect(client.verifyCredentials()).resolves.toEqual({ ok: true });
    const catalog = await client.listCatalog();
    expect(Array.isArray(catalog)).toBe(true);
    for (const product of catalog) {
      expect(typeof product.id).toBe("string");
      expect(Array.isArray(product.prices)).toBe(true);
    }
  });

  it("creates, finds, disables and deletes a unique discount", async () => {
    const suffix =
      `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
    const code = `BRSBX${suffix}`;
    const created = await client.createDiscount({
      name: `br-sandbox-${suffix}`,
      type: "percentage",
      basis_points: 1000,
      duration: "once",
      code,
      metadata: { source: "betterrewards-sandbox-test" },
    });
    discountId = created.id;
    expect(created.id).toBeTruthy();
    expect(created.code).toBe(code);

    const found = await client.findActiveDiscountByCode(code);
    expect(found?.id).toBe(created.id);

    const disabled = await client.setDiscountActive(created.id, false);
    expect(disabled.ends_at).toBeTruthy();
    expect((await client.findActiveDiscountByCode(code))?.id).not.toBe(created.id);

    await client.deleteDiscount(created.id);
    discountId = null;
    expect(await client.getDiscount(created.id)).toBeNull();
  });

  it("finds a discount code by its text", async () => {
    expect.hasAssertions();
    await checkCodeLookup(createPolarPromotionCodes(client), ({ id }) => client.deleteDiscount(id));
  });

  it("creates and deletes a webhook endpoint", async () => {
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const url = `https://example.com/api/webhooks/billing/polar?e2e=${suffix}`;
    const created = await client.createWebhookEndpoint({
      url,
      events: ["order.paid", "refund.created"],
      name: `br-sandbox-${suffix}`,
    });
    endpointId = created.id;
    expect(created.id).toBeTruthy();
    expect(created.secret).toMatch(/^whsec_/);
    const listed = await client.listWebhookEndpoints();
    expect(listed.some((endpoint) => endpoint.id === created.id)).toBe(true);

    await client.deleteWebhookEndpoint(created.id);
    endpointId = null;
    const after = await client.listWebhookEndpoints();
    expect(after.some((endpoint) => endpoint.id === created.id)).toBe(false);
  });
});
