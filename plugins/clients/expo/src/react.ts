import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { type BetterRewardsClient, createBetterRewardsClient } from "./client.js";
import { type BetterRewardsPluginConfig, readPluginConfig } from "./native.js";
import type {
  ApplyCodeResult,
  ApplyCopiedLinkResult,
  BetterRewardsExpoOptions,
  IdentifyResult,
  LinkingLike,
  PartnerOffer,
  PurchaseAttribution,
  PurchaseAttributionParams,
  Referral,
  RevenueCatLike,
} from "./types.js";

export type BetterRewardsContextValue = {
  client: BetterRewardsClient;
  /** Currently active, unexpired click id (if any). */
  clickId: string | null;
  /** Partner display name, discount details, and shared mobile offer IDs (if attributed). */
  referral: Referral | null;
  /** True once initial storage, deep link, and Play Install Referrer checks have completed. */
  ready: boolean;
  /**
   * Apply a partner code entered on the paywall, or the partner's link pasted there, binding the
   * app's user id when given or known. `usePartnerCode` does this for a code field.
   */
  applyCode: (code: string, options?: { userId?: string }) => Promise<ApplyCodeResult>;
  /**
   * iPhone only: apply the partner's link the user copied before installing. Call it when the
   * paywall opens; it asks at most once per install, and only when a web address was copied.
   * `usePartnerCode` calls it.
   */
  applyCopiedLink: (options?: { userId?: string }) => Promise<ApplyCopiedLinkResult | null>;
  /**
   * Tell the instance who the user is (the id the app gives StoreKit `appAccountToken`, Play
   * `obfuscatedAccountId` or RevenueCat), after sign-in and on launch with a session; pass
   * `{ signup: true }` right after a sign-up. `null` forgets the user. Not needed with the
   * provider's `userId`.
   */
  identify: (userId: string | null, options?: { signup?: boolean }) => Promise<IdentifyResult>;
  /** Clear the stored attribution and user id (e.g. on sign-out or QA reset). */
  clearAttribution: () => Promise<void>;
  /** Report an iOS StoreKit 2 transactionId or Android Play Billing purchaseToken for server-verified attribution. */
  reportConversion: BetterRewardsClient["reportConversion"];
  /**
   * Report purchases as `expo-iap` or `react-native-iap` returns them: a new one once it is paid,
   * and on start all of `getAvailablePurchases`. Each is sent until the instance accepts it once.
   */
  reportPurchases: BetterRewardsClient["reportPurchases"];
  /**
   * What to sell the referred user in place of a product, for a paywall that loads its prices
   * first; use it once `ready`. Null = the regular product.
   */
  offerFor: (product: { productId: string; basePlanId?: string }) => PartnerOffer | null;
  /** Fetch StoreKit 2 or Google Play Billing attribution + discount offer parameters in one call. */
  getPurchaseAttribution: (
    params?: PurchaseAttributionParams,
  ) => Promise<PurchaseAttribution | null>;
  /** Re-read stored attribution and refresh referral metadata from the instance. */
  refresh: () => Promise<void>;
};

