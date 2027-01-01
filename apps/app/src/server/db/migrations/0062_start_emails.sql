ALTER TABLE "partners" ADD COLUMN "welcomed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "start_email_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "check_in_email_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "start_emails_stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "start_emails" boolean DEFAULT true NOT NULL;