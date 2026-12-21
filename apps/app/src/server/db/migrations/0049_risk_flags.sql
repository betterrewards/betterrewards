CREATE TABLE "risk_flags" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"evidence" jsonb NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"note" text,
	CONSTRAINT "risk_flags_kind" CHECK ("risk_flags"."kind" in ('shared_payout', 'disposable_email', 'paid_search', 'self_referral')),
	CONSTRAINT "risk_flags_status" CHECK ("risk_flags"."status" in ('open', 'dismissed', 'confirmed', 'cleared')),
	CONSTRAINT "risk_flags_subject" CHECK (char_length("risk_flags"."subject") > 0),
	CONSTRAINT "risk_flags_note_length" CHECK ("risk_flags"."note" is null or char_length("risk_flags"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "risk_flags_partner_kind_subject_unique" ON "risk_flags" USING btree ("partner_id","kind","subject");--> statement-breakpoint
CREATE INDEX "risk_flags_open_idx" ON "risk_flags" USING btree ("last_seen_at") WHERE "risk_flags"."status" = 'open';