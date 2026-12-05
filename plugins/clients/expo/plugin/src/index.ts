export type BetterRewardsPluginProps = {
  /**
   * Base URL of your self-hosted betterrewards instance, e.g. https://rewards.your-app.com.
   * `BetterRewardsProvider` uses it when it gets no `instanceUrl` prop.
   */
  instanceUrl?: string;
  /**
   * Domains for both iOS Universal Links and Android App Links (e.g. ["your-app.com", "go.your-app.com"]).
   * Automatically configures iOS `associatedDomains` and Android `intentFilters` (`autoVerify: true`).
   */
  domains?: string[];
  /** Explicit iOS Associated Domains (e.g. ["applinks:your-app.com"]). Merged with `domains`. */
  associatedDomains?: string[];
  /**
   * The instance's short-link domain (its TRACKING_DOMAIN, e.g. "go.your-app.com"). Added to the
   * Universal Links and App Links domains, and `BetterRewardsProvider` records a click when a
   * short link `https://<trackingDomain>/<code>` opens the app.
   */
  trackingDomain?: string;
  /**
   * Read the Google Play Install Referrer on Android's first launch (default: true).
   * `BetterRewardsProvider` follows it unless `captureInstallReferrer` is passed.
   */
  androidInstallReferrer?: boolean;
};

type AndroidIntentFilter = {
  action?: string;
  autoVerify?: boolean;
  data?: Array<{ scheme?: string; host?: string; pathPrefix?: string }>;
  category?: string[];
  [key: string]: unknown;
};

type ExpoAppConfig = {
  ios?: {
    associatedDomains?: string[];
    [key: string]: unknown;
  };
  android?: {
    intentFilters?: AndroidIntentFilter[];
    [key: string]: unknown;
  };
  extra?: Record<string, unknown>;
  [key: string]: unknown;
};

const ASSOCIATED_DOMAIN_PREFIX = /^([a-z]+):(.+)$/i;

function cleanHost(input: string): string | null {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^applinks:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  return host.length > 0 ? host : null;
}

function normalizeAssociatedDomain(
  input: string,
): { entry: string; applinksHost: string | null } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    const host = cleanHost(trimmed);
    return host ? { entry: `applinks:${host}`, applinksHost: host } : null;
  }
  const match = ASSOCIATED_DOMAIN_PREFIX.exec(trimmed);
  if (match) {
    const service = match[1]?.toLowerCase() ?? "applinks";
    const host = cleanHost(match[2] ?? "");
    if (!host) return null;
    return {
      entry: `${service}:${host}`,
      applinksHost: service === "applinks" ? host : null,
    };
  }
  const host = cleanHost(trimmed);
  return host ? { entry: `applinks:${host}`, applinksHost: host } : null;
}

/**
 * Expo Config Plugin for @betterrewards/expo.
 * Wires iOS Universal Links (associatedDomains), Android App Links (intentFilters) for `domains`
 * and the instance's `trackingDomain`, and exposes plugin options in Expo config `extra`.
 * Android Play Install Referrer dependency is automatically linked via `android/build.gradle`.
 */
export default function withBetterRewards(
  config: ExpoAppConfig,
  props: BetterRewardsPluginProps = {},
): ExpoAppConfig {
  const trackingHost = props.trackingDomain ? cleanHost(props.trackingDomain) : null;
  const domainHosts = [
    ...new Set(
      [...(props.domains ?? []), ...(trackingHost ? [trackingHost] : [])]
        .map(cleanHost)
        .filter((host): host is string => host !== null),
    ),
  ];

  const normalizedAssociated = (props.associatedDomains ?? [])
    .map(normalizeAssociatedDomain)
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const androidHosts = [
    ...new Set([
      ...domainHosts,
      ...normalizedAssociated
        .map((item) => item.applinksHost)
        .filter((host): host is string => host !== null),
    ]),
  ];

  const existingDomains = config.ios?.associatedDomains ?? [];
  const nextDomains = [
    ...new Set([
      ...existingDomains,
      ...normalizedAssociated.map((item) => item.entry),
      ...domainHosts.map((host) => `applinks:${host}`),
    ]),
  ];

  const existingFilters = config.android?.intentFilters ?? [];
  const existingHosts = new Set(
    existingFilters.flatMap((filter) =>
      (filter.data ?? []).map((item) => item.host?.toLowerCase()).filter(Boolean),
    ),
  );
  const newAndroidHosts = androidHosts.filter((host) => !existingHosts.has(host));
  const nextIntentFilters: AndroidIntentFilter[] =
    newAndroidHosts.length > 0
      ? [
          ...existingFilters,
          {
            action: "VIEW",
            autoVerify: true,
            data: newAndroidHosts.map((host) => ({ scheme: "https", host })),
            category: ["BROWSABLE", "DEFAULT"],
          },
        ]
      : existingFilters;

  return {
    ...config,
    ios: {
      ...config.ios,
      ...(nextDomains.length > 0 ? { associatedDomains: nextDomains } : {}),
    },
    android: {
      ...config.android,
      ...(nextIntentFilters.length > 0 ? { intentFilters: nextIntentFilters } : {}),
    },
    extra: {
      ...config.extra,
      betterrewards: {
        instanceUrl: props.instanceUrl ?? null,
        androidInstallReferrer: props.androidInstallReferrer ?? true,
        ...(trackingHost ? { linkDomains: [trackingHost] } : {}),
      },
    },
  };
}
