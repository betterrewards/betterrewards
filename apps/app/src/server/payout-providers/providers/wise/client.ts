import { createHash, createSign, createVerify } from "node:crypto";
import { currencyExponent, formatMinorUnits } from "@betterrewards/core";
import { ServiceError } from "../../../services/errors";
import type {
  PayoutProviderClient,
  ProviderBalance,
  ProviderConnectionTestResult,
  ProviderSubmitResult,
  ProviderSyncResult,
  ResolvedPayoutInstruction,
  SubmittedPayoutRecord,
  VerifiedProviderWebhookEvent,
} from "../../types";
import type { WiseResolvedConfig } from "./config";

const WISE_BASE = {
  sandbox: "https://api.wise-sandbox.com",
  live: "https://api.wise.com",
} as const;

/**
 * Official Wise webhook signing RSA public keys (published at docs.wise.com/guides/developer/webhooks).
 * Sandbox and Live use separate keys. Can be overridden in tests via client options.
 */
export const WISE_WEBHOOK_PUBLIC_KEYS = {
  sandbox: [
    "-----BEGIN PUBLIC KEY-----",
    "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAwpb91cEYuyJNQepZAVfP",
    "ZIlPZfNUefH+n6w9SW3fykqKu938cR7WadQv87oF2VuT+fDt7kqeRziTmPSUhqPU",
    "ys/V2Q1rlfJuXbE+Gga37t7zwd0egQ+KyOEHQOpcTwKmtZ81ieGHynAQzsn1We3j",
    "wt760MsCPJ7GMT141ByQM+yW1Bx+4SG3IGjXWyqOWrcXsxAvIXkpUD/jK/L958Cg",
    "nZEgz0BSEh0QxYLITnW1lLokSx/dTianWPFEhMC9BgijempgNXHNfcVirg1lPSyg",
    "z7KqoKUN0oHqWLr2U1A+7kqrl6O2nx3CKs1bj1hToT1+p4kcMoHXA7kA+VBLUpEs",
    "VwIDAQAB",
    "-----END PUBLIC KEY-----",
  ].join("\n"),
  live: [
    "-----BEGIN PUBLIC KEY-----",
    "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvO8vXV+JksBzZAY6GhSO",
    "XdoTCfhXaaiZ+qAbtaDBiu2AGkGVpmEygFmWP4Li9m5+Ni85BhVvZOodM9epgW3F",
    "bA5Q1SexvAF1PPjX4JpMstak/QhAgl1qMSqEevL8cmUeTgcMuVWCJmlge9h7B1CS",
    "D4rtlimGZozG39rUBDg6Qt2K+P4wBfLblL0k4C4YUdLnpGYEDIth+i8XsRpFlogx",
    "CAFyH9+knYsDbR43UJ9shtc42Ybd40Afihj8KnYKXzchyQ42aC8aZ/h5hyZ28yVy",
    "Oj3Vos0VdBIs/gAyJ/4yyQFCXYte64I7ssrlbGRaco4nKF3HmaNhxwyKyJafz19e",
    "HwIDAQAB",
    "-----END PUBLIC KEY-----",
  ].join("\n"),
} as const;

/**
 * Wise creates transfers for any business, but takes payment for them over the API only for
 * businesses in some countries. Everyone else pays the created transfer in Wise.
 * https://docs.wise.com/guides/product/send-money/use-cases/payouts-smbs
 */
export const WISE_PAY_BY_HAND =
  "Not paid yet: the transfer is created in Wise, but Wise did not accept payment for it through the API. Log in to Wise and pay it there; this payout then updates on its own. Wise accepts API payments only from business accounts in the US, Canada, Australia, New Zealand, Singapore and Malaysia.";
const WISE_ADD_SCA_KEY =
  "If yours is one of them, generate an RSA SCA key in Payout channels and upload its public key to Wise.";

const WISE_UUID_NAMESPACE = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function str(record: Record<string, unknown>, key: string): string | undefined {
  const v = record[key];
  return typeof v === "string" ? v : undefined;
}

