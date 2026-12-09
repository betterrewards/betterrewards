-- Columns named after Stripe hold every billing provider's data: a referral's customer key
-- (`cus_…`, `apple:…`, `gplay:…`, `rc:…`), the event an entry was recorded from, and the product
-- a line paid for (a Stripe product or a store product id). Renamed to say so. The ledger guard
-- compares the event column by name, so it is redefined with the new one.
ALTER TABLE "referrals" RENAME COLUMN "stripe_customer_id" TO "customer_key";--> statement-breakpoint
ALTER TABLE "referrals" RENAME CONSTRAINT "referrals_stripe_customer_id_unique" TO "referrals_customer_key_unique";--> statement-breakpoint
ALTER TABLE "commission_entries" RENAME COLUMN "stripe_event_id" TO "source_event_id";--> statement-breakpoint
ALTER TABLE "commission_entry_items" RENAME COLUMN "stripe_product_id" TO "product_id";--> statement-breakpoint
CREATE OR REPLACE FUNCTION commission_entries_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' THEN
      RAISE EXCEPTION 'commission_entries: new entries must be pending (entry %)', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO commission_entry_events (entry_id, from_state, to_state)
      VALUES (NEW.id, NULL, NEW.state);
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'commission_entries is append-only: delete is not allowed (entry %)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.referral_id IS DISTINCT FROM OLD.referral_id
    OR NEW.program_id IS DISTINCT FROM OLD.program_id
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.amount IS DISTINCT FROM OLD.amount
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.available_at IS DISTINCT FROM OLD.available_at
    OR NEW.payment_key IS DISTINCT FROM OLD.payment_key
    OR NEW.reverses_entry_id IS DISTINCT FROM OLD.reverses_entry_id
    OR NEW.commissionable_revenue IS DISTINCT FROM OLD.commissionable_revenue
    OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'commission_entries is append-only: only state may change (entry %)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.state IS NOT DISTINCT FROM OLD.state THEN
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at
      OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
      OR NEW.voided_at IS DISTINCT FROM OLD.voided_at
      OR NEW.void_reason IS DISTINCT FROM OLD.void_reason
    THEN
      RAISE EXCEPTION 'commission_entries: state timestamps change only with the state (entry %)', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.state = 'pending' AND NEW.state IN ('approved', 'void'))
    OR (OLD.state = 'approved' AND NEW.state IN ('paid', 'void'))
  ) THEN
    RAISE EXCEPTION 'Illegal ledger state transition: % -> % (entry %)', OLD.state, NEW.state, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.state = 'approved' THEN NEW.approved_at := coalesce(NEW.approved_at, now()); END IF;
  IF NEW.state = 'paid' THEN NEW.paid_at := coalesce(NEW.paid_at, now()); END IF;
  IF NEW.state = 'void' THEN NEW.voided_at := coalesce(NEW.voided_at, now()); END IF;

  INSERT INTO commission_entry_events (entry_id, from_state, to_state, reason)
    VALUES (OLD.id, OLD.state, NEW.state, CASE WHEN NEW.state = 'void' THEN NEW.void_reason END);
  RETURN NEW;
END;
$$;
