/**
 * Returns `next` only when it is a safe relative same-origin path (no protocol-relative `//`,
 * no backslash `/\` which browsers normalize to `//`, and no ASCII control characters).
 */
export function safeNextPath(next: string | undefined): string {
  if (!next) return "/";
  if (!next.startsWith("/")) return "/";
  if (/^\/[\\/]/.test(next)) return "/";
  for (let i = 0; i < next.length; i++) {
    const code = next.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return "/";
  }
  return next;
}
