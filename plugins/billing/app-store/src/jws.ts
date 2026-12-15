import { verify as cryptoVerify, type KeyObject, X509Certificate } from "node:crypto";

/**
 * Official Apple Root CA SHA-256 fingerprints (uppercase hex, no colons), verified from
 * https://www.apple.com/certificateauthority/AppleRootCA-G3.cer and AppleRootCA-G2.cer.
 */
export const APPLE_ROOT_CA_FINGERPRINTS: readonly string[] = [
  // CN=Apple Root CA - G3, OU=Apple Certification Authority, O=Apple Inc., C=US
  "63343ABFB89A6A03EBB57E9B3F5FA7BE7C4F5C756F3017B3A8C488C3653E9179",
  // CN=Apple Root CA - G2, OU=Apple Certification Authority, O=Apple Inc., C=US
  "C2B9B042DD57830E7D117DAC55AC8AE19407D38E41D88F3215BC3A890444A050",
];

export type AppleEnvironment = "Production" | "Sandbox";

export type AppleDecodedTransaction = {
  transactionId: string;
  originalTransactionId: string;
  bundleId: string;
  productId: string;
  type?: string;
  appAccountToken?: string;
  offerIdentifier?: string;
  offerType?: number;
  /** Price in milliunits (1/1000 of major unit), e.g. 9990 for $9.99 USD. */
  price?: number;
  currency?: string;
  purchaseDate?: number;
  originalPurchaseDate?: number;
  expiresDate?: number;
  revocationDate?: number;
  revocationReason?: number;
  environment?: AppleEnvironment;
  inAppOwnershipType?: string;
  transactionReason?: string;
  quantity?: number;
};

export type AppleDecodedRenewalInfo = {
  originalTransactionId: string;
  productId?: string;
  autoRenewProductId?: string;
  autoRenewStatus?: number;
  expirationIntent?: number;
  offerIdentifier?: string;
  environment?: AppleEnvironment;
};

export type AppleNotificationData = {
  appAppleId?: number;
  bundleId?: string;
  bundleVersion?: string;
  environment?: AppleEnvironment;
  signedTransactionInfo?: string;
  signedRenewalInfo?: string;
  status?: number;
};

export type AppleNotificationPayload = {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  version?: string;
  signedDate?: number;
  data?: AppleNotificationData;
};

export type VerifiedAppleNotification = {
  notification: AppleNotificationPayload;
  transaction: AppleDecodedTransaction | null;
  renewalInfo: AppleDecodedRenewalInfo | null;
  environment: AppleEnvironment | null;
  bundleId: string | null;
};

export type VerifyAppleJwsOptions = {
  /** Override trusted root CA SHA-256 fingerprints (primarily for automated tests). */
  trustedRootFingerprints?: readonly string[];
  /** Reference time for certificate validity checks (defaults to `new Date()`). */
  now?: Date;
  /** Skip X.509 notBefore/notAfter date checks (default false). */
  skipDateCheck?: boolean;
};

export type VerifyAppleNotificationOptions = VerifyAppleJwsOptions & {
  /** Reject notifications whose bundleId does not match (when present). */
  expectedBundleId?: string;
  /** Reject notifications whose environment does not match ("Production" or "Sandbox"). */
  expectedEnvironment?: AppleEnvironment;
};

export class AppleJwsVerificationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AppleJwsVerificationError";
    this.code = code;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function normalizeFingerprint(fingerprint: string): string {
  return fingerprint.replaceAll(":", "").trim().toUpperCase();
}

const DEFAULT_TRUSTED_ROOTS = new Set(APPLE_ROOT_CA_FINGERPRINTS.map(normalizeFingerprint));

type VerifiedCertChain = {
  leafPublicKey: KeyObject;
  rootFingerprint: string;
  windows: readonly { subject: string; fromMs: number; toMs: number }[];
};

// Apple signs notifications and transactions with a small set of long-lived X.509 x5c chains.
// Caching chains whose static certificate signatures already passed avoids reparsing and
// re-verifying the same DER chain on every JWS while still checking validity windows, root
// trust and the JWS ES256 signature on every call.
const MAX_VERIFIED_CHAINS = 64;
const verifiedChainCache = new Map<string, VerifiedCertChain>();

function assertChainValidAt(
  windows: readonly { subject: string; fromMs: number; toMs: number }[],
  nowMs: number,
): void {
  for (const cert of windows) {
    if (
      Number.isNaN(cert.fromMs) ||
      Number.isNaN(cert.toMs) ||
      nowMs < cert.fromMs ||
      nowMs > cert.toMs
    ) {
      throw new AppleJwsVerificationError(
        "certificate_expired",
        `Certificate ${cert.subject} is outside its validity window`,
      );
    }
  }
}

