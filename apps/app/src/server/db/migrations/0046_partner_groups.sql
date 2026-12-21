CREATE TABLE "partner_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"name" text NOT NULL,
	"rate_type" "commission_rate_type",
	"rate_bps" integer,
	"rate_amount" integer,
	"rate_currency" text,
	"duration_kind" "commission_duration_kind",
	"duration_months" integer,
	"hold_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_groups_rate_shape" CHECK (("partner_groups"."rate_type" is null and "partner_groups"."rate_bps" is null and "partner_groups"."rate_amount" is null and "partner_groups"."rate_currency" is null)
       or ("partner_groups"."rate_type" = 'percent' and "partner_groups"."rate_bps" between 0 and 10000 and "partner_groups"."rate_amount" is null and "partner_groups"."rate_currency" is null)
       or ("partner_groups"."rate_type" = 'flat' and "partner_groups"."rate_bps" is null and "partner_groups"."rate_amount" > 0 and "partner_groups"."rate_currency" ~ '^[a-z]{3}$')),
	CONSTRAINT "partner_groups_duration_shape" CHECK (("partner_groups"."duration_kind" is not distinct from 'fixed_months') = ("partner_groups"."duration_months" is not null)
       and ("partner_groups"."duration_months" is null or "partner_groups"."duration_months" between 1 and 120)),
	CONSTRAINT "partner_groups_hold_days" CHECK ("partner_groups"."hold_days" is null or "partner_groups"."hold_days" between 0 and 365)
);
--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "group_id" text;--> statement-breakpoint
ALTER TABLE "partner_groups" ADD CONSTRAINT "partner_groups_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_groups_id_program_unique" ON "partner_groups" USING btree ("id","program_id");--> statement-breakpoint
CREATE UNIQUE INDEX "partner_groups_name_program_unique" ON "partner_groups" USING btree (lower("name"),"program_id");--> statement-breakpoint
CREATE INDEX "partner_groups_program_idx" ON "partner_groups" USING btree ("program_id");--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_group_program_fk" FOREIGN KEY ("group_id","program_id") REFERENCES "public"."partner_groups"("id","program_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "partners_group_idx" ON "partners" USING btree ("group_id");