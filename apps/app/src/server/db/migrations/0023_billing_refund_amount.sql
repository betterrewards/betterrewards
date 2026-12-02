-- A partial refund delivered before its payment keeps its own amount, applied when the payment is.
ALTER TABLE "billing_provider_events" ADD COLUMN "refund_amount_minor" integer;
