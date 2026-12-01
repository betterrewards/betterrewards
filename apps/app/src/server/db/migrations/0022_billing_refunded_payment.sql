-- A store refund delivered before its payment is kept, and applied when the payment's earning is recorded.
ALTER TABLE "billing_provider_events" ADD COLUMN "refunded_payment_key" text;--> statement-breakpoint
ALTER TABLE "billing_provider_events" ADD COLUMN "refund_reason" text;--> statement-breakpoint
CREATE INDEX "billing_provider_events_refunded_payment_idx" ON "billing_provider_events" USING btree ("refunded_payment_key") WHERE "billing_provider_events"."refunded_payment_key" is not null;
