// Client-safe helpers for the owner's mobile app on the short-link domain (TRACKING_DOMAIN):
// validating the app's identifiers, the Universal Links / App Links files served there, and
// store links. None of these values is secret: they are all public in the stores.

export type AppLinkSettings = {
  /** Apple Developer Team ID, e.g. ABCDE12345. */
  iosTeamId: string | null;
  /** e.g. com.acme.app */
  iosBundleId: string | null;
  /** Numeric App Store id, e.g. 1234567890 (apps.apple.com/app/id1234567890). */
  appStoreId: string | null;
  /** e.g. com.acme.app */
  androidPackageName: string | null;
  /** SHA-256 signing certificate fingerprints, AA:BB:… uppercase. */
  androidCertFingerprints: string[];
  /** Custom URL scheme without "://", e.g. "acme". */
  appUrlScheme: string | null;
};

export const EMPTY_APP_LINK_SETTINGS: AppLinkSettings = {
  iosTeamId: null,
  iosBundleId: null,
  appStoreId: null,
  androidPackageName: null,
  androidCertFingerprints: [],
  appUrlScheme: null,
};

/** Play App Signing and the upload key, plus room for a rotation or a second build. */
export const MAX_CERT_FINGERPRINTS = 5;

const TEAM_ID = /^[A-Z0-9]{10}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const APP_STORE_ID = /^[1-9]\d{5,11}$/;
const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SCHEME = /^[a-z][a-z0-9+.-]{1,31}$/;
/** Schemes that belong to the system or the web, never to one app. */
const RESERVED_SCHEMES = new Set([
  "about",
  "data",
  "file",
  "ftp",
  "http",
  "https",
  "intent",
  "itms-apps",
  "itms-services",
  "javascript",
  "mailto",
  "market",
  "sms",
  "tel",
]);

export function normalizeTeamId(value: string): string | null {
  const id = value.trim().toUpperCase();
  return TEAM_ID.test(id) ? id : null;
}

export function normalizeBundleId(value: string): string | null {
  const id = value.trim();
  return id.length <= 155 && BUNDLE_ID.test(id) ? id : null;
}

/** Accepts the number, "id1234567890", or an App Store URL that ends with it. */
export function normalizeAppStoreId(value: string): string | null {
  const trimmed = value.trim();
  const match = /(?:^|\/id|^id)(\d+)(?:[/?#].*)?$/.exec(trimmed);
  const id = match?.[1] ?? null;
  return id && APP_STORE_ID.test(id) ? id : null;
}

export function normalizePackageName(value: string): string | null {
  const name = value.trim();
  return name.length <= 150 && PACKAGE_NAME.test(name) ? name : null;
}

/** Accepts 64 hex digits with or without colons; returns AA:BB:… uppercase. */
export function normalizeFingerprint(value: string): string | null {
  const hex = value.trim().replace(/[\s:]/g, "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return null;
  return (hex.match(/../g) ?? []).join(":");
}

/** Accepts "acme" or "acme://"; lowercase letters, digits, +, - and . */
export function normalizeScheme(value: string): string | null {
  const scheme = value
    .trim()
    .toLowerCase()
    .replace(/:(\/\/)?$/, "");
  return SCHEME.test(scheme) && !RESERVED_SCHEMES.has(scheme) ? scheme : null;
}

/** Splits a pasted list of fingerprints (one per line, or separated by commas or spaces). */
export function splitFingerprints(value: string): string[] {
  return value.split(/[\s,;]+/).filter(Boolean);
}

/** Phones are sent to the App Store (via the link page) once its id is known. */
export const iosReady = (settings: AppLinkSettings) => Boolean(settings.appStoreId);
/** Phones are sent to Google Play once the package name is known. */
export const androidReady = (settings: AppLinkSettings) => Boolean(settings.androidPackageName);

/**
 * The apple-app-site-association file for TRACKING_DOMAIN: every short link opens the app,
 * except the bare domain (it leads to the website) and the well-known files themselves.
 */
export function appleAppSiteAssociation(settings: AppLinkSettings) {
  if (!settings.iosTeamId || !settings.iosBundleId) return null;
  return {
    applinks: {
      details: [
        {
          appIDs: [`${settings.iosTeamId}.${settings.iosBundleId}`],
          components: [
            { "/": "/", exclude: true, comment: "The bare domain leads to the website" },
            { "/": "/.well-known/*", exclude: true },
            { "/": "/*", comment: "Referral short links" },
          ],
        },
      ],
    },
  };
}

/** The Digital Asset Links file (assetlinks.json) that verifies Android App Links. */
export function assetLinks(settings: AppLinkSettings) {
  if (!settings.androidPackageName || settings.androidCertFingerprints.length === 0) return null;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: settings.androidPackageName,
        sha256_cert_fingerprints: settings.androidCertFingerprints,
      },
    },
  ];
}

export const appStoreUrl = (appStoreId: string) => `https://apps.apple.com/app/id${appStoreId}`;

/**
 * The Play Store listing. `referrer` reaches the app on its first launch through the Play
 * Install Referrer API, which the Expo SDK reads.
 */
export function playStoreUrl(packageName: string, referrer?: string): string {
  const url = new URL("https://play.google.com/store/apps/details");
  url.searchParams.set("id", packageName);
  if (referrer) url.searchParams.set("referrer", referrer);
  return url.toString();
}
