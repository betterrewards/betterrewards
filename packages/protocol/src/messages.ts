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
  oauthExchange: "/v1/oauth/exchange",
  rotateKey: "/v1/instances/keys",
  self: "/v1/instances/self",
  product: "/v1/product",
  listings: "/v1/listings",
  partnersIndex: "/v1/partners/index",
  applications: "/v1/applications",
  claims: "/v1/claims",
  decision: (applicationId: string) =>
    `/v1/applications/${encodeURIComponent(applicationId)}/decision`,
  reports: "/v1/reports",
  /** Network's public key for verifying assertions and real-time queries (GET, unsigned). */
  wellKnown: "/.well-known/betterrewards-network.json",
  /** Browser OAuth2 authorization page on the network for one-click instance connection. */
  oauthAuthorize: "/oauth/authorize",
  /** Browser page on the network where an existing instance partner links their account. */
  partnerLink: "/link/partner",
  /**
   * Browser page on the network where a partner agrees to share their email and name with an
   * instance. Query: `instance`, `state` (16-128 base64url chars), `returnUrl` (on the
   * instance's APP_URL origin). The network redirects to `returnUrl` with `assertion`.
   */
  consent: "/consent",
  /** RESTful real-time query endpoint on the instance (GET, signed by the network). */
  instancePartnerSummary: (profileId: string) =>
    `/api/network/v1/partners/${encodeURIComponent(profileId)}/summary`,
  /** Browser form POST endpoint on the instance for one-click partner SSO from the network. */
  instanceSso: "/api/network/sso",
} as const;

const id = z.string().min(1).max(128);
const currency = z.string().regex(/^[a-z]{3}$/);
const count = z.number().int().nonnegative();
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "raw Ed25519 key, base64url");
const emailHash = z.string().regex(/^[0-9a-f]{64}$/, "HMAC-SHA256 hex digest");
const httpUrl = z.url().refine((url) => /^https?:\/\//.test(url), "must be http(s)");
const httpsUrl = z
  .url()
  .max(2048)
  .refine((url) => url.startsWith("https://"), "must be https");

// --- Registration & OAuth2 ------------------------------------------------------------------

/** Signed with the new key itself (proof of possession); there is no instance id yet. */
export const registerInstanceSchema = z
  .object({
    code: z.string().min(8).max(64),
    publicKey,
    appUrl: httpUrl,
    name: z.string().trim().min(1).max(80),
  })
  .strict();
export type RegisterInstance = z.infer<typeof registerInstanceSchema>;

export const registerInstanceResponseSchema = z
  .object({
    instanceId: id,
    companyId: id,
    productId: id,
    productSlug: z.string().min(1).max(80),
    companyName: z.string().min(1).max(120),
    /** Optional HMAC key for matching existing partners by email hash. */
    matchKey: z.string().min(32).max(128).optional(),
  })
  .strict();
export type RegisterInstanceResponse = z.infer<typeof registerInstanceResponseSchema>;

/** OAuth2 + PKCE exchange: signed with the instance's freshly generated key (proof of possession). */
export const oauthExchangeSchema = z
  .object({
    code: z.string().min(16).max(128),
    codeVerifier: z.string().min(32).max(128),
    publicKey,
    appUrl: httpUrl,
    name: z.string().trim().min(1).max(80),
  })
  .strict();
export type OAuthExchange = z.infer<typeof oauthExchangeSchema>;

export const oauthExchangeResponseSchema = z
  .object({
    instanceId: id,
    companyId: id,
    productId: id,
    productSlug: z.string().min(1).max(80),
    companyName: z.string().min(1).max(120),
    matchKey: z.string().min(32).max(128),
  })
  .strict();
export type OAuthExchangeResponse = z.infer<typeof oauthExchangeResponseSchema>;

/** Product profile snapshot pushed from the instance's settings. */
export const upsertProductSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    websiteUrl: httpsUrl.nullable(),
    logoUrl: httpsUrl.nullable(),
    about: z.string().trim().max(2000).nullable(),
  })
  .strict();
export type UpsertProduct = z.infer<typeof upsertProductSchema>;

export const billingProviderSchema = z.enum([
  "stripe",
  "paddle",
  "polar",
  "creem",
  "dodo",
  "app_store",
  "google_play",
  "revenuecat",
]);
export type BillingProvider = z.infer<typeof billingProviderSchema>;

/** Platforms a billing provider actually covers. Add mac/windows here when supported. */
export const billingPlatformSchema = z.enum(["web", "ios", "android"]);
export type BillingPlatform = z.infer<typeof billingPlatformSchema>;

export const billingModeSchema = z.enum(["live", "sandbox"]);
export type BillingMode = z.infer<typeof billingModeSchema>;

export const payoutMethodSchema = z.enum(["paypal", "wise", "bank_transfer", "alipay", "other"]);
export type PayoutMethod = z.infer<typeof payoutMethodSchema>;

export const payoutProviderSchema = z.enum(["paypal", "wise"]);
export type PayoutProvider = z.infer<typeof payoutProviderSchema>;

export const billingIntegrationSchema = z
  .object({
    provider: billingProviderSchema,
    mode: billingModeSchema,
    verified: z.boolean(),
    /** Optional for protocol-v1 compatibility with instances that predate platform reporting. */
    platforms: z.array(billingPlatformSchema).max(3).optional(),
  })
  .strict();
export type BillingIntegration = z.infer<typeof billingIntegrationSchema>;

