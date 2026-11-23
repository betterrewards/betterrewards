/**
 * Normalizes an email for comparison: lowercase, no `+tag`, and no dots for Gmail, which ignores
 * them. Used only to compare two addresses; the result is never stored.
 */
export function normalizeEmailForMatch(email: string): string {
  const [rawLocal = "", rawDomain = ""] = email.trim().toLowerCase().split("@");
  const domain = rawDomain === "googlemail.com" ? "gmail.com" : rawDomain;
  const local = rawLocal.split("+")[0] ?? "";
  return `${domain === "gmail.com" ? local.replaceAll(".", "") : local}@${domain}`;
}

/** True when a customer is the partner who would earn the commission on their purchase. */
export function isSelfReferral(
  customerEmail: string | null | undefined,
  partnerEmails: readonly string[],
): boolean {
  if (!customerEmail) return false;
  const customer = normalizeEmailForMatch(customerEmail);
  return partnerEmails.some((email) => normalizeEmailForMatch(email) === customer);
}
