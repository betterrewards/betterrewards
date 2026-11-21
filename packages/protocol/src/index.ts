// Wire format for the optional instance <-> network connection. SKELETON ONLY: types,
// validation and request signing. The connection flow is not implemented, and an instance
// never contacts a network unless NETWORK_URL is set.
//
// Rules that every message type must keep:
// - Versioned under /v1. Breaking changes get a new version.
// - Requests are Ed25519-signed by the instance key, with a timestamp and an idempotency key.
// - Instances report aggregates only. Never customer PII (emails, names, Stripe customer ids)
//   and never partner payout details. Schemas are strict, so unknown fields are rejected.

import { z } from "zod";

export const PROTOCOL_VERSION = "v1" as const;

export const HEADERS = {
  instanceId: "x-br-instance-id",
  timestamp: "x-br-timestamp",
  signature: "x-br-signature",
  idempotencyKey: "idempotency-key",
} as const;

/** Signed requests older or newer than this (seconds) are rejected. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const currencyCode = z.string().regex(/^[a-z]{3}$/);
const nonNegativeInt = z.number().int().nonnegative();

/** Aggregated activity of one instance for one period. No row-level data. */
export const aggregateReportSchema = z
  .object({
    instanceId: z.string().min(1).max(128),
    periodStart: z.iso.datetime(),
    periodEnd: z.iso.datetime(),
    clicks: nonNegativeInt,
    referrals: nonNegativeInt,
    activePartners: nonNegativeInt,
    /** Commission totals per currency, minor units. */
    commissions: z.array(
      z.object({ currency: currencyCode, earned: nonNegativeInt, paid: nonNegativeInt }).strict(),
    ),
  })
  .strict();

export type AggregateReport = z.infer<typeof aggregateReportSchema>;

export const errorResponseSchema = z
  .object({ error: z.object({ code: z.string(), message: z.string() }).strict() })
  .strict();

export type ErrorResponse = z.infer<typeof errorResponseSchema>;

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  let hex = "";
  for (const byte of new Uint8Array(bytes)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type SignableRequest = {
  method: string;
  /** Path including the version prefix, e.g. /v1/reports. */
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

export async function signRequest(
  privateKey: CryptoKey,
  request: SignableRequest,
): Promise<string> {
  const message = encoder.encode(await canonicalRequest(request));
  return toBase64Url(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, message));
}

export async function verifyRequest(input: {
  publicKey: CryptoKey;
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
