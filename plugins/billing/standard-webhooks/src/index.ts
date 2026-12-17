/**
 * Verification of Standard Webhooks signatures (https://www.standardwebhooks.com):
 * headers `webhook-id`, `webhook-timestamp` and a space-separated `webhook-signature` list of
 * `v1,<base64>` values over `${id}.${timestamp}.${body}`, HMAC-SHA256 with the base64-decoded
 * secret after `whsec_`. WebCrypto only, so it runs on Node and Cloudflare Workers.
 */

export type StandardWebhookErrorCode =
  | "missing_header"
  | "invalid_timestamp"
  | "timestamp_out_of_tolerance"
  | "invalid_secret"
  | "invalid_signature";

export class StandardWebhookVerificationError extends Error {
  readonly code: StandardWebhookErrorCode;

  constructor(code: StandardWebhookErrorCode, message: string) {
    super(message);
    this.name = "StandardWebhookVerificationError";
    this.code = code;
  }
}

/**
 * How the secret string turns into HMAC key bytes. `base64` (the spec) strips an optional
 * `whsec_` prefix and base64-decodes the rest. `utf8` is the hook for providers whose endpoints
 * predate the spec's secret format (Phase 1 Polar): the secret string's UTF-8 bytes are the key.
 */
export type StandardWebhookSecretEncoding = "base64" | "utf8";

export type StandardWebhookHeaders = Headers | Record<string, string | undefined>;

export type VerifyStandardWebhookInput = {
  headers: StandardWebhookHeaders;
  body: string | Uint8Array;
  secret: string;
  now: Date;
  /** Allowed clock skew either way, in seconds. Default 5 minutes. */
  toleranceSeconds?: number;
  secretEncoding?: StandardWebhookSecretEncoding;
};

const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

/**
 * Bytes backed by a plain ArrayBuffer: what WebCrypto's `BufferSource` accepts under the DOM lib
 * (a view over `ArrayBufferLike` may be a SharedArrayBuffer and is refused there).
 */
type Bytes = Uint8Array<ArrayBuffer>;

function readHeader(headers: StandardWebhookHeaders, name: string): string | null {
  if (headers instanceof Headers) {
    const value = headers.get(name);
    return value === null || value === undefined ? null : value;
  }
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && typeof value === "string") return value;
  }
  return null;
}

function decodeBase64(value: string): Bytes | null {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) return null;
  const withoutPadding = normalized.replace(/=+$/, "");
  const padded = withoutPadding + "=".repeat((4 - (withoutPadding.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

function secretKeyBytes(secret: string, encoding: StandardWebhookSecretEncoding): Bytes {
  if (encoding === "utf8") {
    if (secret.length === 0) {
      throw new StandardWebhookVerificationError("invalid_secret", "Webhook secret is empty");
    }
    return new TextEncoder().encode(secret);
  }
  const encoded = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  if (encoded.length === 0) {
    throw new StandardWebhookVerificationError("invalid_secret", "Webhook secret is empty");
  }
  const bytes = decodeBase64(encoded);
  if (!bytes || bytes.length === 0) {
    throw new StandardWebhookVerificationError(
      "invalid_secret",
      "Webhook secret is not valid base64",
    );
  }
  return bytes;
}

function bodyBytes(body: string | Uint8Array): Bytes {
  // A copy, so the bytes sit in a plain ArrayBuffer whatever buffer the caller's view uses.
  return typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(body);
}

function signingContent(id: string, timestamp: string, body: Bytes): Bytes {
  const prefix = new TextEncoder().encode(`${id}.${timestamp}.`);
  const content = new Uint8Array(prefix.length + body.length);
  content.set(prefix, 0);
  content.set(body, prefix.length);
  return content;
}

async function hmacSha256(key: Bytes, content: Bytes): Promise<Bytes> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, content));
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

/**
 * Verifies a Standard Webhooks delivery and returns its `webhook-id` (the provider's event or
 * delivery id). Throws `StandardWebhookVerificationError` on missing headers, malformed or stale
 * timestamps, a bad secret, or when no `v1` signature matches.
 */
export async function verifyStandardWebhook(input: VerifyStandardWebhookInput): Promise<string> {
  const id = readHeader(input.headers, "webhook-id");
  const timestampHeader = readHeader(input.headers, "webhook-timestamp");
  const signatureHeader = readHeader(input.headers, "webhook-signature");
  if (!id || !timestampHeader || !signatureHeader) {
    throw new StandardWebhookVerificationError(
      "missing_header",
      "Missing webhook-id, webhook-timestamp or webhook-signature header",
    );
  }
  if (!/^\d+$/.test(timestampHeader)) {
    throw new StandardWebhookVerificationError(
      "invalid_timestamp",
      "webhook-timestamp is not an integer Unix timestamp",
    );
  }
  const timestamp = Number(timestampHeader);
  const nowSeconds = Math.floor(input.now.getTime() / 1000);
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > tolerance) {
    throw new StandardWebhookVerificationError(
      "timestamp_out_of_tolerance",
      "webhook-timestamp is outside the allowed tolerance",
    );
  }

  const key = secretKeyBytes(input.secret, input.secretEncoding ?? "base64");
  const expected = await hmacSha256(
    key,
    signingContent(id, timestampHeader, bodyBytes(input.body)),
  );

  let matched = false;
  for (const token of signatureHeader.split(/\s+/)) {
    if (!token) continue;
    const comma = token.indexOf(",");
    if (comma <= 0) continue;
    const version = token.slice(0, comma);
    const signature = token.slice(comma + 1);
    if (version !== "v1" || signature.includes(",")) continue;
    const candidate = decodeBase64(signature);
    if (!candidate || candidate.length !== expected.length) continue;
    // Check every signature rather than returning early, so timing says nothing about which
    // one matched (rotation sends several).
    if (constantTimeEqual(expected, candidate)) matched = true;
  }
  if (!matched) {
    throw new StandardWebhookVerificationError("invalid_signature", "No matching signature");
  }
  return id;
}
