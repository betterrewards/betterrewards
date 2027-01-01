import type { Database } from "../db/index";
import { settings } from "../db/schema/index";
import {
  type AppLinkSettings,
  MAX_CERT_FINGERPRINTS,
  normalizeAppStoreId,
  normalizeBundleId,
  normalizeFingerprint,
  normalizePackageName,
  normalizeScheme,
  normalizeTeamId,
} from "../../lib/app-links";
import { recordAudit } from "./audit";
import { ServiceError } from "./errors";

// The owner's mobile app, for links on TRACKING_DOMAIN: the instance serves the Universal Links
// and App Links files there and sends phone visitors of short links to the app or its store.

export async function getAppLinkSettings(db: Pick<Database, "select">): Promise<AppLinkSettings> {
  const [row] = await db
    .select({
      iosTeamId: settings.iosTeamId,
      iosBundleId: settings.iosBundleId,
      appStoreId: settings.appStoreId,
      androidPackageName: settings.androidPackageName,
      androidCertFingerprints: settings.androidCertFingerprints,
      appUrlScheme: settings.appUrlScheme,
    })
    .from(settings);
  return appLinkSettingsOf(row);
}

export type AppPlatform = "ios" | "android";

/**
 * The phones a partner's short link takes to the app, or to its store page, instead of the
 * website: the program sends phones to the app, and the link is on the domain that can.
 */
export function shortLinkApps(input: {
  appLinks: boolean;
  trackingDomain: string | null;
  app: Pick<typeof settings.$inferSelect, "appStoreId" | "androidPackageName"> | null | undefined;
}): AppPlatform[] {
  if (!input.appLinks || !input.trackingDomain) return [];
  return [
    ...(input.app?.appStoreId ? (["ios"] as const) : []),
    ...(input.app?.androidPackageName ? (["android"] as const) : []),
  ];
}

/** The app link settings in a settings row (say, the one a page load already read). */
export function appLinkSettingsOf(
  row:
    | Pick<
        typeof settings.$inferSelect,
        | "iosTeamId"
        | "iosBundleId"
        | "appStoreId"
        | "androidPackageName"
        | "androidCertFingerprints"
        | "appUrlScheme"
      >
    | null
    | undefined,
): AppLinkSettings {
  return {
    iosTeamId: row?.iosTeamId ?? null,
    iosBundleId: row?.iosBundleId ?? null,
    appStoreId: row?.appStoreId ?? null,
    androidPackageName: row?.androidPackageName ?? null,
    androidCertFingerprints: row?.androidCertFingerprints ?? [],
    appUrlScheme: row?.appUrlScheme ?? null,
  };
}

export type AppLinkSettingsInput = {
  iosTeamId: string | null;
  iosBundleId: string | null;
  appStoreId: string | null;
  androidPackageName: string | null;
  androidCertFingerprints: string[];
  appUrlScheme: string | null;
};

/** An empty value clears the field; anything else must be valid. */
function field(
  value: string | null,
  normalize: (value: string) => string | null,
  code: string,
  message: string,
): string | null {
  if (!value?.trim()) return null;
  const normalized = normalize(value);
  if (!normalized) throw new ServiceError(code, message, 400);
  return normalized;
}

/** Validates and normalizes the owner's input; throws a ServiceError naming the bad field. */
export function parseAppLinkSettings(input: AppLinkSettingsInput): AppLinkSettings {
  const iosTeamId = field(
    input.iosTeamId,
    normalizeTeamId,
    "invalid_team_id",
    "The Team ID is 10 letters and digits, e.g. ABCDE12345",
  );
  const iosBundleId = field(
    input.iosBundleId,
    normalizeBundleId,
    "invalid_bundle_id",
    "Use the bundle ID from Xcode, e.g. com.acme.app",
  );
  const appStoreId = field(
    input.appStoreId,
    normalizeAppStoreId,
    "invalid_app_store_id",
    "Use the number from the App Store link, e.g. 1234567890",
  );
  const androidPackageName = field(
    input.androidPackageName,
    normalizePackageName,
    "invalid_package_name",
    "Use the application ID, e.g. com.acme.app",
  );
  const appUrlScheme = field(
    input.appUrlScheme,
    normalizeScheme,
    "invalid_scheme",
    'Use the scheme alone, e.g. "acme" (not http or https)',
  );

  const fingerprints: string[] = [];
  for (const raw of input.androidCertFingerprints) {
    if (!raw.trim()) continue;
    const fingerprint = normalizeFingerprint(raw);
    if (!fingerprint) {
      throw new ServiceError(
        "invalid_fingerprint",
        `Not a SHA-256 fingerprint: ${raw.trim().slice(0, 24)}…`,
        400,
      );
    }
    if (!fingerprints.includes(fingerprint)) fingerprints.push(fingerprint);
  }
  if (fingerprints.length > MAX_CERT_FINGERPRINTS) {
    throw new ServiceError(
      "too_many_fingerprints",
      `At most ${MAX_CERT_FINGERPRINTS} fingerprints`,
      400,
    );
  }

  // Universal Links need both halves of the app id; App Links need the package they verify.
  if (Boolean(iosTeamId) !== Boolean(iosBundleId)) {
    throw new ServiceError("ios_incomplete", "Enter both the Team ID and the bundle ID", 400);
  }
  if (fingerprints.length > 0 && !androidPackageName) {
    throw new ServiceError(
      "android_incomplete",
      "Enter the package name the fingerprints belong to",
      400,
    );
  }

  return {
    iosTeamId,
    iosBundleId,
    appStoreId,
    androidPackageName,
    androidCertFingerprints: fingerprints,
    appUrlScheme,
  };
}

export async function saveAppLinkSettings(
  db: Database,
  input: { values: AppLinkSettingsInput; actorUserId: string },
): Promise<AppLinkSettings> {
  const values = parseAppLinkSettings(input.values);
  await db
    .insert(settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: [settings.tenantId, settings.id], set: values });
  await recordAudit(db, {
    type: "links.app_saved",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
    data: values,
  });
  return values;
}
