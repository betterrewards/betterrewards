import { WAFFO_REQUIRED_EVENTS } from "../../plugins/billing/waffo/src/index";
import { describe, expect, it } from "vitest";
import {
  createWaffoClient,
  type WaffoClient,
} from "../../apps/app/src/server/billing/providers/waffo/client";
import { createWaffoPromotionCodes } from "../../apps/app/src/server/billing/providers/waffo/promotion-codes";
import { checkCodeLookup } from "./code-lookup";

// Real Waffo Pancake test-environment regression test. Skips when no test key is configured.
// Every run leaves one coupon with a turned-off code behind: Waffo cannot delete coupons.
const merchantId = process.env.WAFFO_SANDBOX_MERCHANT_ID?.trim() ?? "";
const privateKey = process.env.WAFFO_SANDBOX_PRIVATE_KEY?.trim() ?? "";

const connect = (storeId: string) =>
  createWaffoClient({ merchantId, privateKey, storeId, mode: "sandbox" });
// An id Waffo cannot decode is refused; one it can is only missing.
const UNKNOWN = "5Vi9EQF3m3tCrDKo4dfhKG";
const RUN = Date.now().toString(36);

describe.skipIf(!merchantId || !privateKey)("waffo pancake sandbox", () => {
  let client: WaffoClient;

  it("accepts the test key, tells its environment and finds the store", async () => {
    const { stores, environment } = await connect("").account();
    expect(environment).toBe("test");
    expect(stores.length).toBeGreaterThan(0);
    client = connect(process.env.WAFFO_SANDBOX_STORE_ID?.trim() || (stores[0]?.id ?? ""));
  });

  it("lists the product catalog", async () => {
    for (const product of await client.listCatalog()) {
      expect(product.id).toMatch(/^PROD_/);
      for (const price of product.prices) expect(price.unitAmount).toBeGreaterThan(0);
    }
  });

  it("answers null for a payment or subscription it does not have", async () => {
    await expect(client.getPayment(`PAY_${UNKNOWN}`)).resolves.toBeNull();
    await expect(client.getSubscription(`ORD_${UNKNOWN}`)).resolves.toBeNull();
  });

  it("creates, finds, turns off and recreates a promotion code", async () => {
    const issuer = createWaffoPromotionCodes(client);
    const made: { id: string; couponId: string }[] = [];
    await checkCodeLookup(issuer, async (code) => made.push(code));
    const [{ id, couponId } = { id: "", couponId: "" }] = made;
    expect(await issuer.promotionCodeActive(id)).toBe(false);
    const code = (await issuer.retrievePromotionCode(id))?.code ?? "";
    const again = await issuer.setPromotionCodeActive(id, true, { code, couponId, metadata: {} });
    const newId = again?.id ?? "";
    expect(newId).not.toBe(id);
    expect(await issuer.promotionCodeActive(newId)).toBe(true);
    await issuer.setPromotionCodeActive(newId, false);
  });

  it("creates, updates and removes a webhook", async () => {
    const url = `https://example.com/betterrewards-waffo-sandbox/${RUN}`;
    const id = await client.createWebhook({ url, events: ["order.completed"] });
    try {
      await client.updateWebhook(id, { url, events: WAFFO_REQUIRED_EVENTS });
      const found = (await client.listWebhooks()).find((webhook) => webhook.id === id);
      expect(found).toMatchObject({ url, channel: "http", testMode: true });
      expect(found?.events?.toSorted()).toEqual([...WAFFO_REQUIRED_EVENTS].toSorted());
    } finally {
      await client.deleteWebhook(id);
    }
    expect((await client.listWebhooks()).some((webhook) => webhook.id === id)).toBe(false);
  });
});
