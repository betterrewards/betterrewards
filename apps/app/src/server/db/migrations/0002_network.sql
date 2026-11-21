CREATE TYPE "public"."network_application_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TABLE "network_applications" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"profile_id" text NOT NULL,
	"display_name" text NOT NULL,
	"verified" boolean NOT NULL,
	"channels" jsonb NOT NULL,
	"note" text,
	"status" "network_application_status" DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_user_id" text,
	"decision_sent_at" timestamp with time zone,
	"partner_id" text,
	"applied_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "network_connection" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"network_url" text NOT NULL,
	"instance_id" text NOT NULL,
	"public_key" text NOT NULL,
	"status" text NOT NULL,
	"applications_cursor" text DEFAULT '0' NOT NULL,
	"listings_hash" text,
	"last_report_day" text,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_connection_singleton" CHECK ("network_connection"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "network_profile_id" text;--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "network_listed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "network_applications" ADD CONSTRAINT "network_applications_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_applications" ADD CONSTRAINT "network_applications_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_applications" ADD CONSTRAINT "network_applications_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "network_applications_status_idx" ON "network_applications" USING btree ("status");--> statement-breakpoint
CREATE INDEX "network_applications_profile_idx" ON "network_applications" USING btree ("profile_id");--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_network_profile_id_unique" UNIQUE("network_profile_id");