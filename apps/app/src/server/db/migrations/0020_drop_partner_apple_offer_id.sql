-- Partner-level Apple Offer Codes are not supported: attribution comes from clicks and codes.
DROP INDEX IF EXISTS "partners_apple_offer_id_unique";--> statement-breakpoint
ALTER TABLE "partners" DROP COLUMN IF EXISTS "apple_offer_id";