function resolveVerifiedChain(
  x5cRaw: readonly string[],
  nowMs: number,
  skipDateCheck: boolean,
): VerifiedCertChain {
  const cacheKey = x5cRaw.join("|");
  const cached = verifiedChainCache.get(cacheKey);
  if (cached) {
    if (!skipDateCheck) assertChainValidAt(cached.windows, nowMs);
    return cached;
  }

  let certs: X509Certificate[];
  try {
    certs = x5cRaw.map((b64) => new X509Certificate(Buffer.from(b64, "base64")));
  } catch {
    throw new AppleJwsVerificationError("invalid_certificate", "Invalid X.509 certificate in x5c");
  }

  const windows = certs.map((cert) => ({
    subject: cert.subject,
    fromMs: Date.parse(cert.validFrom),
    toMs: Date.parse(cert.validTo),
  }));
  if (!skipDateCheck) assertChainValidAt(windows, nowMs);

  // Verify every link in the chain: certs[i] must be issued & signed by certs[i + 1].
  for (let i = 0; i < certs.length - 1; i++) {
    const child = certs[i];
    const parent = certs[i + 1];
    if (!child || !parent) {
      throw new AppleJwsVerificationError("invalid_chain", "Incomplete certificate chain");
    }
    if (!child.checkIssued(parent) || !child.verify(parent.publicKey)) {
      throw new AppleJwsVerificationError(
        "invalid_chain",
        `Certificate chain verification failed at depth ${i}`,
      );
    }
  }

  const root = certs[certs.length - 1];
  if (!root || !root.verify(root.publicKey)) {
    throw new AppleJwsVerificationError("invalid_root", "Root certificate is not self-signed");
  }
  const leaf = certs[0];
  if (!leaf) {
    throw new AppleJwsVerificationError("missing_leaf", "Missing leaf certificate in x5c");
  }

  const entry: VerifiedCertChain = {
    leafPublicKey: leaf.publicKey,
    rootFingerprint: normalizeFingerprint(root.fingerprint256),
    windows,
  };
  if (verifiedChainCache.size >= MAX_VERIFIED_CHAINS) {
    const oldest = verifiedChainCache.keys().next().value;
    if (oldest !== undefined) verifiedChainCache.delete(oldest);
  }
  verifiedChainCache.set(cacheKey, entry);
  return entry;
}

