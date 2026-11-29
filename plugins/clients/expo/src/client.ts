import { getNativeModule, type BetterRewardsNativeModule } from "./native";
import {
  isClickId,
  readStoredAttribution,
  resolveStorage,
  writeStoredAttribution,
} from "./storage";
import type {
  ApplePromotionalOfferSignature,
  AttributionModel,
  BetterRewardsExpoOptions,
  LinkingLike,
  MobilePlatform,
  MobilePurchaseReportInput,
  MobilePurchaseReportResult,
  PurchaseAttribution,
  Referral,
} from "./types";

const VIA_PARAM = "via";
const CLICK_PARAM = "betterrewards_referral";
const CLICK_DAYS_PARAM = "br_days";
const FIRST_CLICK_PARAM = "br_first";
const DEFAULT_COOKIE_DAYS = 90;
const MAX_COOKIE_DAYS = 365;
const DEFAULT_TIMEOUT_MS = 4_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isReferral = (value: unknown): value is Referral =>
  isRecord(value) && isRecord(value.partner) && typeof value.partner.name === "string";

function clampDays(value: unknown): number {
  const num = typeof value === "string" ? Number(value) : value;
  if (typeof num === "number" && Number.isFinite(num) && num >= 1) {
    return Math.min(Math.round(num), MAX_COOKIE_DAYS);
  }
  return DEFAULT_COOKIE_DAYS;
}

function normalizeParams(extra?: readonly string[]): string[] {
  const out = [VIA_PARAM];
  for (const item of extra ?? []) {
    const clean = item.trim().toLowerCase();
    if (clean && clean !== VIA_PARAM && clean !== CLICK_PARAM && !out.includes(clean)) {
      out.push(clean);
    }
  }
  return out;
}

