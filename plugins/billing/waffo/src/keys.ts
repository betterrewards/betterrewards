/**
 * Waffo's RSA keys. The dashboard downloads the API private key as bare Base64 (PKCS#8, no PEM
 * header); a PEM, or one flattened into an environment variable with `\n` escapes, works too.
 */
export function rsaKeyBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value
    .replace(/-----(?:BEGIN|END) [A-Z ]+-----/g, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "");
  if (!base64 || !/^[A-Za-z0-9+/]+=*$/.test(base64)) throw new Error("Not a Base64 or PEM key");
  return Uint8Array.from(Buffer.from(base64, "base64"));
}

const RSA_SHA256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

/** Imports a private key for signing requests, or a public key for verifying webhooks. */
export function importRsaKey(value: string, use: "sign" | "verify") {
  return crypto.subtle.importKey(
    use === "sign" ? "pkcs8" : "spki",
    rsaKeyBytes(value),
    RSA_SHA256,
    false,
    [use],
  );
}
