CREATE TABLE "referred_users" (
	"partner_id" text NOT NULL,
	"account_key" text NOT NULL,
	"click_id" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"signed_up_at" timestamp with time zone,
	CONSTRAINT "referred_users_partner_id_account_key_pk" PRIMARY KEY("partner_id","account_key")
);
--> statement-breakpoint
ALTER TABLE "referred_users" ADD CONSTRAINT "referred_users_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referred_users" ADD CONSTRAINT "referred_users_click_id_clicks_id_fk" FOREIGN KEY ("click_id") REFERENCES "public"."clicks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "referred_users_partner_seen_idx" ON "referred_users" USING btree ("partner_id","first_seen_at");--> statement-breakpoint
CREATE INDEX "referred_users_partner_signed_up_idx" ON "referred_users" USING btree ("partner_id","signed_up_at") WHERE "referred_users"."signed_up_at" is not null;--> statement-breakpoint
CREATE INDEX "referred_users_click_idx" ON "referred_users" USING btree ("click_id");