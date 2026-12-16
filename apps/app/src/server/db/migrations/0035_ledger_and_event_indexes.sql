-- RevenueCat finds where a subscription's current run began among its earlier events: without this
-- it scanned every billing event for every RevenueCat delivery.
CREATE INDEX "billing_events_original_transaction_idx" ON "billing_events" USING btree ("provider","original_transaction_id","provider_created_at") WHERE "original_transaction_id" is not null;--> statement-breakpoint
-- The overview's daily totals, the recent-commissions list and the network report read the whole
-- ledger by time, not by partner.
CREATE INDEX "commission_entries_created_idx" ON "commission_entries" USING btree ("created_at");--> statement-breakpoint
-- A payout batch takes every approved entry of every partner, oldest first.
CREATE INDEX "commission_entries_approved_idx" ON "commission_entries" USING btree ("created_at") WHERE "state" = 'approved';
