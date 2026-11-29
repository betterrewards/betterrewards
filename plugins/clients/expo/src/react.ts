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
import { type BetterRewardsClient, createBetterRewardsClient } from "./client";
import type {
  BetterRewardsExpoOptions,
  LinkingLike,
  MobilePlatform,
  PurchaseAttribution,
  Referral,
  RevenueCatLike,
} from "./types";

export type BetterRewardsContextValue = {
  client: BetterRewardsClient;
  /** Currently active, unexpired click id (if any). */
  clickId: string | null;
  /** Partner display name, discount details, and shared mobile offer IDs (if attributed). */
  referral: Referral | null;
  /** True once initial storage, deep link, and Play Install Referrer checks have completed. */
  ready: boolean;
  /** Manually apply a partner code (e.g. entered on onboarding or paywall). */
  applyCode: (code: string) => Promise<string | null>;
  /** Bind your own app user UUID / account ID when you already occupy appAccountToken / obfuscatedAccountId. */
  bindExternalAccount: BetterRewardsClient["bindExternalAccount"];
  /** Report an Apple StoreKit 2 transactionId for immediate server-verified attribution & commission booking. */
  reportAppleTransaction: BetterRewardsClient["reportAppleTransaction"];
  /** Fetch StoreKit 2 or Google Play Billing attribution + discount offer parameters in one call. */
  getPurchaseAttribution: (params?: {
    platform?: MobilePlatform;
    productId?: string;
    offerId?: string;
  }) => Promise<PurchaseAttribution | null>;
  /** Re-read stored attribution and refresh referral metadata from the instance. */
  refresh: () => Promise<void>;
};

export type BetterRewardsProviderProps = {
  /** Base URL of your self-hosted betterrewards instance, e.g. https://rewards.acme.com */
  instanceUrl?: string;
  /** Optional pre-configured client (takes precedence over `instanceUrl` and other client options). */
  client?: BetterRewardsClient;
  /** Pass `Linking` from `react-native` or `expo-linking` to capture Universal Links and App Links automatically. */
  linking?: LinkingLike;
  /** Pass `Purchases` from `react-native-purchases` to sync `betterrewards_referral` automatically. */
  revenueCat?: RevenueCatLike;
  /** Capture Android Play Install Referrer on launch (default: true; safe no-op on iOS). */
  captureInstallReferrer?: boolean;
  children?: ReactNode;
} & Omit<BetterRewardsExpoOptions, "instanceUrl">;

const BetterRewardsContext = createContext<BetterRewardsContextValue | null>(null);

export function BetterRewardsProvider(props: BetterRewardsProviderProps): ReactNode {
  const {
    client: providedClient,
    instanceUrl,
    params,
    storage,
    platform,
    fetch: fetchImpl,
    timeoutMs,
    now,
    linking,
    revenueCat,
    captureInstallReferrer = true,
    children,
  } = props;

  const paramsKey = (params ?? []).join(",");
  const client = useMemo(() => {
    if (providedClient) return providedClient;
    if (!instanceUrl) {
      throw new Error("BetterRewardsProvider requires either `instanceUrl` or `client`.");
    }
    return createBetterRewardsClient({
      instanceUrl,
      params: paramsKey ? paramsKey.split(",") : undefined,
      storage,
      platform,
      fetch: fetchImpl,
      timeoutMs,
      now,
    });
  }, [providedClient, instanceUrl, paramsKey, storage, platform, fetchImpl, timeoutMs, now]);

  const [clickId, setClickId] = useState<string | null>(null);
  const [referral, setReferral] = useState<Referral | null>(null);
  const [ready, setReady] = useState(false);

  const sync = useCallback(
    async (knownClickId?: string | null) => {
      const nextClickId = knownClickId !== undefined ? knownClickId : await client.getClickId();
      setClickId(nextClickId);
      if (!nextClickId) {
        setReferral(null);
        return;
      }
      if (revenueCat) {
        void Promise.resolve(
          revenueCat.setAttributes({ betterrewards_referral: nextClickId }),
        ).catch(() => {});
      }
      const nextReferral = await client.getReferral();
      setReferral(nextReferral);
    },
    [client, revenueCat],
  );

  useEffect(() => {
    let active = true;
    const unsubscribe = client.subscribe((nextId) => {
      if (!active) return;
      void sync(nextId);
    });

    const subscription = linking
      ? linking.addEventListener("url", ({ url }) => {
          if (active && url) void client.captureUrl(url);
        })
      : null;

    void (async () => {
      if (linking) {
        try {
          const initialUrl = await linking.getInitialURL();
          if (active && initialUrl) await client.captureUrl(initialUrl);
        } catch {
          // Ignore linking failures so app startup is never blocked.
        }
      }
      if (captureInstallReferrer && active) {
        await client.captureInstallReferrer().catch(() => null);
      }
      if (!active) return;
      await sync();
      if (active) setReady(true);
    })();

    return () => {
      active = false;
      unsubscribe();
      if (typeof subscription === "function") {
        subscription();
      } else {
        subscription?.remove();
      }
    };
  }, [client, linking, captureInstallReferrer, sync]);

  const applyCode = useCallback(
    async (code: string) => {
      const id = await client.applyCode(code);
      await sync(id);
      return id;
    },
    [client, sync],
  );

  const bindExternalAccount = useCallback<BetterRewardsClient["bindExternalAccount"]>(
    (input) => client.bindExternalAccount(input),
    [client],
  );

  const reportAppleTransaction = useCallback<BetterRewardsClient["reportAppleTransaction"]>(
    (transactionId) => client.reportAppleTransaction(transactionId),
    [client],
  );

  const getPurchaseAttribution = useCallback<BetterRewardsContextValue["getPurchaseAttribution"]>(
    (input) => client.getPurchaseAttribution(input),
    [client],
  );

  const refresh = useCallback(async () => {
    await sync();
  }, [sync]);

  const value = useMemo<BetterRewardsContextValue>(
    () => ({
      client,
      clickId,
      referral,
      ready,
      applyCode,
      bindExternalAccount,
      reportAppleTransaction,
      getPurchaseAttribution,
      refresh,
    }),
    [
      client,
      clickId,
      referral,
      ready,
      applyCode,
      bindExternalAccount,
      reportAppleTransaction,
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