function num(record: Record<string, unknown>, key: string): number | undefined {
  const v = record[key];
  return typeof v === "number" ? v : undefined;
}

/** Deterministic RFC 4122 UUIDv5 from a payoutId so Wise rejects duplicate transfer creations. */
export function payoutIdToWiseUuid(payoutId: string): string {
  const hash = createHash("sha1")
    .update(WISE_UUID_NAMESPACE)
    .update(`betterrewards:wise:payout:${payoutId}`, "utf8")
    .digest();
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Signs Wise's `x-2fa-approval` one-time token with the owner's RSA private key (SHA256withRSA). */
export function signWiseScaToken(privateKeyPem: string, oneTimeToken: string): string {
  const signer = createSign("RSA-SHA256");
  signer.update(oneTimeToken, "utf8");
  signer.end();
  return signer.sign(privateKeyPem, "base64");
}

/** Verifies Wise's `X-Signature-SHA256` webhook header against the raw request body. */
export function verifyWiseWebhookSignature(
  publicKeyPem: string,
  rawBody: string,
  signatureBase64: string,
): boolean {
  try {
    const verifier = createVerify("RSA-SHA256");
    verifier.update(rawBody, "utf8");
    verifier.end();
    return verifier.verify(publicKeyPem, signatureBase64, "base64");
  } catch {
    return false;
  }
}

function mapWiseTransferState(
  rawState: string | undefined,
  transferId: string | null,
): ProviderSyncResult {
  const state = (rawState ?? "processing").toLowerCase();
  if (state === "outgoing_payment_sent") {
    return {
      status: "paid",
      reference: transferId ? `wise:${transferId}` : null,
      providerPayoutId: transferId,
      providerStatus: state,
    };
  }
  if (
    state === "cancelled" ||
    state === "funds_refunded" ||
    state === "bounced_back" ||
    state === "charged_back"
  ) {
    return {
      status: "failed",
      error: `Wise transfer ${state.replace(/_/g, " ")}`,
      providerPayoutId: transferId,
      providerStatus: state,
    };
  }
  return {
    status: "submitted",
    providerPayoutId: transferId,
    providerStatus: state,
  };
}

function parseWiseError(status: number, body: unknown): string {
  const record = asRecord(body);
  const errors = Array.isArray(record.errors) ? record.errors : [];
  const first = asRecord(errors[0]);
  const firstMsg = str(first, "message");
  if (firstMsg) {
    const path = str(first, "path");
    return path ? `${path}: ${firstMsg}` : firstMsg;
  }
  const msg = str(record, "message") ?? str(record, "error");
  if (msg) return msg;
  return `Wise API returned HTTP ${status}`;
}

function wiseRecipientPayload(
  profileId: number,
  item: ResolvedPayoutInstruction,
): { targetCurrency: string; body: Record<string, unknown> } {
  const payoutCurrency = item.currency.toUpperCase();
  const holder = item.legalName?.trim() || item.partnerName.trim() || item.partnerEmail;

  if (item.payeeMethod === "wise") {
    return {
      targetCurrency: payoutCurrency,
      body: {
        profile: profileId,
        currency: payoutCurrency,
        type: "email",
        accountHolderName: holder,
        details: { email: item.payeeDetails.trim() },
      },
    };
  }

  if (item.payeeMethod === "alipay") {
    const alipay = item.structured;
    if (!alipay || alipay.kind !== "alipay") {
      throw new ServiceError(
        "missing_structured_details",
        "Partner must save structured Alipay details (Pinyin name, Alipay ID, and address)",
        400,
      );
    }
    if (!alipay.city?.trim() || !alipay.firstLine?.trim() || !alipay.postCode?.trim()) {
      throw new ServiceError(
        "missing_structured_details",
        "Wise needs the partner's address for Alipay: ask them to add street, city and postal code",
        400,
      );
    }
    return {
      targetCurrency: "CNY",
      body: {
        profile: profileId,
        currency: "CNY",
        type: "chinese_alipay",
        accountHolderName: alipay.legalNamePinyin,
        details: {
          legalType: "PRIVATE",
          accountNumber: alipay.alipayId,
          address: {
            country: "CN",
            city: alipay.city,
            firstLine: alipay.firstLine,
            postCode: alipay.postCode,
          },
        },
      },
    };
  }

  if (item.payeeMethod === "bank_transfer") {
    const bank = item.structured;
    if (!bank || bank.kind !== "bank_transfer") {
      throw new ServiceError(
        "missing_structured_details",
        "Partner must update bank transfer details using the structured bank form for Wise API payouts",
        400,
      );
    }
    switch (bank.currency) {
      case "USD":
        return {
          targetCurrency: "USD",
          body: {
            profile: profileId,
            currency: "USD",
            type: "aba",
            accountHolderName: bank.accountHolderName,
            details: {
              legalType: "PRIVATE",
              abartn: bank.routingNumber,
              accountNumber: bank.accountNumber,
              accountType: bank.accountType,
              address: {
                country: bank.country,
                state: bank.state,
                city: bank.city,
                firstLine: bank.firstLine,
                postCode: bank.postCode,
              },
            },
          },
        };
      case "EUR":
        return {
          targetCurrency: "EUR",
          body: {
            profile: profileId,
            currency: "EUR",
            type: "iban",
            accountHolderName: bank.accountHolderName,
            details: {
              legalType: "PRIVATE",
              iban: bank.iban,
            },
          },
        };
      case "GBP":
        return {
          targetCurrency: "GBP",
          body: {
            profile: profileId,
            currency: "GBP",
            type: "sort_code",
            accountHolderName: bank.accountHolderName,
            details: {
              legalType: "PRIVATE",
              sortCode: bank.sortCode,
              accountNumber: bank.accountNumber,
            },
          },
        };
      case "AUD":
        return {
          targetCurrency: "AUD",
          body: {
            profile: profileId,
            currency: "AUD",
            type: "australian",
            accountHolderName: bank.accountHolderName,
            details: {
              legalType: "PRIVATE",
              bsbCode: bank.bsbCode,
              accountNumber: bank.accountNumber,
            },
          },
        };
      case "CAD":
        return {
          targetCurrency: "CAD",
          body: {
            profile: profileId,
            currency: "CAD",
            type: "canadian",
            accountHolderName: bank.accountHolderName,
            details: {
              legalType: "PRIVATE",
              institutionNumber: bank.institutionNumber,
              transitNumber: bank.transitNumber,
              accountNumber: bank.accountNumber,
              accountType: bank.accountType,
            },
          },
        };
      case "CNY":
        return {
          targetCurrency: "CNY",
          body: {
            profile: profileId,
            currency: "CNY",
            type: "chinese_local_business",
            accountHolderName: bank.accountHolderName,
            details: {
              legalType: "BUSINESS",
              swiftCode: bank.bic,
              accountNumber: bank.accountNumber,
              address: {
                country: "CN",
                city: bank.city,
                firstLine: bank.firstLine,
                postCode: bank.postCode,
              },
            },
          },
        };
      case "OTHER": {
        const targetCurrency = bank.targetCurrency || payoutCurrency;
        return {
          targetCurrency,
          body: {
            profile: profileId,
            currency: targetCurrency,
            type: "swift_code",
            accountHolderName: bank.accountHolderName,
            details: {
              legalType: "PRIVATE",
              swiftCode: bank.bic,
              accountNumber: bank.accountNumber,
              ...(bank.country ? { address: { country: bank.country } } : {}),
            },
          },
        };
      }
    }
  }

  throw new ServiceError(
    "unsupported_method",
    `Wise cannot pay out method "${item.payeeMethod}"`,
    400,
  );
}

export function createWisePayoutClient(
  config: WiseResolvedConfig,
  deps: { fetch?: typeof fetch; webhookPublicKeyPem?: string } = {},
): PayoutProviderClient {
  const fetchFn = deps.fetch ?? fetch;
  const baseUrl = WISE_BASE[config.mode];
  const webhookPubKey = deps.webhookPublicKeyPem ?? WISE_WEBHOOK_PUBLIC_KEYS[config.mode];

  function requireToken(): string {
    if (!config.apiToken) {
      throw new ServiceError("provider_not_configured", "Wise API token is not configured", 400);
    }
    return config.apiToken;
  }

  function requireProfileId(): number {
    if (!config.profileId || !/^\d+$/.test(config.profileId)) {
      throw new ServiceError(
        "provider_not_configured",
        "Wise numeric Business Profile ID is required",
        400,
      );
    }
    return Number(config.profileId);
  }

  async function requestJson(
    path: string,
    init: { method: "GET" | "POST"; body?: unknown; extraHeaders?: Record<string, string> },
  ): Promise<{ ok: boolean; status: number; headers: Headers; data: unknown }> {
    const token = requireToken();
    const response = await fetchFn(`${baseUrl}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...init.extraHeaders,
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const data: unknown = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, headers: response.headers, data };
  }

  async function fundTransferWithSca(
    profileId: number,
    transferId: string,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    const path = `/v3/profiles/${profileId}/transfers/${encodeURIComponent(transferId)}/payments`;
    const first = await requestJson(path, { method: "POST", body: { type: "BALANCE" } });

    if (first.status !== 403) {
      return { ok: first.ok, status: first.status, data: asRecord(first.data) };
    }

    // Wise returns HTTP 403 with `x-2fa-approval: <OTT>` and `x-2fa-approval-result: REJECTED`
    // on the initial un-signed funding call. Sign the OTT with our RSA private key and retry once.
    const ott = first.headers.get("x-2fa-approval");
    if (!ott) {
      return { ok: false, status: 403, data: { errorMessage: WISE_PAY_BY_HAND } };
    }

    if (!config.scaPrivateKeyPem) {
      return {
        ok: false,
        status: 403,
        data: {
          errorMessage: `${WISE_PAY_BY_HAND} ${WISE_ADD_SCA_KEY}`,
        },
      };
    }

    const signature = signWiseScaToken(config.scaPrivateKeyPem, ott);
    const second = await requestJson(path, {
      method: "POST",
      body: { type: "BALANCE" },
      extraHeaders: {
        "x-2fa-approval": ott,
        "X-Signature": signature,
      },
    });
    if (second.status === 403) {
      return { ok: false, status: 403, data: { errorMessage: WISE_PAY_BY_HAND } };
    }
    return { ok: second.ok, status: second.status, data: asRecord(second.data) };
  }

  return {
    name: "wise",

    async testConnection(): Promise<ProviderConnectionTestResult> {
      try {
        const profilesRes = await requestJson("/v2/profiles", { method: "GET" });
        if (!profilesRes.ok || !Array.isArray(profilesRes.data)) {
          return {
            ok: false,
            mode: config.mode,
            message: parseWiseError(profilesRes.status, profilesRes.data),
          };
        }
        const profiles = profilesRes.data.map((raw) => {
          const p = asRecord(raw);
          const details = asRecord(p.details);
          const idNum = num(p, "id");
          const id = idNum !== undefined ? String(idNum) : (str(p, "id") ?? "");
          const name =
            str(p, "businessName") ||
            str(p, "fullName") ||
            str(details, "name") ||
            [
              str(p, "firstName") ?? str(details, "firstName"),
              str(p, "lastName") ?? str(details, "lastName"),
            ]
              .filter(Boolean)
              .join(" ") ||
            `Profile ${id}`;
          return { id, type: str(p, "type") ?? "UNKNOWN", name };
        });

        let balances: ProviderBalance[] | undefined;
        if (config.profileId && /^\d+$/.test(config.profileId)) {
          const balRes = await requestJson(
            `/v4/profiles/${config.profileId}/balances?types=STANDARD`,
            { method: "GET" },
          );
          if (balRes.ok && Array.isArray(balRes.data)) {
            balances = [];
            for (const raw of balRes.data) {
              const row = asRecord(raw);
              const amt = asRecord(row.amount);
              const val = num(amt, "value");
              const cur = (str(amt, "currency") ?? str(row, "currency") ?? "").toLowerCase();
              if (val === undefined || !cur) continue;
              const digits = currencyExponent(cur);
              balances.push({ currency: cur, amountMinor: Math.round(val * 10 ** digits) });
            }
          }
        }
        return {
          ok: true,
          mode: config.mode,
          message: `Connected to Wise (${config.mode})`,
          profiles,
          balances,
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
      const profileId = requireProfileId();
      const results: ProviderSubmitResult[] = [];

      for (const item of items) {
        let recipientSpec: { targetCurrency: string; body: Record<string, unknown> };
        try {
          recipientSpec = wiseRecipientPayload(profileId, item);
        } catch (error) {
          results.push({
            payoutId: item.payoutId,
            outcome: "rejected",
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }

        const payoutCurrency = item.currency.toUpperCase();
        const sourceCurrency = config.sourceCurrency || payoutCurrency;
        const targetCurrency = recipientSpec.targetCurrency;
        const amountMajor = Number(formatMinorUnits(item.amount, item.currency));

        // 1. Quote: omit `payOut` so Wise picks the right recipient rail; balance funding happens at step 4.
        let quoteId: string;
        try {
          const quoteBody =
            targetCurrency === payoutCurrency
              ? { sourceCurrency, targetCurrency, targetAmount: amountMajor }
              : { sourceCurrency: payoutCurrency, targetCurrency, sourceAmount: amountMajor };
          const quoteRes = await requestJson(`/v3/profiles/${profileId}/quotes`, {
            method: "POST",
            body: quoteBody,
          });
          const qid = str(asRecord(quoteRes.data), "id");
          if (!quoteRes.ok || !qid) {
            const error = parseWiseError(quoteRes.status, quoteRes.data);
            results.push({
              payoutId: item.payoutId,
              outcome:
                quoteRes.status >= 400 && quoteRes.status < 500 && quoteRes.status !== 429
                  ? "rejected"
                  : "uncertain",
              error,
            });
            continue;
          }
          quoteId = qid;
        } catch (error) {
          results.push({
            payoutId: item.payoutId,
            outcome: "uncertain",
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }

        // 2. Recipient account
        let recipientId: number;
        try {
          const recRes = await requestJson("/v1/accounts", {
            method: "POST",
            body: recipientSpec.body,
          });
          const rid = num(asRecord(recRes.data), "id");
          if (!recRes.ok || rid === undefined) {
            const error = parseWiseError(recRes.status, recRes.data);
            results.push({
              payoutId: item.payoutId,
              outcome:
                recRes.status >= 400 && recRes.status < 500 && recRes.status !== 429
                  ? "rejected"
                  : "uncertain",
              error,
            });
            continue;
          }
          recipientId = rid;
        } catch (error) {
          results.push({
            payoutId: item.payoutId,
            outcome: "uncertain",
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }

        // 3. Create transfer (deterministic UUIDv5 prevents duplicates on retry)
        //    Reference must match Wise's `^[a-zA-Z0-9- ]*$` (no underscores).
        let transferId: string;
        let transferStatus: string;
        try {
          const reference = `${item.businessName || item.programName} ${item.payoutId}`
            .replace(/_/g, "-")
            .replace(/[^a-zA-Z0-9 -]/g, "")
            .trim()
            .slice(0, 35);
          const transferDetails: Record<string, string> = { reference };
          if (targetCurrency === "CNY") {
            transferDetails.transferPurpose = "SERVICES";
          }
          const txRes = await requestJson("/v1/transfers", {
            method: "POST",
            body: {
              targetAccount: recipientId,
              quoteUuid: quoteId,
              customerTransactionId: payoutIdToWiseUuid(item.payoutId),
              details: transferDetails,
            },
          });
          const txData = asRecord(txRes.data);
          const tid = num(txData, "id");
          if (!txRes.ok || tid === undefined) {
            const error = parseWiseError(txRes.status, txRes.data);
            results.push({
              payoutId: item.payoutId,
              outcome:
                txRes.status >= 400 && txRes.status < 500 && txRes.status !== 429
                  ? "rejected"
                  : "uncertain",
              error,
            });
            continue;
          }
          transferId = String(tid);
          transferStatus = str(txData, "status") ?? "incoming_payment_waiting";
        } catch (error) {
          results.push({
            payoutId: item.payoutId,
            outcome: "uncertain",
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }

        // 4. Fund from Wise balance (with automatic RSA SCA signature retry)
        try {
          const fundRes = await fundTransferWithSca(profileId, transferId);
          const fundStatus = str(fundRes.data, "status");
          if (fundRes.ok && fundStatus !== "REJECTED") {
            results.push({
              payoutId: item.payoutId,
              outcome: "submitted",
              providerPayoutId: transferId,
              providerBatchId: null,
              providerStatus: fundStatus === "COMPLETED" ? "processing" : transferStatus,
            });
          } else {
            const error =
              str(fundRes.data, "errorMessage") ||
              str(fundRes.data, "errorCode") ||
              parseWiseError(fundRes.status, fundRes.data);
            results.push({
              payoutId: item.payoutId,
              outcome: "uncertain",
              providerPayoutId: transferId,
              providerBatchId: null,
              providerStatus: transferStatus,
              error,
            });
          }
        } catch (error) {
          results.push({
            payoutId: item.payoutId,
            outcome: "uncertain",
            providerPayoutId: transferId,
            providerBatchId: null,
            providerStatus: transferStatus,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      return results;
    },

    async syncPayout(record: SubmittedPayoutRecord): Promise<ProviderSyncResult> {
      if (!record.providerPayoutId) {
        return {
          status: "submitted",
          providerPayoutId: null,
          providerStatus: record.providerStatus,
        };
      }
      const res = await requestJson(
        `/v1/transfers/${encodeURIComponent(record.providerPayoutId)}`,
        { method: "GET" },
      );
      if (!res.ok) {
        throw new Error(parseWiseError(res.status, res.data));
      }
      const body = asRecord(res.data);
      const id = num(body, "id");
      return mapWiseTransferState(
        str(body, "status"),
        id !== undefined ? String(id) : record.providerPayoutId,
      );
    },

    async verifyWebhook(request: Request, rawBody: string): Promise<VerifiedProviderWebhookEvent> {
      const signature = request.headers.get("x-signature-sha256");
      if (!signature) {
        throw new ServiceError("invalid_signature", "Missing Wise X-Signature-SHA256 header", 401);
      }
      if (!verifyWiseWebhookSignature(webhookPubKey, rawBody, signature)) {
        throw new ServiceError(
          "invalid_signature",
          "Wise webhook signature verification failed",
          401,
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw new ServiceError("invalid_payload", "Invalid JSON webhook payload", 400);
      }
      const payload = asRecord(parsed);

      const deliveryId =
        request.headers.get("x-delivery-id") ??
        createHash("sha256").update(rawBody).digest("hex").slice(0, 32);
      const eventType = str(payload, "event_type") ?? "";
      const data = asRecord(payload.data);
      const resource = asRecord(data.resource);
      const rawId = resource.id;
      const transferId =
        typeof rawId === "number" || typeof rawId === "string" ? String(rawId) : null;

      if (eventType !== "transfers#state-change" || !transferId) {
        return {
          eventId: `wise:${deliveryId}`,
          eventType,
          payoutId: null,
          providerPayoutId: transferId,
          transition: { kind: "ignore" },
          rawPayload: payload,
        };
      }

      const mapped = mapWiseTransferState(str(data, "current_state"), transferId);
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
                providerStatus: mapped.providerStatus ?? "processing",
              } as const);

      return {
        eventId: `wise:${deliveryId}`,
        eventType,
        payoutId: null,
        providerPayoutId: transferId,
        transition,
        rawPayload: payload,
      };
    },
  };
}
