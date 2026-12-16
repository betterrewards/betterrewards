-- A program's web products reference the imported catalog, like its store products. A product a
-- program already names but the catalog lacks becomes an inactive placeholder until the next
-- import: dropping the row would widen the program to every product.
INSERT INTO "web_products" ("id", "name", "active")
SELECT DISTINCT "product_id", "product_id", false FROM "program_web_products"
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
ALTER TABLE "program_web_products" ADD CONSTRAINT "program_web_products_product_id_web_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."web_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- The first referral of an upgrade chain is a referral.
UPDATE "referrals" SET "root_referral_id" = NULL
WHERE "root_referral_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "referrals" "root" WHERE "root"."id" = "referrals"."root_referral_id");--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_root_referral_id_referrals_id_fk" FOREIGN KEY ("root_referral_id") REFERENCES "public"."referrals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Deleting a team member keeps the payouts they marked paid, as it already did for submitted ones.
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_paid_by_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_paid_by_user_id_users_id_fk" FOREIGN KEY ("paid_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
