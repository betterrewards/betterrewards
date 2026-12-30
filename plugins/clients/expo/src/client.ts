import { getNativeModule, type BetterRewardsNativeModule } from "./native.js";
import { partnerOfferFor } from "./offers.js";
import {
  clearStoredAttribution,
  hasHandledInstallReferrer,
  isClickId,
  isReportedPurchase,
  markInstallReferrerHandled,
  PENDING_REPORT_DAYS,
  readPendingReports,
  readPendingSignup,
  readStoredAccount,
  readStoredAttribution,
  resolveStorage,
  rememberReportedPurchase,
  type PendingReport,
  writePendingReports,
  writePendingSignup,
  writeStoredAccount,
  writeStoredAttribution,
} from "./storage.js";
import type {
  ApplyCodeFailure,
  ApplyCodeResult,
  ApplyCopiedLinkResult,
  AttributionModel,
  IdentifyResult,
  BetterRewardsExpoOptions,
  ConversionReportInput,
  ConversionReportResult,
  LinkingLike,
  MobilePlatform,
  PartnerOffer,
  PurchaseAttribution,
  PurchaseAttributionParams,
  Referral,
  StorePurchase,
} from "./types.js";

const VIA_PARAM = "via";
const CLICK_PARAM = "betterrewards_referral";
const CLICK_DAYS_PARAM = "br_days";
const FIRST_CLICK_PARAM = "br_first";
const DEFAULT_COOKIE_DAYS = 90;
const MAX_COOKIE_DAYS = 365;
const DEFAULT_TIMEOUT_MS = 4_000;
/** The native module gives up after 10s; this covers a native side that never answers at all. */
const INSTALL_REFERRER_TIMEOUT_MS = 12_000;
/** A user whose account is this new has just signed up (`setUser` with `createdAt`). */
const SIGNUP_WINDOW_MS = 60 * 60 * 1000;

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

const SHORT_LINK_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,62}$/;

/** "go.acme.com" from "go.acme.com", "https://go.acme.com/" or "GO.ACME.COM". */
function cleanHost(value: string): string | null {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#].*$/, "");
  return host || null;
}

