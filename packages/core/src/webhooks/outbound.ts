/**
 * Outbound webhooks are signed like Stripe's: header `t=<unix seconds>,v1=<hex HMAC-SHA256>`,
 * where the HMAC covers `${t}.${rawBody}`. Receivers reject timestamps outside the tolerance.
 */
export const WEBHOOK_SIGNATURE_HEADER = "BetterRewards-Signature";
export const WEBHOOK_TOLERANCE_SECONDS = 300;
/** About 3.5 days of retries: 30s doubling up to a 6h cap. */
export const WEBHOOK_MAX_ATTEMPTS = 24;
const FIRST_RETRY_SECONDS = 30;
const MAX_RETRY_SECONDS = 6 * 60 * 60;

export type OutboundEventType =
  | "payout.confirmed"
  | "instance.updated"
  | "program.updated"
  | "partner.updated";

/**
 * Change notices for readers of the Admin API: they carry ids only, and the reader fetches the
 * current state. `instance.updated`: the product, branding or a provider connection changed.
 */
export type ChangeEvent =
  | { type: "instance.updated"; data: Record<string, never> }
  | { type: "program.updated"; data: { program_id: string } }
  | { type: "partner.updated"; data: { partner_id: string; program_id: string } };

export type PayoutConfirmedEvent = {
  id: string;
  type: "payout.confirmed";
  created: number;
  data: {
    payout_id: string;
    batch_id: string;
    partner_id: string;
    partner_external_id: string | null;
    currency: string;
    amount: number;
    /** Payment reference entered when the payout was marked paid. */
    reference: string | null;
    /** Unix seconds. */
    paid_at: number;
  };
};

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  let hex = "";
  for (const byte of signature) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signWebhookPayload(input: {
  secret: string;
  body: string;
  timestamp: number;
}): Promise<string> {
  const signature = await hmacHex(input.secret, `${input.timestamp}.${input.body}`);
  return `t=${input.timestamp},v1=${signature}`;
}

export async function verifyWebhookSignature(input: {
  secret: string;
  body: string;
  header: string;
  now: Date;
  toleranceSeconds?: number;
}): Promise<boolean> {
  const parts = new Map(
    input.header.split(",").map((part) => {
      const index = part.indexOf("=");
      return [part.slice(0, index).trim(), part.slice(index + 1).trim()] as const;
    }),
  );
  const timestamp = Number(parts.get("t"));
  const signature = parts.get("v1");
  if (!Number.isInteger(timestamp) || !signature) return false;
  const tolerance = input.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(input.now.getTime() / 1000 - timestamp) > tolerance) return false;
  const expected = await hmacHex(input.secret, `${timestamp}.${input.body}`);
  return timingSafeEqual(expected, signature);
}

/**
 * Delay before the next delivery attempt, given how many attempts have already failed.
 * Returns null once the maximum is reached (the delivery is marked failed).
 */
export function nextDeliveryDelaySeconds(failedAttempts: number): number | null {
  if (failedAttempts >= WEBHOOK_MAX_ATTEMPTS) return null;
  return Math.min(FIRST_RETRY_SECONDS * 2 ** (failedAttempts - 1), MAX_RETRY_SECONDS);
}
