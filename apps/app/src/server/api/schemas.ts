import { z } from "zod";
import { apiScopeSchema } from "./scopes";

// The Admin API's wire format: request bodies and responses, snake_case. The same schemas
// write the OpenAPI document (openapi.ts), and the tests check responses against them.

const isoTime = z.iso.datetime({ offset: true });
const isoDay = z.iso.date();
const partnerStatus = z.enum(["pending", "approved", "rejected", "suspended"]);

export const errorSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    }),
  })
  .meta({ id: "Error" });

export const productSchema = z
  .object({
    name: z.string(),
    website_url: z.string().nullable(),
    logo_url: z.string().nullable(),
    about: z.string().nullable(),
  })
  .meta({ id: "Product" });

export const instanceSchema = z
  .object({
    api_version: z.literal("1"),
    app_url: z.string(),
    product: productSchema,
    capabilities: z.object({
      billing: z.array(
        z.object({
          provider: z.string(),
          mode: z.enum(["live", "sandbox"]),
          verified: z.boolean(),
          platforms: z.array(z.enum(["web", "ios", "android"])),
        }),
      ),
      tracking: z.object({
        web_snippet_verified: z.boolean(),
        web_attribution_verified: z.boolean(),
        verified_origin: z.string().nullable(),
      }),
      payouts: z.object({
        methods: z.array(z.string()),
        automated_providers: z.array(z.string()),
        payout_day: z.number().int().nullable(),
      }),
      auto_approve_partners: z.boolean(),
    }),
    /** Applications must carry this version as accepted_terms_version. */
    partner_agreement: z.object({ version: z.string(), text: z.string() }).nullable(),
    /**
     * When the owner or an admin last used the console, to within a day. Null once their sessions
     * have ended (signed out, or unused for a week).
     */
    last_admin_active_at: isoTime.nullable(),
  })
  .meta({ id: "Instance" });

export const programSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    status: z.enum(["active", "archived"]),
    open: z.boolean(),
    /** Discoverable without the join link; directories list only open and listed programs. */
    listed: z.boolean(),
    ends_at: isoTime.nullable(),
    rate: z.discriminatedUnion("type", [
      z.object({ type: z.literal("percent"), bps: z.number().int() }),
      z.object({ type: z.literal("flat"), amount: z.number().int(), currency: z.string() }),
    ]),
    duration: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("first_payment") }),
      z.object({ kind: z.literal("fixed_months"), months: z.number().int() }),
      z.object({ kind: z.literal("lifetime") }),
    ]),
    hold_days: z.number().int(),
    attribution_window_days: z.number().int(),
    discount_bps: z.number().int().nullable(),
    app_store_offer: z.boolean(),
    google_play_offer: z.boolean(),
    landing_url: z.string(),
    join_url: z.string(),
    created_at: isoTime,
    updated_at: isoTime,
  })
  .meta({ id: "Program" });

export const programListSchema = z.object({ programs: z.array(programSchema) });

export const partnerSchema = z
  .object({
    id: z.string(),
    program_id: z.string(),
    email: z.string(),
    name: z.string(),
    status: partnerStatus,
    external_id: z.string().nullable(),
    source: z.string().nullable(),
    source_ref: z.string().nullable(),
    left: z.boolean(),
    created_at: isoTime,
    updated_at: isoTime,
    stats: z.object({
      referrals: z.number().int(),
      active_customers: z.number().int(),
      approved_commissions: z.number().int(),
      voided_commissions: z.number().int(),
    }),
  })
  .meta({ id: "Partner" });

export const partnerListSchema = z.object({
  partners: z.array(partnerSchema),
  /** Pass as `cursor` for the next page; null on the last page. */
  next_cursor: z.string().nullable(),
});

export const partnerListQuerySchema = z.object({
  source: z.string().max(40).optional(),
  program_id: z.string().max(64).optional(),
  updated_since: isoTime.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const money = z.object({ currency: z.string(), amount: z.number().int() });

export const partnerSummarySchema = z
  .object({
    has_payee: z.boolean(),
    next_payout_on: isoDay.nullable(),
    memberships: z.array(
      z.object({
        partner_id: z.string(),
        program_id: z.string(),
        program_name: z.string(),
        status: partnerStatus,
        program_open: z.boolean(),
        referral_url: z.string().nullable(),
        short_url: z.string().nullable(),
        promotion_code: z.string().nullable(),
        balances: z.array(
          z.object({
            currency: z.string(),
            pending: z.number().int(),
            approved: z.number().int(),
            paid: z.number().int(),
          }),
        ),
        stats: z.object({
          clicks30d: z.number().int(),
          customers30d: z.number().int(),
          clicks_total: z.number().int(),
          customers_total: z.number().int(),
        }),
        next_payout: z.array(
          z.object({
            currency: z.string(),
            payable: z.number().int(),
            minimum: z.number().int(),
            ready: z.boolean(),
          }),
        ),
        paid_by_month: z.array(money.extend({ month: z.string() })),
      }),
    ),
  })
  .meta({ id: "PartnerSummary" });

export const dailyReportQuerySchema = z.object({ from: isoDay, to: isoDay });

export const dailyReportSchema = z
  .object({
    days: z.array(
      z.object({
        day: isoDay,
        clicks: z.number().int(),
        referrals: z.number().int(),
        active_partners: z.number().int(),
        commissions: z.array(
          z.object({
            currency: z.string(),
            earned: z.number().int(),
            paid: z.number().int(),
            revenue: z.number().int(),
            revenue_reversed: z.number().int(),
          }),
        ),
      }),
    ),
  })
  .meta({ id: "DailyReport" });

export const webhookEndpointSchema = z
  .object({
    id: z.string(),
    url: z.string(),
    description: z.string().nullable(),
    event_types: z.array(z.string()),
    enabled: z.boolean(),
    created_at: isoTime,
  })
  .meta({ id: "WebhookEndpoint" });

export const webhookEndpointListSchema = z.object({ endpoints: z.array(webhookEndpointSchema) });

export const createdWebhookEndpointSchema = webhookEndpointSchema.extend({
  /** Verifies the BetterRewards-Signature header. Shown again in the console, never here. */
  secret: z.string(),
});

export const applicationSchema = z
  .object({
    partner_id: z.string(),
    program_id: z.string(),
    status: partnerStatus,
    /** False when this repeated an earlier application, or the email was already a member. */
    created: z.boolean(),
  })
  .meta({ id: "Application" });

export const tokenScopesSchema = z.array(apiScopeSchema);
