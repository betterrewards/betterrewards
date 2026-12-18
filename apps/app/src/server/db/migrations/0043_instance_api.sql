-- The partner network moved out of the instance: its tables go, and the Admin API takes its
-- place (api_tokens, generic application sources on partners, programs.listed).
DROP TABLE "network_applications";--> statement-breakpoint
DROP TYPE "public"."network_application_status";--> statement-breakpoint
DROP TABLE "network_connection";--> statement-breakpoint
DROP TABLE "network_nonces";--> statement-breakpoint
DROP INDEX "partners_network_profile_program_unique";--> statement-breakpoint
ALTER TABLE "partners" DROP COLUMN "network_profile_id";--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "source_ref" text;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "source_attributes" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "partners_source_ref_program_unique" ON "partners" USING btree ("source","source_ref","program_id");--> statement-breakpoint
ALTER TABLE "programs" RENAME COLUMN "network_listed" TO "listed";--> statement-breakpoint
CREATE TABLE "api_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_hash_unique" ON "api_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "api_tokens_created_idx" ON "api_tokens" USING btree ("created_at");
