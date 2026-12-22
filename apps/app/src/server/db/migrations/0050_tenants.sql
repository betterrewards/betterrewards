-- Every row belongs to a tenant, so that one database can serve many products. An instance of its
-- own is one tenant, 'default', and works as before: what it has is assigned to it here.
-- See server/db/schema/tenants.ts and docs/ARCHITECTURE.md, "Tenancy".
CREATE TABLE "tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
INSERT INTO "tenants" ("id") VALUES ('default');
--> statement-breakpoint
-- Keys that become the tenant's own.
ALTER TABLE "commission_entries" DROP CONSTRAINT "commission_entries_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "commission_entries" DROP CONSTRAINT "commission_entries_referral_id_referrals_id_fk";
--> statement-breakpoint
ALTER TABLE "commission_entries" DROP CONSTRAINT "commission_entries_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "commission_entries" DROP CONSTRAINT "commission_entries_reverses_entry_fk";
--> statement-breakpoint
ALTER TABLE "commission_entry_events" DROP CONSTRAINT "commission_entry_events_entry_id_commission_entries_id_fk";
--> statement-breakpoint
ALTER TABLE "commission_entry_items" DROP CONSTRAINT "commission_entry_items_entry_id_commission_entries_id_fk";
--> statement-breakpoint
ALTER TABLE "partners" DROP CONSTRAINT "partners_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "payout_items" DROP CONSTRAINT "payout_items_payout_id_payouts_id_fk";
--> statement-breakpoint
ALTER TABLE "payout_items" DROP CONSTRAINT "payout_items_entry_id_commission_entries_id_fk";
--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_batch_id_payout_batches_id_fk";
--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "program_web_products" DROP CONSTRAINT "program_web_products_product_id_web_products_id_fk";
--> statement-breakpoint
ALTER TABLE "web_prices" DROP CONSTRAINT "web_prices_product_id_web_products_id_fk";
--> statement-breakpoint
ALTER TABLE "referrals" DROP CONSTRAINT "referrals_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "auth_rate_limits" DROP CONSTRAINT "auth_rate_limits_key_unique";
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_email_unique";
--> statement-breakpoint
ALTER TABLE "promotion_codes" DROP CONSTRAINT "promotion_codes_external_id_unique";
--> statement-breakpoint
ALTER TABLE "referral_codes" DROP CONSTRAINT "referral_codes_code_unique";
--> statement-breakpoint
ALTER TABLE "programs" DROP CONSTRAINT "programs_slug_unique";
--> statement-breakpoint
ALTER TABLE "referrals" DROP CONSTRAINT "referrals_customer_key_unique";
--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" DROP CONSTRAINT "mobile_attribution_tokens_platform_external_account_id_pk";
--> statement-breakpoint
ALTER TABLE "request_rate_limits" DROP CONSTRAINT "request_rate_limits_key_window_start_pk";
--> statement-breakpoint
ALTER TABLE "billing_events" DROP CONSTRAINT "billing_provider_events_pkey";
--> statement-breakpoint
ALTER TABLE "billing_provider_configs" DROP CONSTRAINT "billing_provider_configs_pkey";
--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" DROP CONSTRAINT "billing_provider_platforms_pkey";
--> statement-breakpoint
ALTER TABLE "payout_provider_configs" DROP CONSTRAINT "payout_provider_configs_pkey";
--> statement-breakpoint
ALTER TABLE "payout_provider_events" DROP CONSTRAINT "payout_provider_events_pkey";
--> statement-breakpoint
ALTER TABLE "brand_logos" DROP CONSTRAINT "brand_logos_pkey";
--> statement-breakpoint
ALTER TABLE "settings" DROP CONSTRAINT "settings_pkey";
--> statement-breakpoint
ALTER TABLE "web_prices" DROP CONSTRAINT "stripe_prices_pkey";
--> statement-breakpoint
ALTER TABLE "web_products" DROP CONSTRAINT "stripe_products_pkey";
--> statement-breakpoint
ALTER TABLE "job_ticks" DROP CONSTRAINT "job_ticks_pkey";
--> statement-breakpoint
DROP INDEX "commission_entries_earning_payment_key_unique";
--> statement-breakpoint
DROP INDEX "partners_requested_code_unique";
--> statement-breakpoint
DROP INDEX "promotion_codes_code_lower_unique";
--> statement-breakpoint
DROP INDEX "payouts_provider_payout_id_unique";
--> statement-breakpoint
DROP INDEX "programs_single_default";
--> statement-breakpoint
DROP INDEX "store_products_identity";
--> statement-breakpoint
-- The default is evaluated once here, so no table is rewritten.
ALTER TABLE "api_tokens" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "auth_rate_limits" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "verifications" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "billing_events" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "billing_provider_configs" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_entries" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_entry_events" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_entry_items" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "partner_groups" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "partner_overrides" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "partner_profiles" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "partner_proof_files" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "payee_details" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "referral_codes" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "payout_batches" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "payout_items" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "payout_provider_configs" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "payout_provider_events" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "brand_logos" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "program_material_files" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "program_materials" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "program_web_products" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "web_prices" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "web_products" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_ticks" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "request_rate_limits" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "clicks" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "referrals" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "referred_users" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "program_store_offers" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "program_store_products" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "store_products" ADD COLUMN "tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL;
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "auth_rate_limits" ADD CONSTRAINT "auth_rate_limits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "verifications" ADD CONSTRAINT "verifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_events" ADD CONSTRAINT "billing_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_provider_configs" ADD CONSTRAINT "billing_provider_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" ADD CONSTRAINT "billing_provider_platforms_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" ADD CONSTRAINT "mobile_attribution_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entry_events" ADD CONSTRAINT "commission_entry_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entry_items" ADD CONSTRAINT "commission_entry_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_groups" ADD CONSTRAINT "partner_groups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_overrides" ADD CONSTRAINT "partner_overrides_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_profiles" ADD CONSTRAINT "partner_profiles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_proof_files" ADD CONSTRAINT "partner_proof_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payee_details" ADD CONSTRAINT "payee_details_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD CONSTRAINT "promotion_codes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_batches" ADD CONSTRAINT "payout_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_items" ADD CONSTRAINT "payout_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_provider_configs" ADD CONSTRAINT "payout_provider_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_provider_events" ADD CONSTRAINT "payout_provider_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_logos" ADD CONSTRAINT "brand_logos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_material_files" ADD CONSTRAINT "program_material_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_materials" ADD CONSTRAINT "program_materials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_web_products" ADD CONSTRAINT "program_web_products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "programs" ADD CONSTRAINT "programs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "web_prices" ADD CONSTRAINT "web_prices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "web_products" ADD CONSTRAINT "web_products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_ticks" ADD CONSTRAINT "job_ticks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "request_rate_limits" ADD CONSTRAINT "request_rate_limits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referred_users" ADD CONSTRAINT "referred_users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_store_offers" ADD CONSTRAINT "program_store_offers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_store_products" ADD CONSTRAINT "program_store_products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "store_products" ADD CONSTRAINT "store_products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- What a provider or a person names (ids, codes, addresses) is unique within a tenant.
ALTER TABLE "billing_events" ADD CONSTRAINT "billing_events_id_tenant_id_pk" PRIMARY KEY("id","tenant_id");
--> statement-breakpoint
ALTER TABLE "billing_provider_configs" ADD CONSTRAINT "billing_provider_configs_tenant_id_provider_pk" PRIMARY KEY("tenant_id","provider");
--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" ADD CONSTRAINT "billing_provider_platforms_tenant_id_provider_pk" PRIMARY KEY("tenant_id","provider");
--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" ADD CONSTRAINT "mobile_attribution_tokens_pk" PRIMARY KEY("platform","external_account_id","tenant_id");
--> statement-breakpoint
ALTER TABLE "payout_provider_configs" ADD CONSTRAINT "payout_provider_configs_tenant_id_provider_pk" PRIMARY KEY("tenant_id","provider");
--> statement-breakpoint
ALTER TABLE "payout_provider_events" ADD CONSTRAINT "payout_provider_events_id_tenant_id_pk" PRIMARY KEY("id","tenant_id");
--> statement-breakpoint
ALTER TABLE "brand_logos" ADD CONSTRAINT "brand_logos_tenant_id_id_pk" PRIMARY KEY("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_tenant_id_id_pk" PRIMARY KEY("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "web_prices" ADD CONSTRAINT "web_prices_id_tenant_id_pk" PRIMARY KEY("id","tenant_id");
--> statement-breakpoint
ALTER TABLE "web_products" ADD CONSTRAINT "web_products_id_tenant_id_pk" PRIMARY KEY("id","tenant_id");
--> statement-breakpoint
ALTER TABLE "job_ticks" ADD CONSTRAINT "job_ticks_tenant_id_id_pk" PRIMARY KEY("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "request_rate_limits" ADD CONSTRAINT "request_rate_limits_tenant_id_key_window_start_pk" PRIMARY KEY("tenant_id","key","window_start");
--> statement-breakpoint
ALTER TABLE "auth_rate_limits" ADD CONSTRAINT "auth_rate_limits_key_unique" UNIQUE("key","tenant_id");
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_unique" UNIQUE("email","tenant_id");
--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD CONSTRAINT "promotion_codes_external_id_unique" UNIQUE("external_id","tenant_id");
--> statement-breakpoint
ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_code_unique" UNIQUE("code","tenant_id");
--> statement-breakpoint
ALTER TABLE "payout_batches" ADD CONSTRAINT "payout_batches_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "programs" ADD CONSTRAINT "programs_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "programs" ADD CONSTRAINT "programs_slug_unique" UNIQUE("slug","tenant_id");
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_customer_key_unique" UNIQUE("customer_key","tenant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "commission_entries_earning_payment_key_unique" ON "commission_entries" USING btree ("payment_key","tenant_id") WHERE "commission_entries"."kind" = 'earning';
--> statement-breakpoint
CREATE UNIQUE INDEX "partners_requested_code_unique" ON "partners" USING btree (lower("requested_code"),"tenant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_codes_code_lower_unique" ON "promotion_codes" USING btree (lower("code"),"tenant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_provider_payout_id_unique" ON "payouts" USING btree ("provider","provider_payout_id","tenant_id") WHERE "payouts"."provider_payout_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "programs_single_default" ON "programs" USING btree ("tenant_id") WHERE "programs"."is_default";
--> statement-breakpoint
CREATE UNIQUE INDEX "store_products_identity" ON "store_products" USING btree ("provider","product_id","base_plan_id","tenant_id");
--> statement-breakpoint
-- Money: keys carry the tenant, as foreign keys are checked past row-level security.
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_referral_fk" FOREIGN KEY ("tenant_id","referral_id") REFERENCES "public"."referrals"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_reverses_entry_fk" FOREIGN KEY ("tenant_id","reverses_entry_id") REFERENCES "public"."commission_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entry_events" ADD CONSTRAINT "commission_entry_events_entry_fk" FOREIGN KEY ("tenant_id","entry_id") REFERENCES "public"."commission_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entry_items" ADD CONSTRAINT "commission_entry_items_entry_fk" FOREIGN KEY ("tenant_id","entry_id") REFERENCES "public"."commission_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_items" ADD CONSTRAINT "payout_items_payout_fk" FOREIGN KEY ("tenant_id","payout_id") REFERENCES "public"."payouts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_items" ADD CONSTRAINT "payout_items_entry_fk" FOREIGN KEY ("tenant_id","entry_id") REFERENCES "public"."commission_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."payout_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_web_products" ADD CONSTRAINT "program_web_products_product_fk" FOREIGN KEY ("product_id","tenant_id") REFERENCES "public"."web_products"("id","tenant_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "web_prices" ADD CONSTRAINT "web_prices_product_fk" FOREIGN KEY ("product_id","tenant_id") REFERENCES "public"."web_products"("id","tenant_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- A tenant's own reads of whole tables.
CREATE INDEX "api_tokens_tenant_idx" ON "api_tokens" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "accounts_tenant_idx" ON "accounts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "auth_rate_limits_tenant_idx" ON "auth_rate_limits" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "sessions_tenant_idx" ON "sessions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "users_tenant_idx" ON "users" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "verifications_tenant_idx" ON "verifications" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "billing_events_tenant_idx" ON "billing_events" USING btree ("tenant_id","received_at");
--> statement-breakpoint
CREATE INDEX "mobile_attribution_tokens_tenant_idx" ON "mobile_attribution_tokens" USING btree ("tenant_id");--> statement-breakpoint
DROP INDEX "mobile_attribution_tokens_account_idx";--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" ADD COLUMN "account_key" text GENERATED ALWAYS AS (lower("external_account_id")) STORED NOT NULL;--> statement-breakpoint
CREATE INDEX "mobile_attribution_tokens_account_idx" ON "mobile_attribution_tokens" USING btree ("account_key");
--> statement-breakpoint
CREATE INDEX "commission_entries_tenant_idx" ON "commission_entries" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "commission_entry_events_tenant_idx" ON "commission_entry_events" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "commission_entry_items_tenant_idx" ON "commission_entry_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "partner_groups_tenant_idx" ON "partner_groups" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "partner_overrides_tenant_idx" ON "partner_overrides" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "partner_profiles_tenant_idx" ON "partner_profiles" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "partner_proof_files_tenant_idx" ON "partner_proof_files" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "partners_tenant_idx" ON "partners" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "payee_details_tenant_idx" ON "payee_details" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "promotion_codes_tenant_idx" ON "promotion_codes" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "referral_codes_tenant_idx" ON "referral_codes" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "payout_items_tenant_idx" ON "payout_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "payout_provider_events_tenant_idx" ON "payout_provider_events" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "payouts_tenant_idx" ON "payouts" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "webhook_deliveries_tenant_idx" ON "webhook_deliveries" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "webhook_endpoints_tenant_idx" ON "webhook_endpoints" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "program_material_files_tenant_idx" ON "program_material_files" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "program_materials_tenant_idx" ON "program_materials" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "program_web_products_tenant_idx" ON "program_web_products" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "web_prices_tenant_idx" ON "web_prices" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "web_products_tenant_idx" ON "web_products" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "risk_flags_tenant_idx" ON "risk_flags" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "audit_events_tenant_idx" ON "audit_events" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "clicks_tenant_idx" ON "clicks" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "referrals_tenant_idx" ON "referrals" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX "referred_users_tenant_idx" ON "referred_users" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "program_store_offers_tenant_idx" ON "program_store_offers" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "program_store_products_tenant_idx" ON "program_store_products" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "store_products_tenant_idx" ON "store_products" USING btree ("tenant_id");
--> statement-breakpoint
-- Rows a connection did not name the tenant of are neither shown to it nor accepted.
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "api_tokens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "accounts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "auth_rate_limits" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "verifications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_provider_configs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "commission_entries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "commission_entry_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "commission_entry_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "partner_groups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "partner_overrides" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "partner_profiles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "partner_proof_files" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "partners" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payee_details" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "promotion_codes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "referral_codes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payout_batches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payout_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payout_provider_configs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payout_provider_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payouts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "brand_logos" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "program_material_files" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "program_materials" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "program_web_products" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "programs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "web_prices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "web_products" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "risk_flags" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_ticks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "request_rate_limits" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "clicks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "referrals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "referred_users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "program_store_offers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "program_store_products" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_products" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "api_tokens" AS PERMISSIVE FOR ALL TO public USING ("api_tokens"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("api_tokens"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "accounts" AS PERMISSIVE FOR ALL TO public USING ("accounts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("accounts"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "auth_rate_limits" AS PERMISSIVE FOR ALL TO public USING ("auth_rate_limits"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("auth_rate_limits"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sessions" AS PERMISSIVE FOR ALL TO public USING ("sessions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("sessions"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "users" AS PERMISSIVE FOR ALL TO public USING ("users"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("users"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "verifications" AS PERMISSIVE FOR ALL TO public USING ("verifications"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("verifications"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "billing_events" AS PERMISSIVE FOR ALL TO public USING ("billing_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("billing_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "billing_provider_configs" AS PERMISSIVE FOR ALL TO public USING ("billing_provider_configs"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("billing_provider_configs"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "billing_provider_platforms" AS PERMISSIVE FOR ALL TO public USING ("billing_provider_platforms"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("billing_provider_platforms"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mobile_attribution_tokens" AS PERMISSIVE FOR ALL TO public USING ("mobile_attribution_tokens"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("mobile_attribution_tokens"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "commission_entries" AS PERMISSIVE FOR ALL TO public USING ("commission_entries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("commission_entries"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "commission_entry_events" AS PERMISSIVE FOR ALL TO public USING ("commission_entry_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("commission_entry_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "commission_entry_items" AS PERMISSIVE FOR ALL TO public USING ("commission_entry_items"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("commission_entry_items"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "partner_groups" AS PERMISSIVE FOR ALL TO public USING ("partner_groups"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("partner_groups"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "partner_overrides" AS PERMISSIVE FOR ALL TO public USING ("partner_overrides"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("partner_overrides"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "partner_profiles" AS PERMISSIVE FOR ALL TO public USING ("partner_profiles"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("partner_profiles"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "partner_proof_files" AS PERMISSIVE FOR ALL TO public USING ("partner_proof_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("partner_proof_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "partners" AS PERMISSIVE FOR ALL TO public USING ("partners"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("partners"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payee_details" AS PERMISSIVE FOR ALL TO public USING ("payee_details"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("payee_details"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion_codes" AS PERMISSIVE FOR ALL TO public USING ("promotion_codes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("promotion_codes"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referral_codes" AS PERMISSIVE FOR ALL TO public USING ("referral_codes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("referral_codes"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payout_batches" AS PERMISSIVE FOR ALL TO public USING ("payout_batches"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("payout_batches"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payout_items" AS PERMISSIVE FOR ALL TO public USING ("payout_items"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("payout_items"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payout_provider_configs" AS PERMISSIVE FOR ALL TO public USING ("payout_provider_configs"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("payout_provider_configs"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payout_provider_events" AS PERMISSIVE FOR ALL TO public USING ("payout_provider_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("payout_provider_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payouts" AS PERMISSIVE FOR ALL TO public USING ("payouts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("payouts"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_deliveries" AS PERMISSIVE FOR ALL TO public USING ("webhook_deliveries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("webhook_deliveries"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_endpoints" AS PERMISSIVE FOR ALL TO public USING ("webhook_endpoints"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("webhook_endpoints"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "brand_logos" AS PERMISSIVE FOR ALL TO public USING ("brand_logos"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("brand_logos"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "program_material_files" AS PERMISSIVE FOR ALL TO public USING ("program_material_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("program_material_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "program_materials" AS PERMISSIVE FOR ALL TO public USING ("program_materials"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("program_materials"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "program_web_products" AS PERMISSIVE FOR ALL TO public USING ("program_web_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("program_web_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "programs" AS PERMISSIVE FOR ALL TO public USING ("programs"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("programs"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "settings" AS PERMISSIVE FOR ALL TO public USING ("settings"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("settings"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "web_prices" AS PERMISSIVE FOR ALL TO public USING ("web_prices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("web_prices"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "web_products" AS PERMISSIVE FOR ALL TO public USING ("web_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("web_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "risk_flags" AS PERMISSIVE FOR ALL TO public USING ("risk_flags"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("risk_flags"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_events" AS PERMISSIVE FOR ALL TO public USING ("audit_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("audit_events"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_ticks" AS PERMISSIVE FOR ALL TO public USING ("job_ticks"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("job_ticks"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "request_rate_limits" AS PERMISSIVE FOR ALL TO public USING ("request_rate_limits"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("request_rate_limits"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "clicks" AS PERMISSIVE FOR ALL TO public USING ("clicks"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("clicks"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referrals" AS PERMISSIVE FOR ALL TO public USING ("referrals"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("referrals"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referred_users" AS PERMISSIVE FOR ALL TO public USING ("referred_users"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("referred_users"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "program_store_offers" AS PERMISSIVE FOR ALL TO public USING ("program_store_offers"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("program_store_offers"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "program_store_products" AS PERMISSIVE FOR ALL TO public USING ("program_store_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("program_store_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "store_products" AS PERMISSIVE FOR ALL TO public USING ("store_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("store_products"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tenants" AS PERMISSIVE FOR ALL TO public USING ("tenants"."id" = nullif(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
-- The ledger stays append-only; its rows go only with their tenant.
CREATE OR REPLACE FUNCTION commission_entries_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' THEN
      RAISE EXCEPTION 'commission_entries: new entries must be pending (entry %)', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO commission_entry_events (tenant_id, entry_id, from_state, to_state)
      VALUES (NEW.tenant_id, NEW.id, NULL, NEW.state);
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'commission_entries is append-only: delete is not allowed (entry %)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.referral_id IS DISTINCT FROM OLD.referral_id
    OR NEW.program_id IS DISTINCT FROM OLD.program_id
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.amount IS DISTINCT FROM OLD.amount
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.available_at IS DISTINCT FROM OLD.available_at
    OR NEW.payment_key IS DISTINCT FROM OLD.payment_key
    OR NEW.reverses_entry_id IS DISTINCT FROM OLD.reverses_entry_id
    OR NEW.commissionable_revenue IS DISTINCT FROM OLD.commissionable_revenue
    OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'commission_entries is append-only: only state may change (entry %)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.state IS NOT DISTINCT FROM OLD.state THEN
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at
      OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
      OR NEW.voided_at IS DISTINCT FROM OLD.voided_at
      OR NEW.void_reason IS DISTINCT FROM OLD.void_reason
    THEN
      RAISE EXCEPTION 'commission_entries: state timestamps change only with the state (entry %)', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.state = 'pending' AND NEW.state IN ('approved', 'void'))
    OR (OLD.state = 'approved' AND NEW.state IN ('paid', 'void'))
  ) THEN
    RAISE EXCEPTION 'Illegal ledger state transition: % -> % (entry %)', OLD.state, NEW.state, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.state = 'approved' THEN NEW.approved_at := coalesce(NEW.approved_at, now()); END IF;
  IF NEW.state = 'paid' THEN NEW.paid_at := coalesce(NEW.paid_at, now()); END IF;
  IF NEW.state = 'void' THEN NEW.voided_at := coalesce(NEW.voided_at, now()); END IF;

  INSERT INTO commission_entry_events (tenant_id, entry_id, from_state, to_state, reason)
    VALUES (OLD.tenant_id, OLD.id, OLD.state, NEW.state, CASE WHEN NEW.state = 'void' THEN NEW.void_reason END);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION commission_entry_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'commission_entry_events is append-only'
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
-- What whoever runs a shared database calls, connected as its owner. Nobody else may.
CREATE FUNCTION create_tenant(new_tenant text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO tenants (id) VALUES (new_tenant);
  INSERT INTO settings (tenant_id, id) VALUES (new_tenant, 1);
END;
$$;
--> statement-breakpoint
-- Deletes a tenant with everything it has, its ledger and queued jobs included. False when there
-- is no such tenant. A self-hosted instance's only tenant is refused.
CREATE FUNCTION delete_tenant(old_tenant text) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  queue_name text;
BEGIN
  IF old_tenant = 'default' THEN
    RAISE EXCEPTION 'the default tenant cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  DELETE FROM tenants WHERE id = old_tenant;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF to_regclass('pgboss.queue') IS NOT NULL THEN
    FOR queue_name IN
      EXECUTE 'SELECT name FROM pgboss.queue WHERE split_part(name, ''/'', 2) = $1' USING old_tenant
    LOOP
      EXECUTE 'SELECT pgboss.delete_queue($1)' USING queue_name;
    END LOOP;
  END IF;
  RETURN true;
END;
$$;
--> statement-breakpoint
-- For a database that holds one tenant's export from a shared one: makes it the tenant of a
-- self-hosted instance. The keys that name the tenant are taken off and put back, so this is for
-- a database nothing else uses yet; it refuses one with other tenants.
CREATE FUNCTION adopt_tenant(exported text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  tenant_table regclass;
  foreign_key record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = exported)
    OR EXISTS (SELECT 1 FROM tenants WHERE id <> exported)
  THEN
    RAISE EXCEPTION 'this database does not hold just the tenant %', exported
      USING ERRCODE = 'restrict_violation';
  END IF;
  CREATE TEMP TABLE tenant_keys ON COMMIT DROP AS
    SELECT k.conrelid::regclass AS on_table, k.conname AS name, pg_get_constraintdef(k.oid) AS definition
    FROM pg_constraint k
    JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
    WHERE k.contype = 'f' AND a.attname = 'tenant_id' AND k.connamespace = 'public'::regnamespace;
  FOR foreign_key IN SELECT * FROM tenant_keys LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', foreign_key.on_table, foreign_key.name);
  END LOOP;
  FOR tenant_table IN
    SELECT attrelid::regclass FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE a.attname = 'tenant_id' AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
  LOOP
    EXECUTE format('ALTER TABLE %s DISABLE TRIGGER USER', tenant_table);
    EXECUTE format('UPDATE %s SET tenant_id = ''default''', tenant_table);
    EXECUTE format('ALTER TABLE %s ENABLE TRIGGER USER', tenant_table);
  END LOOP;
  UPDATE tenants SET id = 'default';
  FOR foreign_key IN SELECT * FROM tenant_keys LOOP
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s',
      foreign_key.on_table, foreign_key.name, foreign_key.definition);
  END LOOP;
END;
$$;
--> statement-breakpoint
-- What the app may do in a shared database: read and write rows, within the policies. Run again
-- after every migration, for the tables it added (`migrate` with APP_DATABASE_ROLE does).
CREATE FUNCTION grant_app_role(app_role text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  queue_table text;
  queue_column text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = app_role AND (rolsuper OR rolbypassrls OR pg_has_role(rolname, current_user, 'USAGE'))
  ) THEN
    RAISE EXCEPTION 'role % is not subject to row-level security', app_role
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA public, drizzle TO %I', app_role);
  -- The sequences are for an export (pg_dump reads their values).
  EXECUTE format('GRANT SELECT ON drizzle.__drizzle_migrations TO %I', app_role);
  EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA drizzle, public TO %I', app_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', app_role);
  EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON tenants FROM %I', app_role);
  EXECUTE format('REVOKE DELETE ON commission_entries FROM %I', app_role);
  EXECUTE format('REVOKE UPDATE, DELETE ON commission_entry_events FROM %I', app_role);
  IF to_regnamespace('pgboss') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA pgboss TO %I', app_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO %I', app_role);
  -- Holds statements that pg-boss runs as the owner when it upgrades.
  EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON pgboss.bam FROM %I', app_role);
  -- Queues are named <queue>/<tenant> (server/queue.ts).
  FOR queue_table, queue_column IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN pg_class t ON t.oid = to_regclass(format('pgboss.%I', c.table_name))
    WHERE c.table_schema = 'pgboss' AND c.column_name IN ('name', 'child_name')
      AND c.table_name <> 'bam' AND NOT t.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE pgboss.%I ENABLE ROW LEVEL SECURITY', queue_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON pgboss.%I USING (split_part(%I, ''/'', 2) = nullif(current_setting(''app.tenant_id'', true), ''''))',
      queue_table, queue_column);
  END LOOP;
  EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA pgboss TO %I', app_role);
  EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO %I', app_role);
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION create_tenant(text), delete_tenant(text), adopt_tenant(text), grant_app_role(text) FROM PUBLIC;