function decodeBase64UrlJson(segment: string, label: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = Buffer.from(segment, "base64url").toString("utf8");
  } catch {
    throw new AppleJwsVerificationError("invalid_encoding", `Malformed base64url in JWS ${label}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppleJwsVerificationError("invalid_json", `Malformed JSON in JWS ${label}`);
  }
  if (!isRecord(parsed)) {
    throw new AppleJwsVerificationError("invalid_shape", `Expected JSON object in JWS ${label}`);
  }
  return parsed;
}

/**
 * Verifies a compact Apple StoreKit 2 / App Store Server Notifications V2 JWS using its
 * embedded X.509 `x5c` certificate chain anchored to Apple Root CA.
 */
export function verifyAppleJws(
  compactJws: string,
  options: VerifyAppleJwsOptions = {},
): Record<string, unknown> {
  const parts = compactJws.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new AppleJwsVerificationError("invalid_jws", "Expected a 3-part compact JWS");
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeBase64UrlJson(headerSeg, "header");
  if (header.alg !== "ES256") {
    throw new AppleJwsVerificationError(
      "unsupported_alg",
      `Unsupported JWS algorithm: ${String(header.alg)}`,
    );
  }
  const x5cRaw = header.x5c;
  if (
    !Array.isArray(x5cRaw) ||
    x5cRaw.length < 2 ||
    !x5cRaw.every((entry): entry is string => typeof entry === "string" && entry.length > 0)
  ) {
    throw new AppleJwsVerificationError(
      "missing_x5c",
      "JWS protected header must contain an x5c certificate chain with at least 2 certificates",
    );
  }

  const nowMs = (options.now ?? new Date()).getTime();
  const chain = resolveVerifiedChain(x5cRaw, nowMs, Boolean(options.skipDateCheck));
  const trusted = options.trustedRootFingerprints
    ? new Set(options.trustedRootFingerprints.map(normalizeFingerprint))
    : DEFAULT_TRUSTED_ROOTS;
  if (!trusted.has(chain.rootFingerprint)) {
    throw new AppleJwsVerificationError(
      "untrusted_root",
      "Certificate chain root is not a trusted Apple Root CA",
    );
  }

  const signingInput = Buffer.from(`${headerSeg}.${payloadSeg}`, "ascii");
  const signature = Buffer.from(sigSeg, "base64url");
  const ok = cryptoVerify(
    "sha256",
    signingInput,
    { key: chain.leafPublicKey, dsaEncoding: "ieee-p1363" },
    signature,
  );
  if (!ok) {
    throw new AppleJwsVerificationError("invalid_signature", "JWS ES256 signature is invalid");
  }

  return decodeBase64UrlJson(payloadSeg, "payload");
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asEnvironment(value: unknown): AppleEnvironment | undefined {
  return value === "Production" || value === "Sandbox" ? value : undefined;
}

/** Verifies an Apple `signedTransactionInfo` JWS and returns its typed transaction payload. */
export function verifyAppleTransactionJws(
  signedTransactionInfo: string,
  options: VerifyAppleJwsOptions = {},
): AppleDecodedTransaction {
  const payload = verifyAppleJws(signedTransactionInfo, options);
  const transactionId = asString(payload.transactionId);
  const originalTransactionId = asString(payload.originalTransactionId);
  const bundleId = asString(payload.bundleId);
  const productId = asString(payload.productId);
  if (!transactionId || !originalTransactionId || !bundleId || !productId) {
    throw new AppleJwsVerificationError(
      "invalid_transaction_payload",
      "Signed transaction is missing required identifiers",
    );
  }
  return {
    transactionId,
    originalTransactionId,
    bundleId,
    productId,
    type: asString(payload.type),
    appAccountToken: asString(payload.appAccountToken),
    offerIdentifier: asString(payload.offerIdentifier),
    offerType: asNumber(payload.offerType),
    price: asNumber(payload.price),
    currency: asString(payload.currency),
    purchaseDate: asNumber(payload.purchaseDate),
    originalPurchaseDate: asNumber(payload.originalPurchaseDate),
    expiresDate: asNumber(payload.expiresDate),
    revocationDate: asNumber(payload.revocationDate),
    revocationReason: asNumber(payload.revocationReason),
    environment: asEnvironment(payload.environment),
    inAppOwnershipType: asString(payload.inAppOwnershipType),
    transactionReason: asString(payload.transactionReason),
    quantity: asNumber(payload.quantity),
  };
}

/** Verifies an Apple `signedRenewalInfo` JWS and returns its typed renewal payload. */
export function verifyAppleRenewalInfoJws(
  signedRenewalInfo: string,
  options: VerifyAppleJwsOptions = {},
): AppleDecodedRenewalInfo {
  const payload = verifyAppleJws(signedRenewalInfo, options);
  const originalTransactionId = asString(payload.originalTransactionId);
  if (!originalTransactionId) {
    throw new AppleJwsVerificationError(
      "invalid_renewal_payload",
      "Signed renewal info is missing originalTransactionId",
    );
  }
  return {
    originalTransactionId,
    productId: asString(payload.productId),
    autoRenewProductId: asString(payload.autoRenewProductId),
    autoRenewStatus: asNumber(payload.autoRenewStatus),
    expirationIntent: asNumber(payload.expirationIntent),
    offerIdentifier: asString(payload.offerIdentifier),
    environment: asEnvironment(payload.environment),
  };
}

/**
 * Verifies an App Store Server Notifications V2 `signedPayload` JWS along with its nested
 * `signedTransactionInfo` and `signedRenewalInfo` JWS payloads (when present).
 */
export function verifyAppleNotificationV2(
  signedPayload: string,
  options: VerifyAppleNotificationOptions = {},
): VerifiedAppleNotification {
  const raw = verifyAppleJws(signedPayload, options);
  const notificationType = asString(raw.notificationType);
  const notificationUUID = asString(raw.notificationUUID);
  if (!notificationType || !notificationUUID) {
    throw new AppleJwsVerificationError(
      "invalid_notification_payload",
      "Notification payload is missing notificationType or notificationUUID",
    );
  }

  const rawData = isRecord(raw.data) ? raw.data : undefined;
  const data: AppleNotificationData | undefined = rawData
    ? {
        appAppleId: asNumber(rawData.appAppleId),
        bundleId: asString(rawData.bundleId),
        bundleVersion: asString(rawData.bundleVersion),
        environment: asEnvironment(rawData.environment),
        signedTransactionInfo: asString(rawData.signedTransactionInfo),
        signedRenewalInfo: asString(rawData.signedRenewalInfo),
        status: asNumber(rawData.status),
      }
    : undefined;

  const transaction = data?.signedTransactionInfo
    ? verifyAppleTransactionJws(data.signedTransactionInfo, options)
    : null;
  const renewalInfo = data?.signedRenewalInfo
    ? verifyAppleRenewalInfoJws(data.signedRenewalInfo, options)
    : null;

  const bundleId = transaction?.bundleId ?? data?.bundleId ?? null;
  const environment =
    transaction?.environment ?? data?.environment ?? renewalInfo?.environment ?? null;

  if (options.expectedBundleId && bundleId && bundleId !== options.expectedBundleId) {
    throw new AppleJwsVerificationError(
      "bundle_id_mismatch",
      `Notification bundleId ${bundleId} does not match expected ${options.expectedBundleId}`,
    );
  }
  if (options.expectedEnvironment && environment && environment !== options.expectedEnvironment) {
    throw new AppleJwsVerificationError(
      "environment_mismatch",
      `Notification environment ${environment} does not match expected ${options.expectedEnvironment}`,
    );
  }

  return {
    notification: {
      notificationType,
      subtype: asString(raw.subtype),
      notificationUUID,
      version: asString(raw.version),
      signedDate: asNumber(raw.signedDate),
      data,
    },
    transaction,
    renewalInfo,
    environment,
    bundleId,
  };
}
