import { createHash } from "node:crypto";
import { formatMinorUnits } from "@betterrewards/core";
import { LruMap } from "../../../lru";
import { ServiceError } from "../../../services/errors";
import type {
  PayoutProviderClient,
  ProviderConnectionTestResult,
  ProviderSubmitResult,
  ProviderSyncResult,
  ResolvedPayoutInstruction,
  SubmittedPayoutRecord,
  VerifiedProviderWebhookEvent,
} from "../../types";
import type { PayPalResolvedConfig } from "./config";
import { paypalRecipient } from "./csv";

const PAYPAL_BASE = {
  sandbox: "https://api-m.sandbox.paypal.com",
  live: "https://api-m.paypal.com",
} as const;

const MAX_ITEMS_PER_BATCH = 500;

type CachedToken = { token: string; expiresAt: number };
// One token per set of credentials; bounded, as credentials change over time.
const TOKEN_CACHE_LIMIT = 64;
const tokenCache = new LruMap<string, CachedToken>(TOKEN_CACHE_LIMIT);

/** Clears the in-memory OAuth token cache (useful in tests). */
export function clearPayPalTokenCache(): void {
  tokenCache.clear();
}

/** Formats minor units to a dot-decimal string expected by the PayPal REST API. */
export function formatApiDecimal(amountMinor: number, currency: string): string {
  return formatMinorUnits(amountMinor, currency);
}

