CREATE TABLE "network_nonces" (
	"scope" text NOT NULL,
	"nonce" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_nonces_scope_nonce_pk" PRIMARY KEY("scope","nonce")
);
--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "private_key_encrypted" text;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "match_key_encrypted" text;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "claims_cursor" text DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "company_hash" text;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "partners_index_hash" text;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "sync_partner_index" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "network_nonces_created_idx" ON "network_nonces" USING btree ("created_at");