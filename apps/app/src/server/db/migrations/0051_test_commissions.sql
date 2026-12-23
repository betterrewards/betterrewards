-- Marks commissions of test or sandbox payments, so that they are never taken for real sales.
-- What is there already is marked from the event it came from, before the guard covers the column.
ALTER TABLE "commission_entries" ADD COLUMN "test" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "commission_entries" e SET "test" = true
FROM "billing_events" b
WHERE e."kind" = 'earning' AND b."tenant_id" = e."tenant_id" AND b."id" = e."source_event_id"
  AND b."environment" <> 'Production';
--> statement-breakpoint
UPDATE "commission_entries" r SET "test" = true
FROM "commission_entries" e
WHERE e."tenant_id" = r."tenant_id" AND e."id" = r."reverses_entry_id" AND e."test";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION commission_entries_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' THEN
      RAISE EXCEPTION 'commission_entries: new entries must be pending (entry %)', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO commission_entry_events (tenant_id, entry_id, from_state, to_state)
      VALUES (NEW.tenant_id, NEW.id, NULL, NEW.state);
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'commission_entries is append-only: delete is not allowed (entry %)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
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
    OR NEW.test IS DISTINCT FROM OLD.test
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

  INSERT INTO commission_entry_events (tenant_id, entry_id, from_state, to_state, reason)
    VALUES (OLD.tenant_id, OLD.id, OLD.state, NEW.state, CASE WHEN NEW.state = 'void' THEN NEW.void_reason END);
  RETURN NEW;
END;
$$;
