import { totpCode, totpStep } from "../../src/server/auth/totp";

/** What the app on the phone shows at `now` for the key it was given (RFC 4648 base32). */
export function authenticatorCode(key: string, now: Date): string {
  const bits = Array.from(key, (letter) =>
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(letter).toString(2).padStart(5, "0"),
  ).join("");
  const bytes = (bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2));
  return totpCode(Buffer.from(bytes), totpStep(now));
}