/** The code of a short link `https://<link domain>/<code>`, or null for any other URL. */
function shortLinkCode(url: URL, linkHosts: ReadonlySet<string>): string | null {
  if (url.protocol !== "https:" || !linkHosts.has(url.hostname.toLowerCase())) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 1 || !segments[0]) return null;
  try {
    const code = decodeURIComponent(segments[0]);
    return SHORT_LINK_CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** The code of a partner's link the user pasted, with or without `https://`; null for other text. */
function pastedLinkCode(
  text: string,
  linkHosts: ReadonlySet<string>,
  params: readonly string[],
): string | null {
  if (!/[/?]/.test(text)) return null;
  try {
    const url = new URL(text.replace(/^(https?:\/\/)?/i, "https://"));
    return shortLinkCode(url, linkHosts) ?? readReferralCode(url.searchParams, params);
  } catch {
    return null;
  }
}

/**
 * True for a URL the SDK captures attribution from: one carrying a click id, `?via=` or one of
 * the extra `params` the client is configured with, a short link on one of `linkDomains`, or the
 * app-scheme link of the instance's iOS link page. For Expo Router's `+native-intent`
 * `redirectSystemPath`, which must not open a missing screen for these links. Relative paths are
 * read against no host.
 */
export function isReferralLink(
  url: string,
  linkDomains: readonly string[] = [],
  params: readonly string[] = [],
): boolean {
  try {
    const parsed = new URL(url, "https://betterrewards.invalid");
    if (parsed.searchParams.has(CLICK_PARAM)) return true;
    if (normalizeParams(params).some((name) => parsed.searchParams.has(name))) return true;
    const hosts = new Set(linkDomains.map(cleanHost).filter((host): host is string => !!host));
    return shortLinkCode(parsed, hosts) !== null;
  } catch {
    return false;
  }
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
  /**
   * Captures attribution from an incoming Universal Link, App Link, or custom scheme URL: a click
   * id or `?via=` in the query, or a short link `https://<link domain>/<code>`.
   */
  captureUrl(url: string): Promise<string | null>;
  /**
   * Captures attribution from an Android Google Play Install Referrer string.
   * When called without arguments (automatic startup capture), runs at most once per install
   * once handled so subsequent launches never inflate click counts or overwrite newer links.
   */
  captureInstallReferrer(rawReferrer?: string | null): Promise<string | null>;
  /**
   * Applies a partner code the user entered (e.g. on the paywall, before buying), or the code in
   * the partner's link they pasted: a short link or an address with `?via=`. With the app's user
   * id (`userId`, or the one given to `identify`) it binds that user to the code in the same
   * request. Store notifications then attribute the user's purchases from the
   * `appAccountToken` / `obfuscatedAccountId` the app sets itself, even if no purchase is reported.
   * An entered code replaces the stored attribution, whatever the attribution model.
   */
  applyCode(code: string, options?: { userId?: string }): Promise<ApplyCodeResult>;
  /**
   * iPhone only: applies the partner's link the user copied on the way to the App Store, which
   * passes nothing to a new install. Call it when the paywall opens, once `userId` is known. It
   * looks at most once per install, and only while no referral is stored; iOS asks the user before
   * the app reads the link, and nothing is asked unless a web address was copied. An address that
   * is not `https://<link domain>/<code>` is dropped on the phone, never sent.
   *
   * Null when there was nothing to apply. When applying fails (offline), the result still has the
   * `code`, to put into the code field.
   */
  applyCopiedLink(options?: { userId?: string }): Promise<ApplyCopiedLinkResult | null>;
  /**
   * Keeps the SDK in step with the app's session; `<BetterRewardsProvider userId>` calls it. Call
   * it with the user's id after sign-in and on each launch with a session, and with null after
   * sign-out. Each user is bound to the referral on the phone, like `identify`. The referral
   * stays after a sign-out, for the same user to come back to, and is dropped when a different
   * user signs in, so it never counts for someone else.
   *
   * With `createdAt` (when the account was created), a user who signed up within the last hour
   * also counts as a sign-up.
   */
  setUser(
    userId: string | null,
    options?: { createdAt?: string | number | Date | null },
  ): Promise<IdentifyResult>;
  /**
   * Tells the instance who the user is: remembers the app's own user id (the value it passes to
   * StoreKit `appAccountToken`, Play `obfuscatedAccountId` or RevenueCat's `logIn`) and binds it
   * to the stored attribution, and to any later one; the user then counts for the partner in
   * Analytics. Call it once the user is known: after sign-in, and on launch with a restored
   * session. Pass `{ signup: true }` right after the user signed up, so it also counts as a
   * sign-up (only when a referral is stored by then). `null` forgets the user.
   */
  identify(userId: string | null, options?: { signup?: boolean }): Promise<IdentifyResult>;
  /**
   * Retries telling the instance about the remembered user if an earlier attempt failed
   * (offline, timeout). `<BetterRewardsProvider>` and `startAutoCapture` call it on start and on
   * refresh; apps without either can call it when they come to the foreground.
   */
  retryPendingIdentify(): Promise<void>;
  /** Clears the stored attribution and the remembered user id (e.g. on sign-out or QA reset). */
  clearAttribution(): Promise<void>;
  /** Returns the currently stored, unexpired click id (if any). */
  getClickId(): Promise<string | null>;
  /**
   * Only for apps that do not set StoreKit `appAccountToken` themselves: a UUID derived from the
   * active click id to pass as `appAccountToken`. Apps with their own user id use `identify`.
   */
  getAppleAppAccountToken(): Promise<string | null>;
  /**
   * Only for apps that do not set Play `obfuscatedAccountId` themselves: the active click id
   * (36 characters) to pass to `setObfuscatedAccountId`. Apps with their own user id use `identify`.
   */
  getGooglePlayObfuscatedAccountId(): Promise<string | null>;
  /** Fetches the referring partner's display name and discount details for the paywall. */
  getReferral(): Promise<Referral | null>;
  /**
   * Reports an Apple StoreKit 2 `transactionId` or Google Play Billing `purchaseToken` to the
   * betterrewards instance (`POST /api/track/conversion`) so it immediately verifies the purchase
   * with Apple / Google Play APIs and books or reverses commissions.
   *
   * The user id given to `identify` is sent as `userId` unless one is passed, with
   * the stored `attributionId`, so the instance can verify it against the store-signed purchase.
   *
   * The App Store's own records also bring in bound users' purchases, so on iOS this mainly makes
   * earnings appear sooner. Google Play has no list of purchases: without Real-time developer
   * notifications, one that is not reported is never seen.
   *
   * A report the instance does not answer (offline, timeout, server error) is kept on the phone
   * for up to 30 days, and `retryPendingReports` sends it again.
   */
  reportConversion(input: ConversionReportInput): Promise<ConversionReportResult>;
  /**
   * Sends the purchase reports that failed earlier. `<BetterRewardsProvider>` and
   * `startAutoCapture` call it on start (the provider also on refresh); apps without either can
   * call it when they start.
   */
  retryPendingReports(): Promise<void>;
  /**
   * Reports purchases as `expo-iap` or `react-native-iap` returns them. Call it with a purchase
   * once it is paid, and on start with every purchase the store has for the user
   * (`getAvailablePurchases`), so one the app was closed on, or could not have verified, is
   * reported after all. One the instance has accepted is not sent again, nor one older than 30
   * days. Reports go out after the user is bound, one after another.
   *
   * Leave out products that earn no commissions. For consumables and other one-time products on
   * Android, pass `purchaseKind: "one_time"`.
   */
  reportPurchases(
    purchases: readonly StorePurchase[],
    options?: { purchaseKind?: "subscription" | "one_time" },
  ): Promise<ConversionReportResult[]>;
  /**
   * What to sell a referred customer in place of a product, from a referral already fetched: for
   * a paywall that loads its prices before it draws them. Null = the regular product.
   */
  offerFor(
    referral: Referral | null,
    product: { productId: string; basePlanId?: string },
  ): PartnerOffer | null;
  /**
   * Returns the referral and offer for a native purchase on iOS or Android. When `platform` is
   * omitted, uses the platform reported by the native Expo module or client options.
   */
  getPurchaseAttribution(params?: PurchaseAttributionParams): Promise<PurchaseAttribution | null>;
  /**
   * Subscribes to URL events, then captures the initial URL, reads the Android Play Install
   * Referrer (no-op on iOS) and retries a pending binding, one after another, as the provider
   * does. Returns a cleanup function suitable for `useEffect`.
   */
  startAutoCapture(options?: { linking?: LinkingLike; installReferrer?: boolean }): () => void;
  /** Subscribes to click id changes caused by captureUrl, captureInstallReferrer, applyCode, or clearAttribution. */
  subscribe(listener: (clickId: string | null) => void): () => void;
};

/** Why a call failed, from its HTTP status (0 when there was no answer). */
function failureFor(status: number): "rate_limited" | "network_error" | "server_error" {
  if (status === 429) return "rate_limited";
  return status === 0 ? "network_error" : "server_error";
}

export function createBetterRewardsClient(
  options: BetterRewardsExpoOptions,
  nativeModule: BetterRewardsNativeModule = getNativeModule(),
): BetterRewardsClient {
  const instanceOrigin = options.instanceUrl.replace(/\/+$/, "");
  const acceptedParams = normalizeParams(options.params);
  const linkHosts = new Set(
    (options.linkDomains ?? []).map(cleanHost).filter((host): host is string => !!host),
  );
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

  /** Calls the instance; status 0 means no answer (offline, timeout, or no fetch). */
  async function call(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; data: unknown }> {
    if (typeof fetchImpl !== "function") return { status: 0, data: null };
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetchImpl(`${instanceOrigin}${path}`, {
        ...init,
        signal: controller?.signal,
      });
      const data = (await response.json().catch(() => null)) as unknown;
      return { status: response.status, data };
    } catch {
      return { status: 0, data: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    const { status, data } = await call(path, init);
    return status >= 200 && status < 300 ? data : null;
  }

  const postJson = (path: string, body: unknown) =>
    call(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  async function sendIdentify(
    attributionId: string,
    userId: string,
    signup: boolean,
  ): Promise<IdentifyResult> {
    if (!defaultPlatform) return { ok: false, reason: "unknown_platform" };
    const { status, data } = await postJson("/api/track/identify", {
      attributionId,
      userId,
      platform: defaultPlatform,
      ...(signup ? { signup: true } : {}),
    });
    // `bound: false`: the account keeps a newer click, or a first click in its window. Settled
    // either way, so it is not retried.
    if (status >= 200 && status < 300) {
      return { ok: true, bound: !isRecord(data) || data.bound !== false };
    }
    if (status === 404) return { ok: false, reason: "unknown_attribution" };
    if (status === 400) return { ok: false, reason: "invalid_account" };
    return { ok: false, reason: failureFor(status) };
  }

  /**
   * Reads the Play Install Referrer string, or null when there is none or Play does not answer in
   * time; null leaves the referrer unhandled, so the next launch reads it again.
   */
  async function readNativeInstallReferrer(): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), INSTALL_REFERRER_TIMEOUT_MS);
    });
    try {
      const details = await Promise.race([
        nativeModule.getInstallReferrerAsync().catch(() => null),
        timedOut,
      ]);
      return details?.installReferrer ?? null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Identifies the remembered user to the instance for the stored click, unless it already knows
   * them and has no sign-up to hear about. A call that fails (offline, timeout) stays pending:
   * the stored click records which user it was bound to, a sign-up stays stored until it is
   * sent, and the next `retryPendingIdentify`, capture or `identify` tries again.
   */
  async function ensureIdentified(): Promise<IdentifyResult> {
    const account = await readStoredAccount(storage);
    if (!account) return { ok: true, bound: false };
    let stored = await readStoredAttribution(storage, now());
    if (!stored) return { ok: true, bound: false };
    if (stored.account !== account) {
      stored = { ...stored, account };
      await writeStoredAttribution(storage, stored);
    }
    const signup = (await readPendingSignup(storage)) === account;
    if (stored.boundAccount === account && !signup) return { ok: true, bound: true };
    const result = await sendIdentify(stored.clickId, account, signup);
    if (result.ok) {
      if (signup) await writePendingSignup(storage, null);
      // Re-read: a capture may have replaced the click while the request was out.
      const latest = await readStoredAttribution(storage, now());
      if (latest?.clickId === stored.clickId) {
        await writeStoredAttribution(storage, { ...latest, boundAccount: account });
      }
    }
    return result;
  }

  let turn: Promise<unknown> = Promise.resolve();
  /**
   * Runs what changes the user or the referral one at a time: each reads and writes storage
   * several times, so a sign-out and the next sign-in at once would undo each other. A task
   * must not wait for another one.
   */
  function inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = turn.then(task);
    turn = run.catch(() => null);
    return run;
  }

  /** `identify` and `setUser`: `account` is the user from now on. */
  async function identifyAs(account: string, signup: boolean): Promise<IdentifyResult> {
    await writeStoredAccount(storage, account);
    // A sign-up counts for the partner who referred it: only with a referral already stored.
    if (signup && (await readStoredAttribution(storage, now()))) {
      await writePendingSignup(storage, account);
    }
    return ensureIdentified();
  }

  async function forgetAttribution(): Promise<void> {
    const existing = await readStoredAttribution(storage, now());
    await clearStoredAttribution(storage);
    if (existing) emit(null);
  }

  let reportsTurn: Promise<void> = Promise.resolve();
  /** Changes the stored reports one change at a time, so two at once do not lose one. */
  function updateReports(change: (reports: PendingReport[]) => PendingReport[]): Promise<void> {
    reportsTurn = reportsTurn.then(async () =>
      writePendingReports(storage, change(await readPendingReports(storage, now()))),
    );
    return reportsTurn;
  }

  /** `reportPurchases` calls, one after another: a listener may fire twice for one purchase. */
  let purchasesTurn: Promise<unknown> = Promise.resolve();

  /** Sends one report and forgets it once the instance has answered, whatever the answer. */
  async function sendReport({ id, payload }: PendingReport) {
    const { status, data } = await postJson("/api/track/conversion", payload);
    const answered = status !== 0 && status !== 429 && status < 500;
    if (isRecord(data) && data.ok === true) await rememberReportedPurchase(storage, id);
    if (answered) await updateReports((reports) => reports.filter((report) => report.id !== id));
    return { answered, status, data };
  }

  /** The binding to send along with a capture, so the instance binds in the same request. */
  async function bindingToSend(): Promise<{
    platform: MobilePlatform;
    userId: string;
  } | null> {
    const account = await readStoredAccount(storage);
    return account && defaultPlatform ? { platform: defaultPlatform, userId: account } : null;
  }

  async function storeClick(
    clickId: string,
    days: number,
    attribution: AttributionModel,
    storeOptions: { force?: boolean; boundAccount?: string | null } = {},
  ): Promise<string> {
    const existing = await readStoredAttribution(storage, now());
    const account = await readStoredAccount(storage);
    // A first click holds for its own user, not for whoever uses the phone after a sign-out.
    const held = existing && (!existing.account || existing.account === account);
    if (!storeOptions.force && attribution === "first_click" && held) {
      await ensureIdentified();
      return existing.clickId;
    }
    const boundAccount =
      storeOptions.boundAccount ??
      (existing?.clickId === clickId ? existing.boundAccount : undefined);
    await writeStoredAttribution(storage, {
      clickId,
      expiresAt: now() + clampDays(days) * 86_400_000,
      attribution,
      ...(account ? { account } : {}),
      ...(boundAccount ? { boundAccount } : {}),
    });
    // Keep a signed-in user's binding on the click their next purchase should credit.
    await ensureIdentified();
    if (existing?.clickId !== clickId) emit(clickId);
    return clickId;
  }

  async function reportLinkClick(
    code: string,
    url?: string,
  ): Promise<{ clickId: string | null; captured: boolean }> {
    const clean = code.trim();
    if (!clean || clean.length > 64) {
      return {
        clickId: (await readStoredAttribution(storage, now()))?.clickId ?? null,
        captured: false,
      };
    }
    // The signed-in user is bound in the same request, so no second call can fail alone.
    const binding = await bindingToSend();
    const result = await request("/api/track/click", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: clean, url, ...binding }),
    });
    if (isRecord(result) && isClickId(result.clickId)) {
      const attribution: AttributionModel =
        result.attribution === "first_click" ? "first_click" : "last_click";
      // Instances before `bound` was reported bound what was sent.
      const bound = typeof result.bound === "boolean" ? result.bound : Boolean(binding);
      const clickId = await storeClick(result.clickId, clampDays(result.cookieDays), attribution, {
        boundAccount: bound ? binding?.userId : null,
      });
      return { clickId, captured: true };
    }
    const existing = await readStoredAttribution(storage, now());
    return { clickId: existing?.clickId ?? null, captured: false };
  }

  async function exchangeCodeAttribution(
    code: string,
    applyOptions?: { userId?: string },
  ): Promise<ApplyCodeResult> {
    const stored = async () => (await readStoredAttribution(storage, now()))?.clickId ?? null;
    const fail = async (reason: ApplyCodeFailure): Promise<ApplyCodeResult> => ({
      ok: false,
      reason,
      attributionId: await stored(),
    });

    const entry = code.trim();
    const clean = pastedLinkCode(entry, linkHosts, acceptedParams) ?? entry;
    if (!clean || clean.length > 64) return fail("invalid_code");
    const given = applyOptions?.userId?.trim();
    if (given) await writeStoredAccount(storage, given);
    const account = given || (await readStoredAccount(storage));
    const binding =
      account && defaultPlatform ? { platform: defaultPlatform, userId: account } : null;

    const { status, data } = await postJson("/api/track/attribution", { code: clean, ...binding });
    if (status === 404) return fail("unknown_code");
    if (status === 400) return fail("invalid_code");
    const issuedId = isRecord(data)
      ? isClickId(data.attributionId)
        ? data.attributionId
        : isClickId(data.clickId)
          ? data.clickId
          : null
      : null;
    if (status < 200 || status >= 300 || !isRecord(data) || !issuedId) {
      return fail(failureFor(status));
    }

    const attribution: AttributionModel =
      data.attribution === "first_click" ? "first_click" : "last_click";
    // What the instance says it bound (instances before `bound` was reported bound what was sent).
    const bound = typeof data.bound === "boolean" ? data.bound : Boolean(binding);
    // The user typed this code: it replaces what is stored.
    await storeClick(issuedId, clampDays(data.expiresInDays ?? data.cookieDays), attribution, {
      force: true,
      boundAccount: bound ? binding?.userId : null,
    });
    return {
      ok: true,
      attributionId: issuedId,
      referral: isReferral(data.referral) ? data.referral : null,
      bound,
    };
  }

  async function captureSearchParams(
    params: URLSearchParams,
    sourceUrl?: string,
  ): Promise<{ clickId: string | null; hasAttributionParam: boolean; captured: boolean }> {
    const fromLink = params.get(CLICK_PARAM);
    if (isClickId(fromLink)) {
      const clickId = await storeClick(
        fromLink,
        clampDays(params.get(CLICK_DAYS_PARAM)),
        params.get(FIRST_CLICK_PARAM) === "1" ? "first_click" : "last_click",
      );
      return { clickId, hasAttributionParam: true, captured: true };
    }
    const code = readReferralCode(params, acceptedParams);
    if (code) {
      const outcome = await reportLinkClick(code, sourceUrl);
      return { ...outcome, hasAttributionParam: true };
    }
    const existing = await readStoredAttribution(storage, now());
    return { clickId: existing?.clickId ?? null, hasAttributionParam: false, captured: false };
  }

  const client: BetterRewardsClient = {
    captureUrl: (url: string) =>
      inTurn(async () => {
        try {
          const parsed = new URL(url);
          const outcome = await captureSearchParams(parsed.searchParams, url);
          if (outcome.hasAttributionParam) return outcome.clickId;
          // The phone opened the app on a short link itself, so the instance never saw this
          // click: record it now.
          const code = shortLinkCode(parsed, linkHosts);
          return code ? (await reportLinkClick(code, url)).clickId : outcome.clickId;
        } catch {
          return (await readStoredAttribution(storage, now()))?.clickId ?? null;
        }
      }),

    async captureInstallReferrer(rawReferrer?: string | null) {
      const isAutoRead = rawReferrer === undefined;
      if (isAutoRead && (await hasHandledInstallReferrer(storage))) {
        return (await readStoredAttribution(storage, now()))?.clickId ?? null;
      }

      const referrerString = isAutoRead ? await readNativeInstallReferrer() : rawReferrer;

      if (!referrerString) {
        return (await readStoredAttribution(storage, now()))?.clickId ?? null;
      }

      const params = new URLSearchParams(referrerString.replace(/^\?/, ""));
      const outcome = await inTurn(() => captureSearchParams(params));
      // Mark handled once consumed (or when the referrer has no referral param, e.g. organic install).
      // If a referral code was present but the network call failed, leave unhandled so the next launch retries.
      if (isAutoRead && (!outcome.hasAttributionParam || outcome.captured)) {
        await markInstallReferrerHandled(storage);
      }
      return outcome.clickId;
    },

    applyCode: (code: string, applyOptions?: { userId?: string }) =>
      inTurn(() => exchangeCodeAttribution(code, applyOptions)),

    applyCopiedLink: (applyOptions?: { userId?: string }) =>
      inTurn(async () => {
        if (linkHosts.size === 0 || (await client.getClickId())) return null;
        try {
          const copied = await nativeModule.takeCopiedLinkAsync?.();
          const code = copied ? shortLinkCode(new URL(copied.trim()), linkHosts) : null;
          return code ? { ...(await exchangeCodeAttribution(code, applyOptions)), code } : null;
        } catch {
          // Not a web address after all, or the pasteboard could not be read.
          return null;
        }
      }),

    async setUser(userId, userOptions) {
      const account = userId?.trim() || null;
      if (account && account.length > 128) return { ok: false, reason: "invalid_account" };
      return inTurn(async (): Promise<IdentifyResult> => {
        if (!account) {
          if (await readStoredAccount(storage)) await writeStoredAccount(storage, null);
          return { ok: true, bound: false };
        }
        const stored = await readStoredAttribution(storage, now());
        const owner = stored?.account ?? stored?.boundAccount;
        if (owner && owner !== account) await forgetAttribution();
        const createdAt = new Date(userOptions?.createdAt ?? Number.NaN).getTime();
        return identifyAs(account, now() - createdAt < SIGNUP_WINDOW_MS);
      });
    },

    async identify(userId: string | null, identifyOptions?: { signup?: boolean }) {
      const account = userId?.trim() || null;
      if (userId !== null && !account) return { ok: false, reason: "invalid_account" };
      if (account && account.length > 128) return { ok: false, reason: "invalid_account" };
      return inTurn(async (): Promise<IdentifyResult> => {
        await writePendingSignup(storage, null);
        if (account) return identifyAs(account, identifyOptions?.signup ?? false);
        await writeStoredAccount(storage, null);
        return { ok: true, bound: false };
      });
    },

    retryPendingIdentify: () =>
      inTurn(async () => {
        await ensureIdentified();
      }),

    clearAttribution: () =>
      inTurn(async () => {
        await writeStoredAccount(storage, null);
        await writePendingSignup(storage, null);
        await forgetAttribution();
      }),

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

    async getReferral() {
      const clickId = (await readStoredAttribution(storage, now()))?.clickId;
      if (!clickId) return null;
      const data = await request(`/api/track/attribution?id=${encodeURIComponent(clickId)}`);
      return isReferral(data) ? data : null;
    },

    async reportConversion(input: ConversionReportInput) {
      const userId = input.userId?.trim() || (await readStoredAccount(storage)) || undefined;
      let attributionId = input.attributionId?.trim() || undefined;
      if (!attributionId && userId) {
        attributionId = (await readStoredAttribution(storage, now()))?.clickId;
      }

      let payload: Record<string, string>;
      if ("transactionId" in input) {
        const cleanId = input.transactionId.trim();
        if (!/^\d{1,32}$/.test(cleanId)) {
          return { ok: false, reason: "invalid_transaction_id" };
        }
        payload = {
          platform: "ios",
          transactionId: cleanId,
          ...(userId ? { userId } : {}),
          ...(attributionId ? { attributionId } : {}),
        };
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
          ...(userId ? { userId } : {}),
          ...(attributionId ? { attributionId } : {}),
        };
      }
      const id = payload.purchaseToken ?? payload.transactionId ?? "";
      let report: PendingReport = { id, at: now(), payload };
      // Stored before it is sent: the app can be closed while the request is out. Reported again
      // while it waits, a purchase keeps the user and the referral it was made with.
      await updateReports((reports) => {
        const earlier = reports.find((pending) => pending.id === id);
        if (earlier) report = { ...earlier, payload: { ...payload, ...earlier.payload } };
        return [...reports.filter((pending) => pending.id !== id), report];
      });
      const { status, data } = await sendReport(report);
      if (!isRecord(data) || data.ok !== true) {
        // The instance's error code (e.g. "transaction_not_found"), or why there was no answer.
        const code = isRecord(data) && isRecord(data.error) ? data.error.code : undefined;
        return { ok: false, reason: typeof code === "string" ? code : failureFor(status) };
      }
      const outcome = isRecord(data.outcome) ? data.outcome : null;
      return {
        ok: true,
        result: typeof outcome?.result === "string" ? outcome.result : undefined,
        reason: typeof outcome?.reason === "string" ? outcome.reason : undefined,
      };
    },

    async retryPendingReports() {
      await reportsTurn;
      for (const report of await readPendingReports(storage, now())) {
        // Still no answer: the others wait for the next start too.
        if (!(await sendReport(report)).answered) return;
      }
    },

    reportPurchases(purchases, reportOptions) {
      const run = purchasesTurn.then(async () => {
        // The binding first: the instance looks the purchase's user up.
        await turn;
        const results: ConversionReportResult[] = [];
        const oldest = now() - PENDING_REPORT_DAYS * 86_400_000;
        for (const purchase of purchases) {
          if (purchase.purchaseState === "pending") continue;
          if ((purchase.transactionDate ?? Infinity) < oldest) continue;
          const id = defaultPlatform === "ios" ? purchase.transactionId : purchase.purchaseToken;
          if (!id || (await isReportedPurchase(storage, id))) continue;
          results.push(
            await client.reportConversion(
              defaultPlatform === "ios"
                ? { platform: "ios", transactionId: id }
                : {
                    platform: "android",
                    purchaseToken: id,
                    productId: purchase.productId,
                    purchaseKind: reportOptions?.purchaseKind,
                    // The id Play has for this purchase, which the instance compares.
                    userId: purchase.obfuscatedAccountIdAndroid ?? undefined,
                  },
            ),
          );
        }
        return results;
      });
      purchasesTurn = run.catch(() => null);
      return run;
    },

    offerFor: (referral, product) =>
      defaultPlatform ? partnerOfferFor(referral, defaultPlatform, product) : null,

    async getPurchaseAttribution(params) {
      const platform = params?.platform ?? defaultPlatform;
      if (!platform) return null;
      const clickId = await client.getClickId();
      const referral = clickId ? await client.getReferral() : null;

      const productId = params?.productId?.trim() ?? "";
      const basePlanId = params?.basePlanId?.trim() || null;
      const offer = partnerOfferFor(referral, platform, {
        productId,
        basePlanId: basePlanId ?? undefined,
      });
      if (platform === "ios") {
        const other = params?.offerId ?? offer?.productId ?? null;
        return {
          platform: "ios",
          clickId,
          referral,
          productId: other ?? (productId || null),
          basePlanId: null,
          offerId: other,
        };
      }
      return {
        platform: "android",
        clickId,
        referral,
        productId: offer?.productId || productId || null,
        basePlanId: offer?.basePlanId ?? basePlanId,
        offerId: params?.offerId ?? offer?.offerId ?? null,
      };
    },

    startAutoCapture({ linking, installReferrer = true } = {}) {
      let stopped = false;
      const subscription = linking
        ? linking.addEventListener("url", ({ url }) => {
            if (!stopped && url) void client.captureUrl(url);
          })
        : null;

      // One after another, so the link that opened the app and the install referrer are stored
      // in a fixed order (under first-click attribution the first one stored is kept).
      void (async () => {
        if (linking) {
          try {
            const url = await linking.getInitialURL();
            if (!stopped && url) await client.captureUrl(url);
          } catch {
            // A linking failure never blocks the rest.
          }
        }
        if (installReferrer && !stopped) await client.captureInstallReferrer().catch(() => null);
        // Reports first: each carries the referral it was made with, which a binding made only
        // now, after the purchase, could no longer claim.
        if (!stopped) await client.retryPendingReports().catch(() => null);
        if (!stopped) await client.retryPendingIdentify().catch(() => null);
      })();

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
