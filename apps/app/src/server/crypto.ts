import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const HKDF_SALT = "betterrewards";

export type SecretList = string | readonly (string | undefined)[];

function deriveKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, purpose, 32));
}

/** The secrets to try, the current one first. */
export function secretCandidates(secrets: SecretList): string[] {
  const list = typeof secrets === "string" ? [secrets] : secrets;
  return list.filter((value): value is string => typeof value === "string" && value.length > 0);
}

/** Marks a value sealed with an owner: `o1.<iv>.<ciphertext and tag>`. */
const OWNED = "o1";

/** Whether a sealed value is bound to its owner (`sealSecret` with `owner`). */
export const isOwnedSecret = (value: string): boolean => value.startsWith(`${OWNED}.`);

/**
 * AES-256-GCM authenticated encryption with HKDF-SHA256 domain separation. With an `owner` (the id
 * of the row's account), the value opens only for that owner: copied into someone else's row, it
 * does not.
 */
export function sealSecret(
  secret: string,
  purpose: string,
  plaintext: string,
  owner?: string,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret, purpose), iv);
  if (owner !== undefined) cipher.setAAD(Buffer.from(owner, "utf8"));
  const body = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const sealed = `${iv.toString("base64url")}.${body.toString("base64url")}`;
  return owner === undefined ? sealed : `${OWNED}.${sealed}`;
}

/**
 * Decrypts a value sealed by `sealSecret`. Accepts one secret or `[current, previous]` so
 * rotating `AUTH_SECRET` keeps stored secrets readable while `PREVIOUS_AUTH_SECRET` is set. A
 * value sealed with an owner needs the same `owner`.
 */
export function unsealSecret(
  secrets: SecretList,
  purpose: string,
  value: string,
  owner?: string,
): string | null {
  const owned = isOwnedSecret(value);
  if (owned && owner === undefined) return null;
  const [ivPart, bodyPart] = (owned ? value.slice(OWNED.length + 1) : value).split(".");
  if (!ivPart || !bodyPart) return null;
  const iv = Buffer.from(ivPart, "base64url");
  const body = Buffer.from(bodyPart, "base64url");
  if (iv.length !== 12 || body.length < 16) return null;
  const ciphertext = body.subarray(0, body.length - 16);
  const authTag = body.subarray(body.length - 16);

  for (const candidate of secretCandidates(secrets)) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", deriveKey(candidate, purpose), iv);
      decipher.setAuthTag(authTag);
      if (owned && owner !== undefined) decipher.setAAD(Buffer.from(owner, "utf8"));
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    } catch {
      // Try next candidate secret (e.g. PREVIOUS_AUTH_SECRET during rotation).
    }
  }
  return null;
}

const BLOCK = "aes-256-ecb";

/**
 * Enciphers one 16-byte block with a key of its own purpose: the result looks random, is as long
 * as the input and always the same for it. Only for blocks that never repeat and carry their own
 * check ({@link openBlock} cannot tell a forged block from a real one).
 */
export function sealBlock(secret: string, purpose: string, block: Uint8Array): Buffer {
  const cipher = createCipheriv(BLOCK, deriveKey(secret, purpose), null).setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

/** What `sealBlock` was given, if `secret` sealed the block; noise otherwise. */
export function openBlock(secret: string, purpose: string, sealed: Uint8Array): Buffer {
  const decipher = createDecipheriv(BLOCK, deriveKey(secret, purpose), null).setAutoPadding(false);
  return Buffer.concat([decipher.update(sealed), decipher.final()]);
}

/** Constant-time string comparison that also avoids leaking string length via timing. */
export function constantTimeEqual(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB) && a.length === b.length;
}
