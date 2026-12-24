-- Amounts of money in 64 bits: 2^31 minor units is only IDR 21 million, about USD 1,300.
ALTER TABLE "billing_events" ALTER COLUMN "refund_amount_minor" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "commission_entries"
	ALTER COLUMN "amount" SET DATA TYPE bigint,
	ALTER COLUMN "commissionable_revenue" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "commission_entry_items" ALTER COLUMN "amount" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "partner_groups" ALTER COLUMN "rate_amount" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "partner_overrides" ALTER COLUMN "rate_amount" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "payouts" ALTER COLUMN "amount" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "programs" ALTER COLUMN "rate_amount" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "web_prices" ALTER COLUMN "unit_amount" SET DATA TYPE bigint;
--> statement-breakpoint
ALTER TABLE "store_products" ALTER COLUMN "reference_price_minor" SET DATA TYPE bigint;
--> statement-breakpoint
-- Every foreign key to a row of a tenant includes the tenant. Foreign keys are checked past
-- row-level security, so with the id alone a row could name one of another tenant.
ALTER TABLE "api_tokens" DROP CONSTRAINT "api_tokens_created_by_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" DROP CONSTRAINT "mobile_attribution_tokens_click_id_clicks_id_fk";
--> statement-breakpoint
ALTER TABLE "partner_groups" DROP CONSTRAINT "partner_groups_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "partner_overrides" DROP CONSTRAINT "partner_overrides_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "partner_profiles" DROP CONSTRAINT "partner_profiles_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "partner_proof_files" DROP CONSTRAINT "partner_proof_files_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "partners" DROP CONSTRAINT "partners_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "partners" DROP CONSTRAINT "partners_group_program_fk";
--> statement-breakpoint
ALTER TABLE "payee_details" DROP CONSTRAINT "payee_details_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "promotion_codes" DROP CONSTRAINT "promotion_codes_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "promotion_codes" DROP CONSTRAINT "promotion_codes_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "referral_codes" DROP CONSTRAINT "referral_codes_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "payout_provider_events" DROP CONSTRAINT "payout_provider_events_payout_id_payouts_id_fk";
--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_submitted_by_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_paid_by_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" DROP CONSTRAINT "webhook_deliveries_endpoint_id_webhook_endpoints_id_fk";
--> statement-breakpoint
ALTER TABLE "program_material_files" DROP CONSTRAINT "program_material_files_material_id_program_materials_id_fk";
--> statement-breakpoint
ALTER TABLE "program_materials" DROP CONSTRAINT "program_materials_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "program_web_products" DROP CONSTRAINT "program_web_products_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "risk_flags" DROP CONSTRAINT "risk_flags_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "risk_flags" DROP CONSTRAINT "risk_flags_resolved_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "audit_events" DROP CONSTRAINT "audit_events_actor_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "clicks" DROP CONSTRAINT "clicks_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "referrals" DROP CONSTRAINT "referrals_click_id_clicks_id_fk";
--> statement-breakpoint
ALTER TABLE "referrals" DROP CONSTRAINT "referrals_promotion_code_id_promotion_codes_id_fk";
--> statement-breakpoint
ALTER TABLE "referrals" DROP CONSTRAINT "referrals_root_referral_id_referrals_id_fk";
--> statement-breakpoint
ALTER TABLE "referred_users" DROP CONSTRAINT "referred_users_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "referred_users" DROP CONSTRAINT "referred_users_click_id_clicks_id_fk";
--> statement-breakpoint
ALTER TABLE "program_store_offers" DROP CONSTRAINT "program_store_offers_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "program_store_offers" DROP CONSTRAINT "program_store_offers_store_product_id_store_products_id_fk";
--> statement-breakpoint
ALTER TABLE "program_store_products" DROP CONSTRAINT "program_store_products_program_id_programs_id_fk";
--> statement-breakpoint
ALTER TABLE "program_store_products" DROP CONSTRAINT "program_store_products_store_product_id_store_products_id_fk";
--> statement-breakpoint
ALTER TABLE "program_store_products" DROP CONSTRAINT "program_store_products_referral_product_id_store_products_id_fk";
--> statement-breakpoint
DROP INDEX "users_tenant_idx";
--> statement-breakpoint
DROP INDEX "partner_groups_tenant_idx";
--> statement-breakpoint
DROP INDEX "partner_groups_id_program_unique";
--> statement-breakpoint
DROP INDEX "promotion_codes_tenant_idx";
--> statement-breakpoint
DROP INDEX "webhook_endpoints_tenant_idx";
--> statement-breakpoint
DROP INDEX "program_materials_tenant_idx";
--> statement-breakpoint
DROP INDEX "store_products_tenant_idx";
--> statement-breakpoint
ALTER TABLE "clicks" DROP CONSTRAINT "clicks_pkey";
--> statement-breakpoint
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_id_tenant_id_pk" PRIMARY KEY("id","tenant_id");
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "partner_groups" ADD CONSTRAINT "partner_groups_tenant_id_program_unique" UNIQUE("tenant_id","id","program_id");
--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD CONSTRAINT "promotion_codes_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "program_materials" ADD CONSTRAINT "program_materials_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "store_products" ADD CONSTRAINT "store_products_tenant_id_unique" UNIQUE("tenant_id","id");
--> statement-breakpoint
-- "SET NULL" names its column: without, it would clear the tenant as well (Postgres 15).
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_created_by_user_fk" FOREIGN KEY ("tenant_id","created_by_user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE SET NULL ("created_by_user_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mobile_attribution_tokens" ADD CONSTRAINT "mobile_attribution_tokens_click_fk" FOREIGN KEY ("tenant_id","click_id") REFERENCES "public"."clicks"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_groups" ADD CONSTRAINT "partner_groups_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_overrides" ADD CONSTRAINT "partner_overrides_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_profiles" ADD CONSTRAINT "partner_profiles_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_proof_files" ADD CONSTRAINT "partner_proof_files_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE SET NULL ("user_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_group_program_fk" FOREIGN KEY ("tenant_id","group_id","program_id") REFERENCES "public"."partner_groups"("tenant_id","id","program_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payee_details" ADD CONSTRAINT "payee_details_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD CONSTRAINT "promotion_codes_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD CONSTRAINT "promotion_codes_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_provider_events" ADD CONSTRAINT "payout_provider_events_payout_fk" FOREIGN KEY ("tenant_id","payout_id") REFERENCES "public"."payouts"("tenant_id","id") ON DELETE SET NULL ("payout_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_paid_by_user_fk" FOREIGN KEY ("tenant_id","paid_by_user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE SET NULL ("paid_by_user_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_submitted_by_user_fk" FOREIGN KEY ("tenant_id","submitted_by_user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE SET NULL ("submitted_by_user_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_fk" FOREIGN KEY ("tenant_id","endpoint_id") REFERENCES "public"."webhook_endpoints"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_material_files" ADD CONSTRAINT "program_material_files_material_fk" FOREIGN KEY ("tenant_id","material_id") REFERENCES "public"."program_materials"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_materials" ADD CONSTRAINT "program_materials_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_web_products" ADD CONSTRAINT "program_web_products_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_resolved_by_fk" FOREIGN KEY ("tenant_id","resolved_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE SET NULL ("resolved_by") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_fk" FOREIGN KEY ("tenant_id","actor_user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE SET NULL ("actor_user_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_root_referral_fk" FOREIGN KEY ("tenant_id","root_referral_id") REFERENCES "public"."referrals"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_promotion_code_fk" FOREIGN KEY ("tenant_id","promotion_code_id") REFERENCES "public"."promotion_codes"("tenant_id","id") ON DELETE SET NULL ("promotion_code_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_click_fk" FOREIGN KEY ("tenant_id","click_id") REFERENCES "public"."clicks"("tenant_id","id") ON DELETE SET NULL ("click_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referred_users" ADD CONSTRAINT "referred_users_click_fk" FOREIGN KEY ("tenant_id","click_id") REFERENCES "public"."clicks"("tenant_id","id") ON DELETE SET NULL ("click_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referred_users" ADD CONSTRAINT "referred_users_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_store_offers" ADD CONSTRAINT "program_store_offers_store_product_fk" FOREIGN KEY ("tenant_id","store_product_id") REFERENCES "public"."store_products"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_store_offers" ADD CONSTRAINT "program_store_offers_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_store_products" ADD CONSTRAINT "program_store_products_referral_product_fk" FOREIGN KEY ("tenant_id","referral_product_id") REFERENCES "public"."store_products"("tenant_id","id") ON DELETE SET NULL ("referral_product_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_store_products" ADD CONSTRAINT "program_store_products_store_product_fk" FOREIGN KEY ("tenant_id","store_product_id") REFERENCES "public"."store_products"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_store_products" ADD CONSTRAINT "program_store_products_program_fk" FOREIGN KEY ("tenant_id","program_id") REFERENCES "public"."programs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
