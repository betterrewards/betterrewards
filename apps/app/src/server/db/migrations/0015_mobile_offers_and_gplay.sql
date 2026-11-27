ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "apple_offer_id" text;--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "google_play_offer_id" text;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN IF NOT EXISTS "apple_offer_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partners_apple_offer_id_unique" ON "partners" USING btree ("apple_offer_id") WHERE "partners"."apple_offer_id" is not null;
