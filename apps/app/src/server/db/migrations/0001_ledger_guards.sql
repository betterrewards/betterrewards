-- Append-only commission ledger, enforced by the database (see packages/core ledger/states.ts).
-- Only `state` (with its timestamps and void reason) may change, only forward, and every
-- transition is logged. Inserts must start pending. Deletes and truncation are refused.
CREATE FUNCTION commission_entries_guard() RETURNS trigger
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
    OR NEW.stripe_event_id IS DISTINCT FROM OLD.stripe_event_id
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
--> statement-breakpoint
CREATE TRIGGER commission_entries_guard_insert
  AFTER INSERT ON commission_entries
  FOR EACH ROW EXECUTE FUNCTION commission_entries_guard();
--> statement-breakpoint
CREATE TRIGGER commission_entries_guard_update_delete
  BEFORE UPDATE OR DELETE ON commission_entries
  FOR EACH ROW EXECUTE FUNCTION commission_entries_guard();
--> statement-breakpoint
CREATE FUNCTION commission_entries_no_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'commission_entries is append-only: truncate is not allowed'
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER commission_entries_no_truncate
  BEFORE TRUNCATE ON commission_entries
  FOR EACH STATEMENT EXECUTE FUNCTION commission_entries_no_truncate();
--> statement-breakpoint
-- The transition log is itself append-only.
CREATE FUNCTION commission_entry_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'commission_entry_events is append-only'
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER commission_entry_events_append_only
  BEFORE UPDATE OR DELETE ON commission_entry_events
  FOR EACH ROW EXECUTE FUNCTION commission_entry_events_append_only();
--> statement-breakpoint
-- Rate-limit counters are disposable; skip WAL for them.
ALTER TABLE request_rate_limits SET UNLOGGED;
--> statement-breakpoint
INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
