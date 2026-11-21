import { fromBase64Url, type Key, toBase64Url } from "./signing";

// Ed25519 keys travel as base64url strings: public keys as the raw 32 bytes, private keys as
// PKCS#8 (what goes into NETWORK_PRIVATE_KEY on an instance or NETWORK_SIGNING_KEY on the
// network). WebCrypto only, so this runs in Node and browsers alike.

const ED25519 = { name: "Ed25519" } as const;

export type KeyPairStrings = { publicKey: string; privateKey: string };

export async function generateKeyPairStrings(): Promise<KeyPairStrings> {
  const pair = await crypto.subtle.generateKey(ED25519, true, ["sign", "verify"]);
  if (!("privateKey" in pair)) throw new Error("Ed25519 key generation returned a single key");
  return {
    publicKey: toBase64Url(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: toBase64Url(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
  };
}

export async function importPublicKey(value: string): Promise<Key> {
  const raw = fromBase64Url(value);
  if (raw.length !== 32) throw new Error("An Ed25519 public key is 32 bytes");
  return crypto.subtle.importKey("raw", raw, ED25519, true, ["verify"]);
}

export async function importPrivateKey(value: string): Promise<Key> {
  return crypto.subtle.importKey("pkcs8", fromBase64Url(value), ED25519, false, ["sign"]);
}

/** The public half of a PKCS#8 private key string (so only the private key needs storing). */
export async function publicKeyFromPrivateKey(privateKey: string): Promise<string> {
  const exportable = await crypto.subtle.importKey(
    "pkcs8",
    fromBase64Url(privateKey),
    ED25519,
    true,
    ["sign"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", exportable);
  if (!jwk.x) throw new Error("Not an Ed25519 private key");
  return jwk.x;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Compact signed token `<base64url(json)>.<base64url(signature)>`, used by the network to hand
 * a consent assertion to an instance through the browser. Verify before trusting any field.
 */
export async function signToken(privateKey: Key, payload: unknown): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign(ED25519, privateKey, encoder.encode(body));
  return `${body}.${toBase64Url(signature)}`;
}

/** Returns the parsed payload when the signature is valid, otherwise null. */
export async function verifyToken(publicKey: Key, token: string): Promise<unknown> {
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  const ok = await crypto.subtle.verify(
    ED25519,
    publicKey,
    fromBase64Url(signature),
    encoder.encode(body),
  );
  if (!ok) return null;
  try {
    return JSON.parse(decoder.decode(fromBase64Url(body))) as unknown;
  } catch {
    return null;
  }
}