/** Client options also apply; `storage`, `fetch` and `now` are read once, when the provider mounts. */
export type BetterRewardsProviderProps = {
  /**
   * Base URL of your self-hosted betterrewards instance, e.g. https://rewards.acme.com.
   * Defaults to the Config Plugin's `instanceUrl`.
   */
  instanceUrl?: string;
  /** Optional pre-configured client (takes precedence over `instanceUrl` and other client options). */
  client?: BetterRewardsClient;
  /**
   * The signed-in user's id, the one the app gives StoreKit `appAccountToken`, Play
   * `obfuscatedAccountId` or RevenueCat: `userId={user?.id}`. The SDK binds the user, and keeps a
   * referral from counting for the next user of the phone. Undefined = not known (yet), null =
   * signed out. Leave it out for guest ids that change at sign-up.
   */
  userId?: string | null;
  /** When the user's account was created: one made within the last hour counts as a sign-up. */
  userCreatedAt?: string | number | Date | null;
  /** Pass `Linking` from `react-native` or `expo-linking` to capture Universal Links and App Links automatically. */
  linking?: LinkingLike;
  /**
   * Pass `Purchases` from `react-native-purchases` to sync `betterrewards_referral` automatically.
   * A failed sync (e.g. before `Purchases.configure`) is retried on the next `refresh()`.
   */
  revenueCat?: RevenueCatLike;
  /**
   * Capture Android Play Install Referrer on launch (safe no-op on iOS). Defaults to the Config
   * Plugin's `androidInstallReferrer`, or true.
   */
  captureInstallReferrer?: boolean;
  children?: ReactNode;
} & Omit<BetterRewardsExpoOptions, "instanceUrl">;

/** Explicit provider props win over the Config Plugin's options. */
export function resolveProviderOptions(
  props: {
    instanceUrl?: string;
    captureInstallReferrer?: boolean;
    linkDomains?: readonly string[];
  },
  plugin: BetterRewardsPluginConfig | null,
): {
  instanceUrl: string | undefined;
  captureInstallReferrer: boolean;
  linkDomains: readonly string[];
} {
  return {
    instanceUrl: props.instanceUrl || plugin?.instanceUrl,
    captureInstallReferrer: props.captureInstallReferrer ?? plugin?.androidInstallReferrer ?? true,
    linkDomains: props.linkDomains ?? plugin?.linkDomains ?? [],
  };
}

export type ProviderSessionCallbacks = {
  onClickId(clickId: string | null): void;
  onReferral(referral: Referral | null): void;
  onReady(): void;
};

/** A promise resolved from outside. */
function deferred() {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    settle = done;
  });
  return { promise, resolve: () => settle?.() };
}

/** Waits between attempts to set the RevenueCat attribute after a failure; then it waits for a sync. */
const REVENUECAT_RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000, 60_000];
/** Waits between attempts to load the referral's partner and offers after one got nothing. */
const REFERRAL_RETRY_DELAYS_MS = [3_000, 10_000, 30_000];

/**
 * Pure controller backing `<BetterRewardsProvider>`: allocates no subscriptions until `start()`
 * runs inside `useEffect`, and coordinates deduplicated RevenueCat syncing and race protection.
 */
