import { PAYEE_METHODS } from "@betterrewards/core";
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
    /** One line under the name. */
    tagline: z.string().nullable(),
    /** Limited Markdown: `##` headings, `-` and `1.` lists, `**bold**` and `[words](https://…)`. */
    about: z.string().nullable(),
    /** Who the product is for, as short labels. */
    audiences: z.array(z.string()),
    /** Pictures for the product's page, in order; the first is the cover. */
    images: z.array(
      z.object({
        url: z.string(),
        caption: z.string().nullable(),
        width: z.number().int(),
        height: z.number().int(),
      }),
    ),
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

const rateSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("percent"), bps: z.number().int() }),
  z.object({ type: z.literal("flat"), amount: z.number().int(), currency: z.string() }),
]);
const durationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("first_payment") }),
  z.object({ kind: z.literal("fixed_months"), months: z.number().int() }),
  z.object({ kind: z.literal("lifetime") }),
]);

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
    rate: rateSchema,
    duration: durationSchema,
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
  /** One person's memberships, whatever the case of the address. */
  email: z.email().optional(),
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
        /** What the owner told the partner about a rejection or suspension. */
        status_reason: z.string().nullable(),
        program_open: z.boolean(),
        /** The terms in force for this partner, which may differ from the program's. */
        terms: z.object({
          rate: rateSchema,
          duration: durationSchema,
          hold_days: z.number().int(),
        }),
        landing_url: z.string(),
        /** The owner's notes on how to promote the program. */
        promo_notes: z.string().nullable(),
        /** What the partner's customers save; null while nothing can give the discount. */
        discount_bps: z.number().int().nullable(),
        /** The code behind the links, which customers can also type; null with the links. */
        referral_code: z.string().nullable(),
        referral_url: z.string().nullable(),
        short_url: z.string().nullable(),
        /** The phones `short_url` takes to the product's app or its store instead of the website. */
        short_link_apps: z.array(z.enum(["ios", "android"])),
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

export const partnerCommissionsSchema = z
  .object({
    /** The latest 200, newest first. */
    commissions: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["earning", "reversal"]),
        state: z.enum(["pending", "approved", "paid", "void"]),
        void_reason: z.string().nullable(),
        currency: z.string(),
        /** Negative for a reversal. */
        amount: z.number().int(),
        revenue: z.number().int().nullable(),
        products: z.array(z.string()),
        /** How the customer was referred; null when no referral is behind the entry. */
        source: z.enum(["click", "promotion_code", "manual"]).nullable(),
        renewal: z.boolean(),
        /** Paid in the payment provider's test or sandbox mode: no real sale. */
        test: z.boolean(),
        /** When a pending commission becomes payable. */
        available_at: isoTime,
        created_at: isoTime,
      }),
    ),
  })
  .meta({ id: "PartnerCommissions" });

export const partnerPayoutsSchema = z
  .object({
    balances: z.array(
      z.object({
        currency: z.string(),
        /** Approved and in no payout yet. */
        payable: z.number().int(),
        /** Held by a payout that is not paid yet. */
        in_payout: z.number().int(),
        on_hold: z.number().int(),
        paid: z.number().int(),
        /** The smallest payable balance that is paid out. */
        minimum: z.number().int(),
      }),
    ),
    /** The latest 100, newest first. */
    payouts: z.array(
      money.extend({
        id: z.string(),
        status: z.enum(["pending", "submitted", "paid", "failed"]),
        reference: z.string().nullable(),
        error: z.string().nullable(),
        paid_at: isoTime.nullable(),
        created_at: isoTime,
      }),
    ),
    next_payout_on: isoDay.nullable(),
    /** The first money still on hold: when it clears and which payout it lands in. */
    upcoming: money
      .extend({
        payable_on: isoTime,
        paid_on: isoTime.nullable(),
        below_minimum: z.boolean(),
        minimum: z.number().int(),
      })
      .nullable(),
  })
  .meta({ id: "PartnerPayouts" });

export const partnerAnalyticsQuerySchema = z.object({
  days: z.enum(["7", "30", "90"]).default("30"),
});

export const partnerAnalyticsSchema = z
  .object({
    from: isoTime,
    to: isoTime,
    days: z.number().int(),
    totals: z.object({
      clicks: z.number().int(),
      /** Clicks without bots. */
      visits: z.number().int(),
      signups: z.number().int(),
      customers: z.number().int(),
      /** Of those, through a link: compare with visits for a conversion rate. */
      link_customers: z.number().int(),
      conversions: z.number().int(),
      money: z.array(
        z.object({
          currency: z.string(),
          revenue: z.number().int(),
          commission: z.number().int(),
        }),
      ),
    }),
    daily: z.array(z.object({ day: isoDay, clicks: z.number().int(), visits: z.number().int() })),
    /**
     * Visits per site they came from; null when the browser sent none. `(other)`, here and in
     * `channels`, stands for the rest of a day with very many different ones.
     */
    referrers: z.array(z.object({ host: z.string().nullable(), visits: z.number().int() })),
    /** Visits per `utm_source` or tag the partner put on the link. */
    channels: z.array(z.object({ channel: z.string(), visits: z.number().int() })),
  })
  .meta({ id: "PartnerAnalytics" });

export const partnerMaterialsSchema = z
  .object({
    materials: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["text", "link", "image"]),
        title: z.string(),
        body: z.string().nullable(),
        url: z.string().nullable(),
        /** An image's type and size; its bytes are at /materials/{material_id}/image. */
        mime_type: z.string().nullable(),
        size_bytes: z.number().int().nullable(),
        updated_at: isoTime,
      }),
    ),
  })
  .meta({ id: "PartnerMaterials" });

export const payeeSchema = z
  .object({
    /** Null until the partner sets one. */
    payee: z
      .object({
        method: z.enum(PAYEE_METHODS),
        /** One line to recognize it by, account numbers masked; null when it cannot be shown. */
        summary: z.string().nullable(),
        updated_at: isoTime,
      })
      .nullable(),
    /** What the owner can pay with. */
    available_methods: z.array(z.enum(PAYEE_METHODS)),
  })
  .meta({ id: "Payee" });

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