/** PayPal sender_batch_id must be unique and reasonably short (<= 63 chars, safe ASCII). */
function deterministicSenderBatchId(
  batchId: string,
  currency: string,
  payoutIds: string[],
): string {
  const digest = createHash("sha256")
    .update(payoutIds.toSorted((a, b) => a.localeCompare(b)).join(","))
    .digest("hex")
    .slice(0, 12);
  return `br_${batchId}_${currency.toLowerCase()}_${digest}`.slice(0, 63);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function str(record: Record<string, unknown>, key: string): string | undefined {
  const v = record[key];
  return typeof v === "string" ? v : undefined;
}

function parsePayPalError(status: number, body: unknown): string {
  const err = asRecord(body);
  const details = Array.isArray(err.details) ? err.details : [];
  const first = asRecord(details[0]);
  const issue = str(first, "issue");
  const description = str(first, "description");
  if (issue || description) {
    return [issue, description].filter(Boolean).join(": ");
  }
  const message = str(err, "message");
  const name = str(err, "name");
  if (message) return name ? `${name}: ${message}` : message;
  return `PayPal API returned HTTP ${status}`;
}

function mapPayPalItemStatus(
  rawStatus: string | undefined,
  opts: { reference: string | null; error: string | null; providerPayoutId: string | null },
): ProviderSyncResult {
  const status = (rawStatus ?? "PENDING").toUpperCase();
  if (status === "SUCCESS") {
    return {
      status: "paid",
      reference: opts.reference ?? opts.providerPayoutId,
      providerPayoutId: opts.providerPayoutId,
      providerStatus: status,
    };
  }
  if (
    status === "FAILED" ||
    status === "DENIED" ||
    status === "RETURNED" ||
    status === "REFUNDED" ||
    status === "CANCELED"
  ) {
    return {
      status: "failed",
      error: opts.error || `PayPal payout ${status.toLowerCase()}`,
      providerPayoutId: opts.providerPayoutId,
      providerStatus: status,
    };
  }
  return {
    status: "submitted",
    providerPayoutId: opts.providerPayoutId,
    providerStatus: status,
  };
}

export function createPayPalPayoutClient(
  config: PayPalResolvedConfig,
  deps: { fetch?: typeof fetch; now?: () => number } = {},
): PayoutProviderClient {
  const fetchFn = deps.fetch ?? fetch;
  const nowFn = deps.now ?? Date.now;
  const baseUrl = PAYPAL_BASE[config.mode];

  async function accessToken(): Promise<string> {
    if (!config.clientId || !config.clientSecret) {
      throw new ServiceError(
        "provider_not_configured",
        "PayPal credentials are not configured",
        400,
      );
    }
    // The client secret is part of the credentials: a different secret with the same client id
    // must not reuse (or read) another token.
    const secretDigest = createHash("sha256").update(config.clientSecret).digest("hex");
    const cacheKey = `${config.mode}:${config.clientId}:${secretDigest}`;
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAt > nowFn() + 60_000) {
      return cached.token;
    }
    const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
    const response = await fetchFn(`${baseUrl}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: "grant_type=client_credentials",
    });
    const raw: unknown = await response.json().catch(() => ({}));
    const body = asRecord(raw);
    const token = str(body, "access_token");
    if (!response.ok || !token) {
      throw new ServiceError(
        "paypal_auth_failed",
        str(body, "error_description") ||
          str(body, "error") ||
          `PayPal OAuth failed (${response.status})`,
        502,
      );
    }
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 300;
    tokenCache.set(cacheKey, { token, expiresAt: nowFn() + expiresIn * 1000 });
    return token;
  }

  async function requestJson(
    path: string,
    init: { method: "GET" | "POST"; body?: unknown },
  ): Promise<{ ok: boolean; status: number; data: unknown }> {
    const token = await accessToken();
    const response = await fetchFn(`${baseUrl}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const data: unknown = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  }

  return {
    name: "paypal",

    async testConnection(): Promise<ProviderConnectionTestResult> {
      try {
        await accessToken();
        return {
          ok: true,
          mode: config.mode,
          message: `Connected to PayPal (${config.mode})`,
        };
      } catch (error) {
        return {
          ok: false,
          mode: config.mode,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async submitPayouts(
      items: readonly ResolvedPayoutInstruction[],
    ): Promise<ProviderSubmitResult[]> {
      if (items.length === 0) return [];
      const results: ProviderSubmitResult[] = [];

      // Group by currency so each PayPal batch is homogeneous, chunked at 500 items.
      const byCurrency = new Map<string, ResolvedPayoutInstruction[]>();
      for (const item of items) {
        const key = item.currency.toLowerCase();
        const group = byCurrency.get(key) ?? [];
        group.push(item);
        byCurrency.set(key, group);
      }

      for (const [currency, group] of byCurrency) {
        for (let offset = 0; offset < group.length; offset += MAX_ITEMS_PER_BATCH) {
          const chunk = group.slice(offset, offset + MAX_ITEMS_PER_BATCH);
          const valid: {
            item: ResolvedPayoutInstruction;
            receiver: string;
            type: "EMAIL" | "PAYPAL_ID";
          }[] = [];
          for (const item of chunk) {
            const receiver = paypalRecipient(item.payeeDetails);
            if (!receiver) {
              results.push({
                payoutId: item.payoutId,
                outcome: "rejected",
                error: "Invalid PayPal email or Payer ID",
              });
              continue;
            }
            valid.push({
              item,
              receiver,
              type: receiver.includes("@") ? "EMAIL" : "PAYPAL_ID",
            });
          }
          const firstValid = valid[0];
          if (!firstValid) continue;

          const first = firstValid.item;
          const senderBatchId = deterministicSenderBatchId(
            first.batchId,
            currency,
            valid.map((v) => v.item.payoutId),
          );
          const payload = {
            sender_batch_header: {
              sender_batch_id: senderBatchId,
              email_subject: `You have a payout from ${first.businessName || first.programName}`,
              email_message: "Thank you for being a partner!",
            },
            items: valid.map(({ item, receiver, type }) => ({
              recipient_type: type,
              amount: {
                value: formatApiDecimal(item.amount, item.currency),
                currency: item.currency.toUpperCase(),
              },
              note: `${item.businessName || item.programName} partner commissions (${item.programName})`,
              sender_item_id: item.payoutId,
              receiver,
            })),
          };

          try {
            const res = await requestJson("/v1/payments/payouts", {
              method: "POST",
              body: payload,
            });
            const header = asRecord(asRecord(res.data).batch_header);
            const providerBatchId = str(header, "payout_batch_id");

            if (res.ok && providerBatchId) {
              const batchStatus = str(header, "batch_status") ?? "PENDING";
              for (const { item } of valid) {
                results.push({
                  payoutId: item.payoutId,
                  outcome: "submitted",
                  providerPayoutId: null,
                  providerBatchId,
                  providerStatus: batchStatus,
                });
              }
            } else if (
              res.status >= 400 &&
              res.status < 500 &&
              res.status !== 408 &&
              res.status !== 429
            ) {
              const error = parsePayPalError(res.status, res.data);
              for (const { item } of valid) {
                results.push({ payoutId: item.payoutId, outcome: "rejected", error });
              }
            } else {
              const error = parsePayPalError(res.status, res.data);
              for (const { item } of valid) {
                results.push({ payoutId: item.payoutId, outcome: "uncertain", error });
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            for (const { item } of valid) {
              results.push({ payoutId: item.payoutId, outcome: "uncertain", error: message });
            }
          }
        }
      }

      return results;
    },

    async syncPayout(record: SubmittedPayoutRecord): Promise<ProviderSyncResult> {
      if (record.providerPayoutId) {
        const res = await requestJson(
          `/v1/payments/payouts-item/${encodeURIComponent(record.providerPayoutId)}`,
          { method: "GET" },
        );
        if (!res.ok) {
          throw new Error(parsePayPalError(res.status, res.data));
        }
        const body = asRecord(res.data);
        const errors = asRecord(body.errors);
        return mapPayPalItemStatus(str(body, "transaction_status"), {
          reference: str(body, "transaction_id") ?? null,
          error: str(errors, "message") ?? str(errors, "name") ?? null,
          providerPayoutId: str(body, "payout_item_id") ?? record.providerPayoutId,
        });
      }

      if (record.providerBatchId) {
        const res = await requestJson(
          `/v1/payments/payouts/${encodeURIComponent(record.providerBatchId)}`,
          { method: "GET" },
        );
        if (!res.ok) {
          throw new Error(parsePayPalError(res.status, res.data));
        }
        const body = asRecord(res.data);
        const batchHeader = asRecord(body.batch_header);
        const rawItems = Array.isArray(body.items) ? body.items : [];
        const match = rawItems
          .map(asRecord)
          .find((item) => str(asRecord(item.payout_item), "sender_item_id") === record.payoutId);
        if (!match) {
          return {
            status: "submitted",
            providerPayoutId: null,
            providerStatus: str(batchHeader, "batch_status") ?? record.providerStatus,
          };
        }
        const errors = asRecord(match.errors);
        return mapPayPalItemStatus(str(match, "transaction_status"), {
          reference: str(match, "transaction_id") ?? null,
          error: str(errors, "message") ?? str(errors, "name") ?? null,
          providerPayoutId: str(match, "payout_item_id") ?? null,
        });
      }

      return {
        status: "submitted",
        providerPayoutId: null,
        providerStatus: record.providerStatus,
      };
    },

    async verifyWebhook(request: Request, rawBody: string): Promise<VerifiedProviderWebhookEvent> {
      if (!config.webhookId) {
        throw new ServiceError(
          "webhook_not_configured",
          "PayPal webhook ID is not configured",
          400,
        );
      }
      const transmissionId = request.headers.get("paypal-transmission-id");
      const transmissionTime = request.headers.get("paypal-transmission-time");
      const certUrl = request.headers.get("paypal-cert-url");
      const authAlgo = request.headers.get("paypal-auth-algo");
      const transmissionSig = request.headers.get("paypal-transmission-sig");
      if (!transmissionId || !transmissionTime || !certUrl || !authAlgo || !transmissionSig) {
        throw new ServiceError(
          "invalid_signature",
          "Missing PayPal webhook signature headers",
          401,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw new ServiceError("invalid_payload", "Invalid JSON webhook payload", 400);
      }
      const webhookEvent = asRecord(parsed);

      const verifyRes = await requestJson("/v1/notifications/verify-webhook-signature", {
        method: "POST",
        body: {
          transmission_id: transmissionId,
          transmission_time: transmissionTime,
          cert_url: certUrl,
          auth_algo: authAlgo,
          transmission_sig: transmissionSig,
          webhook_id: config.webhookId,
          webhook_event: webhookEvent,
        },
      });
      if (!verifyRes.ok || str(asRecord(verifyRes.data), "verification_status") !== "SUCCESS") {
        throw new ServiceError(
          "invalid_signature",
          "PayPal webhook signature verification failed",
          401,
        );
      }

      const eventId = str(webhookEvent, "id") ?? transmissionId;
      const eventType = str(webhookEvent, "event_type") ?? "";
      const resource = asRecord(webhookEvent.resource);
      const payoutItem = asRecord(resource.payout_item);
      const errors = asRecord(resource.errors);

      const payoutId = str(payoutItem, "sender_item_id") ?? null;
      const providerPayoutId = str(resource, "payout_item_id") ?? null;

      if (!eventType.startsWith("PAYMENT.PAYOUTS-ITEM.")) {
        return {
          eventId: `paypal:${eventId}`,
          eventType,
          payoutId,
          providerPayoutId,
          transition: { kind: "ignore" },
          rawPayload: webhookEvent,
        };
      }

      const mapped = mapPayPalItemStatus(
        str(resource, "transaction_status") ?? eventType.replace("PAYMENT.PAYOUTS-ITEM.", ""),
        {
          reference: str(resource, "transaction_id") ?? null,
          error: str(errors, "message") ?? str(errors, "name") ?? null,
          providerPayoutId,
        },
      );
      const transition =
        mapped.status === "paid"
          ? ({
              kind: "paid",
              reference: mapped.reference,
              providerStatus: mapped.providerStatus,
            } as const)
          : mapped.status === "failed"
            ? ({
                kind: "failed",
                error: mapped.error,
                providerStatus: mapped.providerStatus,
              } as const)
            : ({
                kind: "submitted",
                providerStatus: mapped.providerStatus ?? "PENDING",
              } as const);

      return {
        eventId: `paypal:${eventId}`,
        eventType,
        payoutId,
        providerPayoutId,
        transition,
        rawPayload: webhookEvent,
      };
    },
  };
}
