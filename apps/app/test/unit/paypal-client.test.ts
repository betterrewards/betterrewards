import { describe, expect, it } from "vitest";
import type { PayPalResolvedConfig } from "~/server/payout-providers/providers/paypal/config";
import {
  clearPayPalTokenCache,
  createPayPalPayoutClient,
} from "~/server/payout-providers/providers/paypal/client";

const config = (clientSecret: string): PayPalResolvedConfig => ({
  provider: "paypal",
  enabled: true,
  mode: "sandbox",
  source: "database",
  clientId: "pp_client_shared",
  clientSecret,
  webhookId: null,
});
const now = () => 1_000_000;

describe("PayPal OAuth token cache", () => {
  it("keys tokens by the client secret too, so the same client id with another secret cannot reuse one", async () => {
    clearPayPalTokenCache();
    try {
      const requests: string[] = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        const authorization = new Headers(init?.headers).get("authorization") ?? "";
        requests.push(authorization);
        return Response.json({ access_token: `tok_${requests.length}`, expires_in: 3600 });
      };
      const first = createPayPalPayoutClient(config("secret-a"), { fetch: fetchImpl, now });
      const second = createPayPalPayoutClient(config("secret-b"), { fetch: fetchImpl, now });
      const third = createPayPalPayoutClient(config("secret-c"), { fetch: fetchImpl, now });

      expect(await first.testConnection()).toMatchObject({ ok: true });
      expect(await second.testConnection()).toMatchObject({ ok: true });
      expect(requests).toHaveLength(2);

      // The same credentials reuse their cached token.
      expect(await first.testConnection()).toMatchObject({ ok: true });
      expect(requests).toHaveLength(2);

      // A changed secret for the same client id fetches its own token.
      expect(await third.testConnection()).toMatchObject({ ok: true });
      expect(requests).toHaveLength(3);
      expect(new Set(requests).size).toBe(3);
    } finally {
      clearPayPalTokenCache();
    }
  });
});