export function createProviderController(client: BetterRewardsClient, revenueCat?: RevenueCatLike) {
  let active = false;
  let callbacks: ProviderSessionCallbacks | null = null;
  let syncSeq = 0;
  // undefined: never synced (or the last sync failed), so the next sync sets the attribute.
  let lastRevenueCatId: string | null | undefined = null;
  let inFlightSync: { clickId: string | null; promise: Promise<void> } | null = null;
  let revenueCatRetry: ReturnType<typeof setTimeout> | null = null;
  let revenueCatFailures = 0;
  let referralRetry: ReturnType<typeof setTimeout> | null = null;
  let referralFailures = 0;
  // What the app calls before the provider has started (effects of children run first) waits:
  // the copied link for the links that opened the app, the user also for reports still to be sent.
  const captured = deferred();
  const started = deferred();
  let user: string | null = null;
  let userTurn: Promise<unknown> = started.promise;

  function cancelRevenueCatRetry(): void {
    if (revenueCatRetry) clearTimeout(revenueCatRetry);
    revenueCatRetry = null;
  }

  /**
   * Sets the RevenueCat attribute. A failure (most often `Purchases.configure()` not having run
   * yet) is forgotten so the next sync sends it again, and a sync is scheduled with backoff, so a
   * referral reaches RevenueCat before the purchase without waiting for `refresh()` or a restart.
   */
  function setRevenueCatReferral(value: string | null): void {
    if (!revenueCat) return;
    cancelRevenueCatRetry();
    lastRevenueCatId = value;
    void Promise.resolve()
      .then(() => revenueCat.setAttributes({ betterrewards_referral: value }))
      .then(
        () => {
          if (lastRevenueCatId === value) revenueCatFailures = 0;
        },
        () => {
          if (lastRevenueCatId !== value) return;
          lastRevenueCatId = undefined;
          const delay = REVENUECAT_RETRY_DELAYS_MS[revenueCatFailures++];
          if (!active || delay === undefined) return;
          revenueCatRetry = setTimeout(() => {
            revenueCatRetry = null;
            if (active) void sync().catch(() => null);
          }, delay);
        },
      );
  }

  /** Offline when the app started, the paywall would keep the regular price until a restart. */
  function retryReferral(failed: boolean): void {
    if (referralRetry) clearTimeout(referralRetry);
    referralRetry = null;
    const delay = failed ? REFERRAL_RETRY_DELAYS_MS[referralFailures++] : undefined;
    if (!failed) referralFailures = 0;
    if (delay === undefined) return;
    referralRetry = setTimeout(() => {
      referralRetry = null;
      if (active) void sync().catch(() => null);
    }, delay);
  }

  async function sync(knownClickId?: string | null): Promise<void> {
    const nextClickId = knownClickId !== undefined ? knownClickId : await client.getClickId();
    if (!active || !callbacks) return;

    if (inFlightSync && inFlightSync.clickId === nextClickId) {
      return inFlightSync.promise;
    }

    const seq = ++syncSeq;
    const targetCallbacks = callbacks;
    const run = (async () => {
      targetCallbacks.onClickId(nextClickId);
      if (!nextClickId) {
        targetCallbacks.onReferral(null);
        if (lastRevenueCatId !== null) setRevenueCatReferral(null);
        return;
      }
      if (lastRevenueCatId !== nextClickId) setRevenueCatReferral(nextClickId);
      const nextReferral = await client.getReferral();
      if (!active || syncSeq !== seq) return;
      targetCallbacks.onReferral(nextReferral);
      retryReferral(nextReferral === null);
    })();

    inFlightSync = { clickId: nextClickId, promise: run };
    try {
      await run;
    } finally {
      if (inFlightSync?.promise === run) {
        inFlightSync = null;
      }
    }
  }

  return {
    sync,
    async applyCode(code: string, options?: { userId?: string }) {
      const result = await client.applyCode(code, { userId: options?.userId ?? user ?? undefined });
      await sync(result.attributionId);
      return result;
    },
    async applyCopiedLink(options?: { userId?: string }) {
      await captured.promise;
      const result = await client.applyCopiedLink({
        userId: options?.userId ?? user ?? undefined,
      });
      if (result) await sync(result.attributionId);
      return result;
    },
    identify(userId: string | null, options?: { signup?: boolean }) {
      return client.identify(userId, options);
    },
    /**
     * The provider's `userId` as it renders. Undefined at first means the session is still
     * loading, and changes nothing; after a user, it means they signed out.
     */
    async userChanged(
      userId: string | null | undefined,
      options?: { createdAt?: string | number | null },
    ) {
      if (userId === undefined && user === null) return;
      user = userId?.trim() || null;
      const next = user;
      const before = userTurn;
      const run = (async () => {
        await before;
        await client.setUser(next, options).catch(() => null);
      })();
      userTurn = run;
      await run;
    },
    async reportPurchases(...args: Parameters<BetterRewardsClient["reportPurchases"]>) {
      await userTurn;
      return client.reportPurchases(...args);
    },
    async clearAttribution() {
      await client.clearAttribution();
      await sync(null);
    },
    start(
      startOptions: { linking?: LinkingLike; captureInstallReferrer: boolean },
      nextCallbacks: ProviderSessionCallbacks,
    ) {
      active = true;
      callbacks = nextCallbacks;

      const unsubscribe = client.subscribe((nextId) => {
        if (!active) return;
        void sync(nextId);
      });

      const subscription = startOptions.linking
        ? startOptions.linking.addEventListener("url", ({ url }) => {
            if (active && url) void client.captureUrl(url);
          })
        : null;

      const readyPromise = (async () => {
        if (startOptions.linking) {
          try {
            const initialUrl = await startOptions.linking.getInitialURL();
            if (active && initialUrl) await client.captureUrl(initialUrl);
          } catch {
            // Ignore linking failures so app startup is never blocked.
          }
        }
        if (startOptions.captureInstallReferrer && active) {
          await client.captureInstallReferrer().catch(() => null);
        }
        captured.resolve();
        // The paywall waits for this: what is left over from last time comes after it.
        await sync();
        if (active) nextCallbacks.onReady();
        // What failed last time (offline, timeout) is retried on each start. Reports first: each
        // carries the referral it was made with, which a binding made only now, after the purchase,
        // could no longer claim.
        if (active) await client.retryPendingReports().catch(() => null);
        started.resolve();
        if (active) await client.retryPendingIdentify().catch(() => null);
      })();

      return {
        readyPromise,
        stop() {
          active = false;
          callbacks = null;
          cancelRevenueCatRetry();
          retryReferral(false);
          unsubscribe();
          if (typeof subscription === "function") {
            subscription();
          } else {
            subscription?.remove();
          }
        },
      };
    },
  };
}

