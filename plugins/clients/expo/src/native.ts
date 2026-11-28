import type { MobilePlatform, PlayInstallReferrer } from "./types";

export type BetterRewardsNativeModule = {
  /** Native platform reported by the Expo module, when running inside an iOS or Android build. */
  platform?: MobilePlatform;
  /** Android only: reads the Google Play Install Referrer string once on first launch. */
  getInstallReferrerAsync(): Promise<PlayInstallReferrer | null>;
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

/**
 * Resolves the native Expo module when running inside an Expo build, or falls back to a safe
 * no-op implementation in web/Node/test environments.
 */
export function getNativeModule(): BetterRewardsNativeModule {
  const root: unknown = globalThis;
  if (!isRecord(root) || !isRecord(root.expo) || !isRecord(root.expo.modules)) {
    return fallbackModule;
  }
  const native = root.expo.modules.BetterRewardsExpo;
  if (!isRecord(native) || typeof native.getInstallReferrerAsync !== "function") {
    return fallbackModule;
  }
  const readReferrer = native.getInstallReferrerAsync;
  return {
    platform: readPlatform(native.platform),
    async getInstallReferrerAsync() {
      const value: unknown = await readReferrer.call(native);
      return isPlayInstallReferrer(value) ? value : null;
    },
  };
}
