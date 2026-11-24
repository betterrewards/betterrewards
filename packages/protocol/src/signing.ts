// Request signing for the instance <-> network protocol (Ed25519 over a canonical string).

export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** A WebCrypto key, typed without the DOM lib so Node-only consumers compile too. */
export type Key = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  let hex = "";
  for (const byte of new Uint8Array(bytes)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type SignableRequest = {
  method: string;
  /** Path and query string, including the version prefix, e.g. /v1/applications?cursor=12. */
  path: string;
  timestamp: number;
  idempotencyKey: string;
  body: string;
};

/** method \n path \n timestamp \n idempotency key \n sha256(body) hex */
export async function canonicalRequest(request: SignableRequest): Promise<string> {
  const bodyHash = toHex(await crypto.subtle.digest("SHA-256", encoder.encode(request.body)));
  return [
    request.method.toUpperCase(),
    request.path,
    String(request.timestamp),
    request.idempotencyKey,
    bodyHash,
  ].join("\n");
}

export async function signRequest(privateKey: Key, request: SignableRequest): Promise<string> {
  const message = encoder.encode(await canonicalRequest(request));
  return toBase64Url(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, message));
}

export async function verifyRequest(input: {
  publicKey: Key;
  request: SignableRequest;
  signature: string;
  now: Date;
}): Promise<boolean> {
  if (
    Math.abs(input.now.getTime() / 1000 - input.request.timestamp) > SIGNATURE_TOLERANCE_SECONDS
  ) {
    return false;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(input.signature)) return false;
  const message = encoder.encode(await canonicalRequest(input.request));
  return crypto.subtle.verify(
    { name: "Ed25519" },
    input.publicKey,
    fromBase64Url(input.signature),
    message,
  );
}

/** HMAC-SHA256 hex digest of a normalized email, for zero-PII partner matching. */
export async function hashEmailForMatch(matchKey: string, email: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(matchKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(email.trim().toLowerCase()));
  return toHex(sig);
}

/** PKCE S256 code challenge: base64url(sha256(codeVerifier)). */
export async function pkceChallenge(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(codeVerifier));
  return toBase64Url(digest);
}