/** Runtime integration & payout capabilities pushed by the instance via PUT /v1/instances/self. */
export const instanceCapabilitiesSchema = z
  .object({
    billing: z.array(billingIntegrationSchema).max(10),
    tracking: z
      .object({
        webSnippetVerified: z.boolean(),
        webAttributionVerified: z.boolean(),
      })
      .strict(),
    payouts: z
      .object({
        methods: z.array(payoutMethodSchema).max(10),
        automatedProviders: z.array(payoutProviderSchema).max(10),
        payoutDay: z.number().int().min(1).max(28).nullable(),
      })
      .strict(),
    autoApprovePartners: z.boolean(),
  })
  .strict();
export type InstanceCapabilities = z.infer<typeof instanceCapabilitiesSchema>;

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
    attributionWindowDays: z.number().int().min(1).max(365),
    /** Customer discount through the partner's Stripe promotion code, basis points. */
    discountBps: z.number().int().min(1).max(10_000).nullable(),
    /** Whether this program configures an Apple App Store promotional offer for referred buyers. */
    appStoreOffer: z.boolean(),
    /** Whether this program configures a Google Play offer for referred buyers. */
    googlePlayOffer: z.boolean(),
    /** The landing page partners send traffic to (its domain is verified by the network). */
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

// --- Partner index, claims, link tickets & SSO ----------------------------------------------

/** Desensitized partner index entry (no plaintext email). */
export const partnerIndexEntrySchema = z
  .object({
    partnerId: id,
    programId: id,
    emailHash,
    status: z.enum(["approved", "suspended"]),
    linkedProfileId: id.nullable(),
  })
  .strict();
export type PartnerIndexEntry = z.infer<typeof partnerIndexEntrySchema>;

/** Full replace of this instance's partner matching index. */
export const upsertPartnersIndexSchema = z
  .object({ partners: z.array(partnerIndexEntrySchema).max(10_000) })
  .strict();
export type UpsertPartnersIndex = z.infer<typeof upsertPartnersIndexSchema>;

/** A verified partner on the network claimed their existing membership(s) on this instance. */
export const partnerClaimSchema = z
  .object({
    claimId: id,
    profileId: id,
    emailHash,
    createdAt: z.iso.datetime(),
  })
  .strict();
export type PartnerClaim = z.infer<typeof partnerClaimSchema>;

export const partnerClaimsPageSchema = z
  .object({ claims: z.array(partnerClaimSchema).max(100), cursor: z.string().max(64) })
  .strict();
export type PartnerClaimsPage = z.infer<typeof partnerClaimsPageSchema>;

/** Signed by an instance when an existing partner clicks "Connect to betterrewards.network". */
export const partnerLinkTicketSchema = z
  .object({
    v: z.literal(1),
    instanceId: id,
    emailHash,
    displayName: z.string().min(1).max(120),
    /** Unix seconds; short-lived (e.g. 120s). */
    exp: z.number().int(),
  })
  .strict();
export type PartnerLinkTicket = z.infer<typeof partnerLinkTicketSchema>;

/** Signed by the network for one-click SSO into a linked instance's partner portal. */
export const partnerSsoAssertionSchema = z
  .object({
    v: z.literal(1),
    instanceId: id,
    profileId: id,
    email: z.email(),
    /** Single-use nonce (replay protection). */
    jti: z.string().min(16).max(128),
    /** Optional program id to open directly. */
    programId: id.optional(),
    /** Optional partner portal destination. */
    target: z
      .enum(["home", "payout-method", "links", "earnings", "commissions", "programs"])
      .optional(),
    /** Unix seconds; short-lived (60s). */
    exp: z.number().int(),
  })
  .strict();
export type PartnerSsoAssertion = z.infer<typeof partnerSsoAssertionSchema>;

// --- Real-time instance query (Network -> Instance RESTful GET) -----------------------------

export const partnerBalanceSchema = z
  .object({
    currency,
    pending: z.number().int(),
    approved: z.number().int(),
    paid: z.number().int(),
  })
  .strict();
export type PartnerBalance = z.infer<typeof partnerBalanceSchema>;

const partnerMembershipStatsSchema = z
  .object({
    clicks30d: count,
    customers30d: count,
    clicksTotal: count,
    customersTotal: count,
  })
  .strict();

const partnerNextPayoutSchema = z
  .object({
    currency,
    payable: count,
    minimum: count,
    ready: z.boolean(),
  })
  .strict()
  .refine((row) => row.ready === (row.payable > 0 && row.payable >= row.minimum), {
    message: "ready must be true only when payable reaches the minimum and is above zero",
  });

const partnerPaidByMonthSchema = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "YYYY-MM"),
    currency,
    amount: count,
  })
  .strict();

export const partnerMembershipSummarySchema = z
  .object({
    partnerId: id,
    programId: id,
    programName: z.string().min(1).max(120),
    status: z.enum(["pending", "approved", "suspended", "rejected"]),
    programOpen: z.boolean(),
    referralUrl: httpUrl.nullable(),
    shortUrl: httpUrl.nullable(),
    promotionCode: z.string().max(64).nullable(),
    balances: z.array(partnerBalanceSchema).max(20),
    stats: partnerMembershipStatsSchema,
    /** One row per currency, like `balances`. */
    nextPayout: z.array(partnerNextPayoutSchema).max(20),
    /** 12 months by up to 20 currencies. */
    paidByMonth: z.array(partnerPaidByMonthSchema).max(240),
  })
  .strict();
export type PartnerMembershipSummary = z.infer<typeof partnerMembershipSummarySchema>;

export const partnerSummaryResponseSchema = z
  .object({
    profileId: id,
    hasPayee: z.boolean(),
    nextPayoutOn: z.string().max(32).nullable(),
    memberships: z.array(partnerMembershipSummarySchema).max(100),
  })
  .strict();
export type PartnerSummaryResponse = z.infer<typeof partnerSummaryResponseSchema>;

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
