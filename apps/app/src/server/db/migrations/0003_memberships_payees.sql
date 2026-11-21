CREATE TABLE "payee_details" (
	"user_id" text PRIMARY KEY NOT NULL,
	"method" text NOT NULL,
	"details_encrypted" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partners" DROP CONSTRAINT "partners_user_id_unique";--> statement-breakpoint
ALTER TABLE "partners" DROP CONSTRAINT "partners_external_id_unique";--> statement-breakpoint
ALTER TABLE "partners" DROP CONSTRAINT "partners_network_profile_id_unique";--> statement-breakpoint
DROP INDEX "partners_email_lower_unique";--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "network_applications" ADD COLUMN "reputation" jsonb;--> statement-breakpoint
ALTER TABLE "payee_details" ADD CONSTRAINT "payee_details_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partners_email_program_unique" ON "partners" USING btree (lower("email"),"program_id");--> statement-breakpoint
CREATE UNIQUE INDEX "partners_user_program_unique" ON "partners" USING btree ("user_id","program_id");--> statement-breakpoint
CREATE UNIQUE INDEX "partners_external_id_program_unique" ON "partners" USING btree ("external_id","program_id");--> statement-breakpoint
CREATE UNIQUE INDEX "partners_network_profile_program_unique" ON "partners" USING btree ("network_profile_id","program_id");--> statement-breakpoint
CREATE INDEX "partners_email_idx" ON "partners" USING btree (lower("email"));