/**
 * Semantic SQL for the live scripts: the recurring ledger/event/platform questions every
 * sandbox run asks, in one place. Scripts call these instead of spelling table and column
 * names inline, so a schema rename touches this file (plus the invariant test that bans
 * retired names) rather than every assertion in five scripts. One-off checks stay inline
 * in the owning spec, next to the assertion that needs them.
 *
 * `db` is the runner's psql helper from runner.mjs. All values interpolated here are
 * ids/codes the scripts themselves created during the run.
 */

/** The recorded outcome (JSON text) of a processed provider event, or "" until processed. */
export const processedEventOutcome = (db, provider, type, objectId) =>
  db(
    `select coalesce(outcome::text, '{}') from billing_events where provider = '${provider}' and event_type = '${type}' and object_id = '${objectId}' and status = 'processed' limit 1`,
  );

/** "kind amount state [reason]" rows for a customer's referral, oldest first. */
export const ledgerTextForCustomer = (db, customerKey) =>
  db(
    `select e.kind || ' ' || e.amount || ' ' || e.state || coalesce(' ' || e.void_reason, '') from commission_entries e join referrals r on r.id = e.referral_id where r.customer_key = '${customerKey}' order by e.created_at, e.id`,
  )
    .split("\n")
    .filter(Boolean);

/** "kind amount state [reason]" rows for the referral a click/attribution created. */
export const ledgerTextForClick = (db, clickId) =>
  db(
    `select e.kind || ' ' || e.amount || ' ' || e.state || coalesce(' ' || e.void_reason, '') from commission_entries e join referrals r on r.id = e.referral_id where r.click_id = '${clickId}' order by e.created_at, e.id`,
  )
    .split("\n")
    .filter(Boolean);

/** The referral id created from a click/attribution id ("" until it exists). */
export const referralIdForClick = (db, clickId) =>
  db(`select id from referrals where click_id = '${clickId}'`);

/** Count of a referral's processed events matching an SQL condition on the event row. */
export const processedEventCount = (db, provider, referralId, where) =>
  Number(
    db(
      `select count(*) from billing_events where provider = '${provider}' and status = 'processed' and outcome->>'referralId' = '${referralId}' and ${where}`,
    ),
  );

/** Event types of one subscription (by its original transaction id), in arrival order. */
export const subscriptionEventTypes = (db, provider, referralId) =>
  db(
    `select string_agg(event_type, ',' order by received_at) from billing_events where provider = '${provider}' and original_transaction_id in (select original_transaction_id from billing_events where provider = '${provider}' and outcome->>'referralId' = '${referralId}')`,
  ).split(",");

/** How many of a provider's events the instance failed to process. */
export const failedEventCount = (db, provider) =>
  db(`select count(*) from billing_events where provider = '${provider}' and status = 'failed'`);
