export type BetterRewardsPluginProps = {
  /** Base URL of your self-hosted betterrewards instance, e.g. https://rewards.your-app.com */
  instanceUrl?: string;
  /** Domains for iOS Universal Links / Android App Links (e.g. ["applinks:your-app.com"]). */
  associatedDomains?: string[];
  /** Enable Google Play Install Referrer integration on Android (default: true). */
  androidInstallReferrer?: boolean;
};

type ExpoAppConfig = {
  ios?: {
    associatedDomains?: string[];
    [key: string]: unknown;
  };
  android?: {
    intentFilters?: unknown[];
    [key: string]: unknown;
  };
  extra?: Record<string, unknown>;
  [key: string]: unknown;
};

/**
 * Expo Config Plugin for @betterrewards/expo.
 * Wires iOS Universal Links (associatedDomains) and exposes plugin options in Expo config `extra`.
 * Android Play Install Referrer dependency is automatically linked via `android/build.gradle`.
 */
export default function withBetterRewards(
  config: ExpoAppConfig,
  props: BetterRewardsPluginProps = {},
): ExpoAppConfig {
  const existingDomains = config.ios?.associatedDomains ?? [];
  const nextDomains = [...new Set([...existingDomains, ...(props.associatedDomains ?? [])])];

  return {
    ...config,
    ios: {
      ...config.ios,
      ...(nextDomains.length > 0 ? { associatedDomains: nextDomains } : {}),
    },
    extra: {
      ...config.extra,
      betterrewards: {
        instanceUrl: props.instanceUrl ?? null,
        androidInstallReferrer: props.androidInstallReferrer ?? true,
      },
    },
  };
}