function readReferralCode(params: URLSearchParams, accepted: readonly string[]): string | null {
  for (const name of accepted) {
    const raw = params.get(name);
    const code = raw?.split(/[?&#/]/)[0]?.trim();
    if (code && code.length <= 64) return code;
  }
  return null;
}

const CLICK_ID_HEX = /^clk_([0-9a-f]{32})$/;

/**
 * Losslessly converts a betterrewards `clickId` (`clk_<32 hex>`) into a UUID string
 * ready to pass to StoreKit 2 `Product.PurchaseOption.appAccountToken(UUID)` with zero extra API calls.
 */
export function clickIdToAppleAppAccountToken(clickId: string): string | null {
  const match = CLICK_ID_HEX.exec(clickId.trim());
  const hex = match?.[1];
  if (!hex) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export type BetterRewardsClient = {
  /** Captures attribution from an incoming Universal Link, App Link, or custom scheme URL. */
  captureUrl(url: string): Promise<string | null>;
  /** Captures attribution from an Android Google Play Install Referrer string. */
  captureInstallReferrer(rawReferrer?: string | null): Promise<string | null>;
  /** Manually applies a partner referral code (e.g. entered on onboarding or paywall). */
  applyCode(code: string): Promise<string | null>;
  /** Returns the currently stored, unexpired click id (if any). */
  getClickId(): Promise<string | null>;
  /**
   * Returns a deterministic StoreKit 2 `appAccountToken` UUID derived from the active click id,
   * ready for `Product.PurchaseOption.appAccountToken(UUID)` without an extra network roundtrip.
   */
  getAppleAppAccountToken(): Promise<string | null>;
  /**
   * Returns the active click id (`clk_...`, 36 chars <= Google Play's 64-char limit) ready for
   * `BillingFlowParams.Builder.setObfuscatedAccountId(...)` without an extra network roundtrip.
   */
  getGooglePlayObfuscatedAccountId(): Promise<string | null>;
  /**
   * Requests a server-signed StoreKit 2 Promotional Offer payload from the betterrewards instance
   * for the active click's program offer (or an explicit `offerId`).
   */
  getApplePromotionalOfferSignature(params: {
    productId: string;
    offerId?: string;
  }): Promise<ApplePromotionalOfferSignature | null>;
  /** Fetches the referring partner's display name and discount details for the paywall. */
  getReferral(): Promise<Referral | null>;
  /**
   * Binds an app-managed account identifier (StoreKit 2 UUID or Google Play obfuscatedAccountId)
   * to the current click id on the betterrewards instance.
   */
  bindExternalAccount(params: {
    platform: MobilePlatform;
    externalAccountId: string;
  }): Promise<boolean>;
  /**
   * Reports an Apple StoreKit 2 `transactionId` or Google Play Billing `purchaseToken` to the
   * betterrewards instance (`POST /api/track/mobile-purchase`) so it immediately verifies the
   * purchase with Apple / Google Play APIs and books or reverses commissions.
   */
  reportPurchase(input: MobilePurchaseReportInput): Promise<MobilePurchaseReportResult>;
  /**
   * Returns all attribution and discount parameters needed for a native purchase on iOS or Android.
   * When `platform` is omitted, uses the platform reported by the native Expo module or client options.
   */
  getPurchaseAttribution(params?: {
    platform?: MobilePlatform;
    productId?: string;
    offerId?: string;
  }): Promise<PurchaseAttribution | null>;
  /**
   * Captures the initial URL, subscribes to future URL events, and reads Android Play Install
   * Referrer (no-op on iOS). Returns a cleanup function suitable for `useEffect`.
   */
  startAutoCapture(options?: { linking?: LinkingLike; installReferrer?: boolean }): () => void;
  /** Subscribes to click id changes caused by captureUrl, captureInstallReferrer, or applyCode. */
  subscribe(listener: (clickId: string | null) => void): () => void;
};

export function createBetterRewardsClient(
  options: BetterRewardsExpoOptions,
  nativeModule: BetterRewardsNativeModule = getNativeModule(),
): BetterRewardsClient {
  const instanceOrigin = options.instanceUrl.replace(/\/+$/, "");
  const acceptedParams = normalizeParams(options.params);
  const storage = resolveStorage(options.storage);
  const defaultPlatform = options.platform ?? nativeModule.platform;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const listeners = new Set<(clickId: string | null) => void>();

  function emit(clickId: string | null): void {
    for (const listener of listeners) {
      try {
        listener(clickId);
      } catch {
        // Never break attribution updates because of a subscriber error.
      }
    }
  }

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    if (typeof fetchImpl !== "function") return null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetchImpl(`${instanceOrigin}${path}`, {
        ...init,
        signal: controller?.signal,
      });
      return response.ok ? ((await response.json()) as unknown) : null;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function storeClick(
    clickId: string,
    days: number,
    attribution: AttributionModel,
  ): Promise<string> {
    const existing = await readStoredAttribution(storage, now());
    if (attribution === "first_click" && existing) return existing.clickId;
    await writeStoredAttribution(storage, {
      clickId,
      expiresAt: now() + clampDays(days) * 86_400_000,
      attribution,
      accountToken: existing?.clickId === clickId ? existing.accountToken : undefined,
    });
    if (existing?.clickId !== clickId) emit(clickId);
    return clickId;
  }

  async function reportLinkClick(code: string, url?: string): Promise<string | null> {
    const clean = code.trim();
    if (!clean || clean.length > 64) return null;
    const result = await request("/api/track/click", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: clean, url }),
    });
    if (isRecord(result) && isClickId(result.clickId)) {
      const attribution: AttributionModel =
        result.attribution === "first_click" ? "first_click" : "last_click";
      return storeClick(result.clickId, clampDays(result.cookieDays), attribution);
    }
    const existing = await readStoredAttribution(storage, now());
    return existing?.clickId ?? null;
  }

  async function exchangeCodeAttribution(code: string): Promise<string | null> {
    const clean = code.trim();
    if (!clean || clean.length > 64) return null;
    const result = await request("/api/track/attribution", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: clean }),
    });
    const issuedId = isRecord(result)
      ? isClickId(result.attributionId)
        ? result.attributionId
        : isClickId(result.clickId)
          ? result.clickId
          : null
      : null;
    if (isRecord(result) && issuedId) {
      const attribution: AttributionModel =
        result.attribution === "first_click" ? "first_click" : "last_click";
      return storeClick(
        issuedId,
        clampDays(result.expiresInDays ?? result.cookieDays),
        attribution,
      );
    }
    const existing = await readStoredAttribution(storage, now());
    return existing?.clickId ?? null;
  }

  async function captureSearchParams(
    params: URLSearchParams,
    sourceUrl?: string,
  ): Promise<string | null> {
    const fromLink = params.get(CLICK_PARAM);
    if (isClickId(fromLink)) {
      return storeClick(
        fromLink,
        clampDays(params.get(CLICK_DAYS_PARAM)),
        params.get(FIRST_CLICK_PARAM) === "1" ? "first_click" : "last_click",
      );
    }
    const code = readReferralCode(params, acceptedParams);
    if (code) return reportLinkClick(code, sourceUrl);
    const existing = await readStoredAttribution(storage, now());
    return existing?.clickId ?? null;
  }

  const client: BetterRewardsClient = {
    async captureUrl(url: string) {
      try {
        const parsed = new URL(url);
        return await captureSearchParams(parsed.searchParams, url);
      } catch {
        return (await readStoredAttribution(storage, now()))?.clickId ?? null;
      }
    },

    async captureInstallReferrer(rawReferrer?: string | null) {
      const referrerString =
        rawReferrer !== undefined
          ? rawReferrer
          : ((await nativeModule.getInstallReferrerAsync())?.installReferrer ?? null);
      if (!referrerString) {
        return (await readStoredAttribution(storage, now()))?.clickId ?? null;
      }
      const params = new URLSearchParams(referrerString.replace(/^\?/, ""));
      return captureSearchParams(params);
    },

    async applyCode(code: string) {
      return exchangeCodeAttribution(code);
    },

    async getClickId() {
      return (await readStoredAttribution(storage, now()))?.clickId ?? null;
    },

    async getAppleAppAccountToken() {
      const clickId = (await readStoredAttribution(storage, now()))?.clickId;
      return clickId ? clickIdToAppleAppAccountToken(clickId) : null;
    },

    async getGooglePlayObfuscatedAccountId() {
      return (await readStoredAttribution(storage, now()))?.clickId ?? null;
    },

    async getApplePromotionalOfferSignature({ productId, offerId }) {
      const clickId = (await readStoredAttribution(storage, now()))?.clickId;
      if (!clickId || !productId.trim()) return null;
      const data = await request("/api/track/apple-offer-signature", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clickId,
          productId: productId.trim(),
          ...(offerId?.trim() ? { offerId: offerId.trim() } : {}),
        }),
      });
      if (
        !isRecord(data) ||
        typeof data.keyId !== "string" ||
        typeof data.offerId !== "string" ||
        typeof data.productId !== "string" ||
        typeof data.appAccountToken !== "string" ||
        typeof data.nonce !== "string" ||
        typeof data.timestamp !== "number" ||
        typeof data.signature !== "string"
      ) {
        return null;
      }
      return {
        keyId: data.keyId,
        offerId: data.offerId,
        productId: data.productId,
        appAccountToken: data.appAccountToken,
        nonce: data.nonce,
        timestamp: data.timestamp,
        signature: data.signature,
      };
    },

    async getReferral() {
      const clickId = (await readStoredAttribution(storage, now()))?.clickId;
      if (!clickId) return null;
      const data = await request(`/api/track/attribution?id=${encodeURIComponent(clickId)}`);
      return isReferral(data) ? data : null;
    },

    async bindExternalAccount({ platform, externalAccountId }) {
      const stored = await readStoredAttribution(storage, now());
      if (!stored || !externalAccountId.trim()) return false;
      const result = await request("/api/track/mobile-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clickId: stored.clickId,
          platform,
          externalAccountId: externalAccountId.trim(),
        }),
      });
      if (!isRecord(result) || result.ok !== true) return false;
      await writeStoredAttribution(storage, {
        ...stored,
        accountToken: externalAccountId.trim(),
      });
      return true;
    },

    async reportPurchase(input: MobilePurchaseReportInput) {
      let payload: Record<string, string>;
      if ("transactionId" in input) {
        const cleanId = input.transactionId.trim();
        if (!/^\d{1,32}$/.test(cleanId)) {
          return { ok: false, reason: "invalid_transaction_id" };
        }
        payload = { platform: "ios", transactionId: cleanId };
      } else {
        const cleanToken = input.purchaseToken.trim();
        if (!cleanToken || cleanToken.length > 512) {
          return { ok: false, reason: "invalid_purchase_token" };
        }
        payload = {
          platform: "android",
          purchaseToken: cleanToken,
          ...(input.productId?.trim() ? { productId: input.productId.trim() } : {}),
          ...(input.purchaseKind ? { purchaseKind: input.purchaseKind } : {}),
        };
      }
      const data = await request("/api/track/mobile-purchase", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!isRecord(data) || data.ok !== true) return { ok: false };
      const outcome = isRecord(data.outcome) ? data.outcome : null;
      return {
        ok: true,
        result: typeof outcome?.result === "string" ? outcome.result : undefined,
        reason: typeof outcome?.reason === "string" ? outcome.reason : undefined,
      };
    },

    async getPurchaseAttribution(params) {
      const platform = params?.platform ?? defaultPlatform;
      if (!platform) return null;
      const clickId = await client.getClickId();
      const referral = clickId ? await client.getReferral() : null;

      if (platform === "ios") {
        const appAccountToken = clickId ? clickIdToAppleAppAccountToken(clickId) : null;
        const shouldSignOffer = Boolean(
          clickId && params?.productId && (params.offerId || referral?.mobileOffers?.appleOfferId),
        );
        const promotionalOffer =
          shouldSignOffer && params?.productId
            ? await client.getApplePromotionalOfferSignature({
                productId: params.productId,
                offerId: params.offerId,
              })
            : null;
        return {
          platform: "ios",
          clickId,
          referral,
          appAccountToken,
          promotionalOffer,
        };
      }

      return {
        platform: "android",
        clickId,
        referral,
        obfuscatedAccountId: clickId,
        offerId: params?.offerId ?? referral?.mobileOffers?.googlePlayOfferId ?? null,
      };
    },

    startAutoCapture({ linking, installReferrer = true } = {}) {
      let stopped = false;
      if (linking) {
        void Promise.resolve(linking.getInitialURL())
          .then((url) => {
            if (!stopped && url) return client.captureUrl(url);
            return null;
          })
          .catch(() => null);
      }
      const subscription = linking
        ? linking.addEventListener("url", ({ url }) => {
            if (!stopped && url) void client.captureUrl(url);
          })
        : null;

      if (installReferrer) {
        void client.captureInstallReferrer().catch(() => null);
      }

      return () => {
        stopped = true;
        if (typeof subscription === "function") {
          subscription();
        } else {
          subscription?.remove();
        }
      };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return client;
}
