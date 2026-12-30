import type { MobilePlatform, PlayInstallReferrer } from "./types.js";

export type BetterRewardsNativeModule = {
  /** Native platform reported by the Expo module, when running inside an iOS or Android build. */
  platform?: MobilePlatform;
  /** Android only: reads the Google Play Install Referrer string once on first launch. */
  getInstallReferrerAsync(): Promise<PlayInstallReferrer | null>;
  /**
   * iOS only: the copied text when it is a web address, on the first call after an install, else
   * null. iOS asks the user before it hands over what another app copied.
   */
  takeCopiedLinkAsync?(): Promise<string | null>;
};

const fallbackModule: BetterRewardsNativeModule = {
  async getInstallReferrerAsync() {
    return null;
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isPlayInstallReferrer = (value: unknown): value is PlayInstallReferrer =>
  isRecord(value) && typeof value.installReferrer === "string";

const readPlatform = (value: unknown): MobilePlatform | undefined =>
  value === "ios" || value === "android" ? value : undefined;

declare const require: ((id: string) => unknown) | undefined;

function loadReactNative(): unknown {
  return typeof require === "function" ? require("react-native") : null;
}

/**
 * React Native's `Platform.OS` when it is iOS or Android: the platform in Expo Go and builds
 * without this module's native code, where the module cannot report it.
 */
export function readReactNativePlatform(
  load: () => unknown = loadReactNative,
): MobilePlatform | undefined {
  try {
    const reactNative = load();
    if (!isRecord(reactNative) || !isRecord(reactNative.Platform)) return undefined;
    return readPlatform(reactNative.Platform.OS);
  } catch {
    return undefined;
  }
}

/**
 * Resolves the native Expo module when running inside an Expo build, or falls back to a safe
 * no-op implementation in Expo Go, web, Node and tests.
 */
export function getNativeModule(): BetterRewardsNativeModule {
  const root: unknown = globalThis;
  if (!isRecord(root) || !isRecord(root.expo) || !isRecord(root.expo.modules)) {
    return { ...fallbackModule, platform: readReactNativePlatform() };
  }
  const native = root.expo.modules.BetterRewardsExpo;
  if (!isRecord(native) || typeof native.getInstallReferrerAsync !== "function") {
    return { ...fallbackModule, platform: readReactNativePlatform() };
  }
  const readReferrer = native.getInstallReferrerAsync;
  const takeCopiedLink = native.takeCopiedLinkAsync;
  return {
    platform: readPlatform(native.platform) ?? readReactNativePlatform(),
    async getInstallReferrerAsync() {
      const value: unknown = await readReferrer.call(native);
      return isPlayInstallReferrer(value) ? value : null;
    },
    async takeCopiedLinkAsync() {
      const value: unknown =
        typeof takeCopiedLink === "function" ? await takeCopiedLink.call(native) : null;
      return typeof value === "string" ? value : null;
    },
  };
}

/** Options the Expo Config Plugin writes to `expo.extra.betterrewards` at build time. */
export type BetterRewardsPluginConfig = {
  instanceUrl?: string;
  androidInstallReferrer?: boolean;
  /** The instance's short-link domain, from the plugin's `trackingDomain`. */
  linkDomains?: string[];
};

function loadExpoConstants(): unknown {
  // Metro treats a require inside try/catch as optional, so apps without expo-constants still bundle.
  try {
    return typeof require === "function" ? require("expo-constants") : null;
  } catch {
    return null;
  }
}

function extraFromManifest(manifest: unknown): unknown {
  if (typeof manifest === "string") {
    try {
      return extraFromManifest(JSON.parse(manifest));
    } catch {
      return undefined;
    }
  }
  return isRecord(manifest) ? manifest.extra : undefined;
}

function extraFromConstants(mod: unknown): unknown {
  if (!isRecord(mod)) return undefined;
  const constants = isRecord(mod.default) ? mod.default : mod;
  if (isRecord(constants.expoConfig)) return constants.expoConfig.extra;
  return extraFromManifest(constants.manifest);
}

function extraFromNative(root: unknown): unknown {
  if (!isRecord(root) || !isRecord(root.expo) || !isRecord(root.expo.modules)) return undefined;
  const native = root.expo.modules.ExponentConstants;
  return isRecord(native) ? extraFromManifest(native.manifest) : undefined;
}

/**
 * Reads the options written by the Config Plugin, through `expo-constants` when the app has it,
 * otherwise from the embedded manifest of the native constants module. Returns null when the
 * plugin is not configured.
 */
export function readPluginConfig(
  load: () => unknown = loadExpoConstants,
  root: unknown = globalThis,
): BetterRewardsPluginConfig | null {
  for (const extra of [extraFromConstants(load()), extraFromNative(root)]) {
    if (!isRecord(extra) || !isRecord(extra.betterrewards)) continue;
    const { instanceUrl, androidInstallReferrer, linkDomains } = extra.betterrewards;
    const config: BetterRewardsPluginConfig = {};
    if (typeof instanceUrl === "string" && instanceUrl.trim()) config.instanceUrl = instanceUrl;
    if (typeof androidInstallReferrer === "boolean") {
      config.androidInstallReferrer = androidInstallReferrer;
    }
    if (Array.isArray(linkDomains)) {
      const domains = linkDomains.filter(
        (domain): domain is string => typeof domain === "string" && domain.trim() !== "",
      );
      if (domains.length > 0) config.linkDomains = domains;
    }
    if (Object.keys(config).length > 0) return config;
  }
  return null;
}
