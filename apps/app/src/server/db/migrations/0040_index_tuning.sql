-- The overview counts new customers over the whole instance by time.
CREATE INDEX "referrals_created_idx" ON "referrals" USING btree ("created_at");--> statement-breakpoint
-- The webhooks page lists the latest deliveries.
CREATE INDEX "webhook_deliveries_created_idx" ON "webhook_deliveries" USING btree ("created_at");--> statement-breakpoint
-- partners_email_program_unique (lower(email), program_id) already serves lookups by email.
DROP INDEX "partners_email_idx";--> statement-breakpoint
-- Only reversals have reverses_entry_id: the index leaves out the earnings, nearly every row.
DROP INDEX "commission_entries_reverses_idx";--> statement-breakpoint
CREATE INDEX "commission_entries_reverses_idx" ON "commission_entries" USING btree ("reverses_entry_id") WHERE "reverses_entry_id" is not null;