/** Convenience helper that creates and starts a provider controller in one step. */
export function createProviderSession(
  options: {
    client: BetterRewardsClient;
    linking?: LinkingLike;
    revenueCat?: RevenueCatLike;
    captureInstallReferrer: boolean;
  },
  callbacks: ProviderSessionCallbacks,
) {
  const controller = createProviderController(options.client, options.revenueCat);
  const handle = controller.start(
    {
      linking: options.linking,
      captureInstallReferrer: options.captureInstallReferrer,
    },
    callbacks,
  );
  return {
    readyPromise: handle.readyPromise,
    sync: (knownClickId?: string | null) => controller.sync(knownClickId),
    applyCode: (code: string, applyOptions?: { userId?: string }) =>
      controller.applyCode(code, applyOptions),
    applyCopiedLink: (applyOptions?: { userId?: string }) =>
      controller.applyCopiedLink(applyOptions),
    identify: (userId: string | null, identifyOptions?: { signup?: boolean }) =>
      controller.identify(userId, identifyOptions),
    userChanged: (userId: string | null | undefined, userOptions?: { createdAt?: string }) =>
      controller.userChanged(userId, userOptions),
    reportPurchases: (...args: Parameters<BetterRewardsClient["reportPurchases"]>) =>
      controller.reportPurchases(...args),
    clearAttribution: () => controller.clearAttribution(),
    stop: () => handle.stop(),
  };
}

const BetterRewardsContext = createContext<BetterRewardsContextValue | null>(null);

