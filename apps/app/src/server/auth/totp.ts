import { createHmac, timingSafeEqual } from "node:crypto";

// Time-based one-time codes (RFC 6238) with what authenticator apps assume: SHA-1, 6 digits, a new
// code every 30 seconds.

const STEP_SECONDS = 30;
/** A phone's clock may be one step off. */
const DRIFT_STEPS = 1;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 without padding, as apps take a secret typed by hand. */
export function base32Encode(bytes: Uint8Array): string {
  let text = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += BASE32.charAt((buffer >>> bits) & 31);
    }
    buffer &= (1 << bits) - 1;
  }
  return bits > 0 ? text + BASE32.charAt((buffer << (5 - bits)) & 31) : text;
}

export function totpCode(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", secret).update(counter).digest();
  const offset = hash.readUInt8(hash.length - 1) & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export const totpStep = (now: Date): number => Math.floor(now.getTime() / 1000 / STEP_SECONDS);

/**
 * The step `code` belongs to, or null when it is wrong. A step up to `usedStep` was used before:
 * a code someone watched being typed does not work again.
 */
export function matchTotp(
  secret: Uint8Array,
  code: string,
  now: Date,
  usedStep: number | null,
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = totpStep(now);
  for (let step = current - DRIFT_STEPS; step <= current + DRIFT_STEPS; step++) {
    if (usedStep !== null && step <= usedStep) continue;
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

/** What the QR code says to the app. */
export function totpUri(input: { issuer: string; account: string; secret: string }): string {
  const label = [input.issuer, input.account].map(encodeURIComponent).join(":");
  const query = new URLSearchParams({ secret: input.secret, issuer: input.issuer });
  // Apps read "+" as itself in the issuer, not as a space.
  return `otpauth://totp/${label}?${query.toString().replaceAll("+", "%20")}`;
}
