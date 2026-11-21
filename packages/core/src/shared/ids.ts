// Prefixed random ids (`ent_<32 hex>`), 128 bits of entropy, safe to expose in URLs.
// Uses the global WebCrypto API (Node 24 and browsers), so it stays framework-free.
export function createId(prefix: string): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `${prefix}_${hex}`;
}

export function isId(value: unknown, prefix: string): value is string {
  return typeof value === "string" && new RegExp(`^${prefix}_[0-9a-f]{32}$`).test(value);
}
