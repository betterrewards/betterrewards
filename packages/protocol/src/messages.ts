import { z } from "zod";

// Wire messages of the instance <-> network protocol, /v1. Every schema is strict: unknown
// fields are rejected, so customer PII or payout details cannot be added by accident.
// Instances only ever send aggregates and their own public program terms.

export const PROTOCOL_VERSION = "v1" as const;

export const HEADERS = {
  instanceId: "x-br-instance-id",
  timestamp: "x-br-timestamp",
  signature: "x-br-signature",
  idempotencyKey: "idempotency-key",
} as const;

export const PATHS = {
  register: "/v1/instances/register",
  rotateKey: "/v1/instances/keys",
  self: "/v1/instances/self",
  listings: "/v1/listings",
  applications: "/v1/applications",
  decision: (applicationId: string) =>
    `/v1/applications/${encodeURIComponent(applicationId)}/decision`,
  reports: "/v1/reports",
  /** Network's public key for verifying consent assertions (GET, unsigned). */
  wellKnown: "/.well-known/betterrewards-network.json",
  /**
   * Browser page on the network where a partner agrees to share their email and name with an
   * instance. Query: `instance`, `state` (16-128 base64url chars), `returnUrl` (on the
   * instance's APP_URL origin). The network redirects to `returnUrl` with `assertion`.
   */
  consent: "/consent",
} as const;

const id = z.string().min(1).max(128);
const currency = z.string().regex(/^[a-z]{3}$/);
const count = z.number().int().nonnegative();
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "raw Ed25519 key, base64url");
const httpUrl = z.url().refine((url) => /^https?:\/\//.test(url), "must be http(s)");

// --- Registration ---------------------------------------------------------------------------

/** Signed with the new key itself (proof of possession); there is no instance id yet. */
export const registerInstanceSchema = z
  .object({
    code: z.string().min(8).max(64),
    publicKey,
    appUrl: httpUrl,
    name: z.string().min(1).max(120),
  })
  .strict();
export type RegisterInstance = z.infer<typeof registerInstanceSchema>;

export const registerInstanceResponseSchema = z.object({ instanceId: id }).strict();
export type RegisterInstanceResponse = z.infer<typeof registerInstanceResponseSchema>;

/** Signed with the current key; the new key replaces it. */
export const rotateKeySchema = z.object({ publicKey }).strict();
export type RotateKey = z.infer<typeof rotateKeySchema>;

// --- Listings -------------------------------------------------------------------------------

export const listingRateSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("percent"), bps: z.number().int().min(0).max(10_000) }).strict(),
  z.object({ type: z.literal("flat"), amount: z.number().int().positive(), currency }).strict(),
]);

export const listingDurationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("first_payment") }).strict(),
  z.object({ kind: z.literal("fixed_months"), months: z.number().int().min(1).max(120) }).strict(),
  z.object({ kind: z.literal("lifetime") }).strict(),
]);

export const listingSchema = z
  .object({
    programId: id,
    name: z.string().min(1).max(120),
    description: z.string().max(2000).nullable(),
    rate: listingRateSchema,
    duration: listingDurationSchema,
    holdDays: z.number().int().min(0).max(365),
    /** Customer discount through the partner's promotion code, basis points. */
    discountBps: z.number().int().min(1).max(10_000).nullable(),
    /** The SaaS landing page partners send traffic to (its domain is verified by the network). */
    landingUrl: httpUrl,
  })
  .strict();
export type Listing = z.infer<typeof listingSchema>;

/** Full replace: programs missing from the list are unlisted. */
export const upsertListingsSchema = z
  .object({ listings: z.array(listingSchema).max(100) })
  .strict();
export type UpsertListings = z.infer<typeof upsertListingsSchema>;

// --- Applications ---------------------------------------------------------------------------

export const channelSchema = z
  .object({ url: httpUrl, type: z.string().max(40).nullable() })
  .strict();

/** The network's reputation of a partner, from counts other instances reported. */
export const reputationSchema = z
  .object({
    level: z.enum(["new", "rising", "established", "trusted"]),
    /** Companies where the partner referred customers. */
    companies: count,
    referrals: count,
    activeCustomers: count,
    /** Share of settled commissions that were voided, 0..1. */
    voidRate: z.number().min(0).max(1),
  })
  .strict();
export type Reputation = z.infer<typeof reputationSchema>;

/** What an instance learns about an applicant before consent: no email, no real name. */
export const applicationSchema = z
  .object({
    applicationId: id,
    programId: id,
    profileId: id,
    displayName: z.string().min(1).max(120),
    verified: z.boolean(),
    channels: z.array(channelSchema).max(10),
    note: z.string().max(1000).nullable(),
    createdAt: z.iso.datetime(),
    /** Optional so instances and networks can upgrade independently. */
    reputation: reputationSchema.optional(),
  })
  .strict();
export type Application = z.infer<typeof applicationSchema>;

export const applicationsPageSchema = z
  .object({ applications: z.array(applicationSchema).max(100), cursor: z.string().max(64) })
  .strict();
export type ApplicationsPage = z.infer<typeof applicationsPageSchema>;

export const applicationDecisionSchema = z
  .object({ decision: z.enum(["approved", "rejected"]) })
  .strict();
export type ApplicationDecision = z.infer<typeof applicationDecisionSchema>;

// --- Consent --------------------------------------------------------------------------------

/**
 * Signed by the network (signToken) and handed to the instance through the browser after the
 * partner agrees to share their name and email with this instance's company.
 */
export const consentAssertionSchema = z
  .object({
    v: z.literal(1),
    instanceId: id,
    profileId: id,
    consentId: id,
    email: z.email(),
    displayName: z.string().min(1).max(120),
    /** Echo of the instance's state parameter (CSRF binding). */
    state: z.string().min(16).max(128),
    /** Unix seconds; short-lived. */
    exp: z.number().int(),
  })
  .strict();
export type ConsentAssertion = z.infer<typeof consentAssertionSchema>;

export const wellKnownSchema = z.object({ publicKey, protocol: z.literal("v1") }).strict();
export type WellKnown = z.infer<typeof wellKnownSchema>;

// --- Reports --------------------------------------------------------------------------------

/** Per partner who consented to link their network profile. Counts only, no amounts. */
export const partnerAggregateSchema = z
  .object({
    profileId: id,
    referrals: count,
    activeCustomers: count,
    approvedCommissions: count,
    voidedCommissions: count,
  })
  .strict();
export type PartnerAggregate = z.infer<typeof partnerAggregateSchema>;

/** Aggregated activity of one instance for one period. No row-level data. */
export const aggregateReportSchema = z
  .object({
    instanceId: id,
    periodStart: z.iso.datetime(),
    periodEnd: z.iso.datetime(),
    clicks: count,
    referrals: count,
    activePartners: count,
    /** Commission totals per currency, minor units. */
    commissions: z.array(z.object({ currency, earned: count, paid: count }).strict()).max(50),
    partners: z.array(partnerAggregateSchema).max(10_000).default([]),
  })
  .strict();
export type AggregateReport = z.infer<typeof aggregateReportSchema>;

export const errorResponseSchema = z
  .object({ error: z.object({ code: z.string(), message: z.string() }).strict() })
  .strict();
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