export function BetterRewardsProvider(props: BetterRewardsProviderProps): ReactNode {
  const {
    client: providedClient,
    instanceUrl,
    params,
    linkDomains,
    storage,
    platform,
    fetch: fetchImpl,
    timeoutMs,
    now,
    linking,
    revenueCat,
    userId,
    userCreatedAt,
    children,
  } = props;

  const pluginConfig = useMemo(() => readPluginConfig(), []);
  const resolved = resolveProviderOptions(
    { instanceUrl, captureInstallReferrer: props.captureInstallReferrer, linkDomains },
    pluginConfig,
  );
  const { instanceUrl: resolvedUrl, captureInstallReferrer } = resolved;

  const paramsKey = (params ?? []).join(",");
  const linkDomainsKey = resolved.linkDomains.join(",");
  // Read once: an inline adapter or clock must not recreate the client on every render, which
  // would restart capture and refetch the referral in a loop.
  const [mountOptions] = useState(() => ({ storage, fetch: fetchImpl, now }));
  const client = useMemo(() => {
    if (providedClient) return providedClient;
    if (!resolvedUrl) {
      throw new Error(
        "BetterRewardsProvider requires `instanceUrl` (as a prop or in the Config Plugin) or `client`.",
      );
    }
    return createBetterRewardsClient({
      instanceUrl: resolvedUrl,
      params: paramsKey ? paramsKey.split(",") : undefined,
      linkDomains: linkDomainsKey ? linkDomainsKey.split(",") : undefined,
      storage: mountOptions.storage,
      platform,
      fetch: mountOptions.fetch,
      timeoutMs,
      now: mountOptions.now,
    });
  }, [providedClient, resolvedUrl, paramsKey, linkDomainsKey, mountOptions, platform, timeoutMs]);

  const [clickId, setClickId] = useState<string | null>(null);
  const [referral, setReferral] = useState<Referral | null>(null);
  const [ready, setReady] = useState(false);

  const controller = useMemo(
    () => createProviderController(client, revenueCat),
    [client, revenueCat],
  );

  useEffect(() => {
    const handle = controller.start(
      { linking, captureInstallReferrer },
      {
        onClickId: setClickId,
        onReferral: setReferral,
        onReady: () => setReady(true),
      },
    );
    return () => {
      handle.stop();
    };
  }, [controller, linking, captureInstallReferrer]);

  // A Date is a new object on every render; its time is not.
  const createdAt = userCreatedAt instanceof Date ? userCreatedAt.getTime() : userCreatedAt;
  useEffect(() => {
    void controller.userChanged(userId, { createdAt });
  }, [controller, userId, createdAt]);

  const applyCode = useCallback(
    (code: string, options?: { userId?: string }) => controller.applyCode(code, options),
    [controller],
  );

  const applyCopiedLink = useCallback(
    (options?: { userId?: string }) => controller.applyCopiedLink(options),
    [controller],
  );

  const identify = useCallback(
    (id: string | null, options?: { signup?: boolean }) => controller.identify(id, options),
    [controller],
  );

  const clearAttribution = useCallback(() => controller.clearAttribution(), [controller]);

  const reportConversion = useCallback<BetterRewardsClient["reportConversion"]>(
    (input) => client.reportConversion(input),
    [client],
  );

  const reportPurchases = useCallback<BetterRewardsClient["reportPurchases"]>(
    (purchases, options) => controller.reportPurchases(purchases, options),
    [controller],
  );

  const offerFor = useCallback<BetterRewardsContextValue["offerFor"]>(
    (product) => client.offerFor(referral, product),
    [client, referral],
  );

  const getPurchaseAttribution = useCallback<BetterRewardsContextValue["getPurchaseAttribution"]>(
    (input) => client.getPurchaseAttribution(input),
    [client],
  );

  const refresh = useCallback(async () => {
    await client.retryPendingReports().catch(() => null);
    await client.retryPendingIdentify().catch(() => null);
    await controller.sync();
  }, [client, controller]);

  const value = useMemo<BetterRewardsContextValue>(
    () => ({
      client,
      clickId,
      referral,
      ready,
      applyCode,
      applyCopiedLink,
      identify,
      clearAttribution,
      reportConversion,
      reportPurchases,
      offerFor,
      getPurchaseAttribution,
      refresh,
    }),
    [
      client,
      clickId,
      referral,
      ready,
      applyCode,
      applyCopiedLink,
      identify,
      clearAttribution,
      reportConversion,
      reportPurchases,
      offerFor,
      getPurchaseAttribution,
      refresh,
    ],
  );

  return createElement(BetterRewardsContext.Provider, { value }, children);
}

export function useBetterRewards(): BetterRewardsContextValue {
  const ctx = useContext(BetterRewardsContext);
  if (!ctx) {
    throw new Error("useBetterRewards must be used inside a <BetterRewardsProvider>.");
  }
  return ctx;
}
