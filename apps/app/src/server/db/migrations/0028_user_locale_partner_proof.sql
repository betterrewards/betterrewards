-- The language each person last used the app in, so their emails follow it; and whether manual
-- review also asks applicants for proof (off: a name and one channel are enough).
ALTER TABLE "users" ADD COLUMN "locale" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "require_partner_proof" boolean DEFAULT false NOT NULL;
