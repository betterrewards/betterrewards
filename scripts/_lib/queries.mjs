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

/** Id of the program with this exact name ("" until it exists). */
export const programIdByName = (db, name) => db(`select id from programs where name = '${name}'`);

/** Status of a program by id ("" until it exists). */
export const programStatusById = (db, programId) =>
  db(`select status from programs where id = '${programId}'`);

/** The coupon a program's discount created in its payment provider ("" until created). */
export const programCouponId = (db, name) =>
  db(`select coupon_id from programs where name = '${name}'`);

/** Id of the program whose name starts with the run prefix and has a coupon (one per line). */
export const programCouponIdsByNamePrefix = (db, prefix) =>
  db(`select coupon_id from programs where name like '${prefix}%' and coupon_id is not null`).split(
    "\n",
  );

/** Whether a web catalog product has been imported. */
export const webProductExists = (db, productId) =>
  db(`select id from web_products where id = '${productId}'`);

/** Approved partner id for an email in a program ("" until approved). */
export const partnerIdByEmail = (db, email, programId) =>
  db(
    `select id from partners where email = '${email}' and program_id = '${programId}' and status = 'approved'`,
  );

/** Status of a partner by email ("" until the application exists). */
export const partnerStatusByEmail = (db, email) =>
  db(`select status from partners where email = '${email}'`);

/** The ?via= code of a partner ("" until issued). */
export const referralCodeForPartner = (db, partnerId) =>
  db(`select code from referral_codes where partner_id = '${partnerId}' limit 1`);

/** How a referral was attributed: its source ("click", "code", …). */
export const referralSourceForCustomer = (db, customerKey) =>
  db(`select source from referrals where customer_key = '${customerKey}'`);

/** How a click was recorded: its source ("snippet", "code", …). */
export const clickSourceById = (db, clickId) =>
  db(`select source from clicks where id = '${clickId}'`);

/** Referrals recorded for a partner. */
export const referralCountForPartner = (db, partnerId) =>
  db(`select count(*) from referrals where partner_id = '${partnerId}'`);

/** Referrals recorded for a customer key ("" / "0" until the first payment attributes). */
export const referralCountForCustomer = (db, customerKey) =>
  db(`select count(*) from referrals where customer_key = '${customerKey}'`);

/** Subscription status of a referral by id. */
export const subscriptionStatusForReferral = (db, referralId) =>
  db(`select subscription_status from referrals where id = '${referralId}'`);

/** Commission entries recorded for a partner. */
export const entryCountForPartner = (db, partnerId) =>
  db(`select count(*) from commission_entries where partner_id = '${partnerId}'`);

/** Payouts recorded for a partner. */
export const payoutCountForPartner = (db, partnerId) =>
  db(`select count(*) from payouts where partner_id = '${partnerId}'`);

/** Latest payout batch id ("" until one exists). */
export const latestPayoutBatchId = (db) =>
  db("select id from payout_batches order by created_at desc limit 1");

/** Status of a payout batch's payouts (one status per line). */
export const payoutStatusForBatch = (db, batchId) =>
  db(`select status from payouts where batch_id = '${batchId}'`);

/** Id of a payout in a batch ("" until the batch picks the partner up). */
export const payoutIdForBatch = (db, batchId) =>
  db(`select id from payouts where batch_id = '${batchId}' limit 1`);

/** Whether any payee details have been saved. */
export const payeeDetailsCount = (db) => db("select count(*) from payee_details");

/** How many audit events of a type have been recorded. */
export const auditEventCount = (db, type) =>
  db(`select count(*) from audit_events where type = '${type}'`);

/** The settings row's onboarding completion flag ("true"/"false"). */
export const onboardingCompletedText = (db) =>
  db("select (onboarding_completed_at is not null)::text from settings");

/** The saved business name ("" until the brand step saves). */
export const businessNameSetting = (db) => db("select business_name from settings");

/** Platforms a provider was saved with, comma-joined ("" until saved). */
export const providerPlatforms = (db, provider) =>
  db(
    `select array_to_string(platforms, ',') from billing_provider_platforms where provider = '${provider}'`,
  );

/** Whether a billing provider config is enabled ("true"/"false"/""). */
export const providerEnabledText = (db, provider) =>
  db(`select enabled::text from billing_provider_configs where provider = '${provider}'`);

/** Enabled billing providers, comma-joined in name order. */
export const enabledProvidersCsv = (db) =>
  db(
    "select string_agg(provider, ',' order by provider) from billing_provider_configs where enabled",
  );

/** Slug of the first program ("" until one exists). */
export const firstProgramSlug = (db) => db("select slug from programs limit 1");

/** Clicks recorded for the partner with this email. */
export const clickCountForPartnerEmail = (db, email) =>
  db(
    `select count(*) from clicks where partner_id = (select id from partners where email = '${email}')`,
  );

/** A user's onboarding completion flag by email ("true"/"false"/""). */
export const userOnboardingCompletedText = (db, email) =>
  db(`select (onboarding_completed_at is not null)::text from users where email = '${email}'`);

/** When the first commission for a customer was recorded (diagnostic line). */
export const firstCommissionCreatedAt = (db, customerKey) =>
  db(
    `select min(e.created_at) from commission_entries e join referrals r on r.id = e.referral_id where r.customer_key = '${customerKey}'`,
  );

/** When the provider says an event happened (diagnostic line). */
export const providerCreatedAtForEvent = (db, provider, type, objectId) =>
  db(
    `select provider_created_at from billing_events where provider = '${provider}' and event_type = '${type}' and object_id = '${objectId}'`,
  );

/** Commission totals by partner, kind and state (failure diagnostics dump). */
export const commissionSummaryDump = (db) =>
  db(
    "select p.name, e.kind, e.state, sum(e.amount) from commission_entries e join partners p on p.id = e.partner_id group by 1, 2, 3 order by 1",
  );

/** Payout day/minimums settings (failure diagnostics dump). */
export const payoutSettingsDump = (db) => db("select payout_day, payout_minimums from settings");

/** Every event of a provider with its outcome (failure diagnostics dump). */
export const providerEventsDump = (db, provider) =>
  db(
    `select event_type || ' ' || status || ' ' || coalesce(outcome::text, '') || ' ' || coalesce(error, '') from billing_events where provider = '${provider}' order by received_at`,
  );

/** Every commission entry with its click (failure diagnostics dump). */
export const commissionsWithClicksDump = (db) =>
  db(
    "select r.click_id, e.kind, e.state, e.amount from commission_entries e join referrals r on r.id = e.referral_id order by e.created_at",
  );

/** "code|external_id" of a partner's promotion code ("" until issued). */
export const promotionCodeForPartner = (db, partnerId) =>
  db(`select code || '|' || external_id from promotion_codes where partner_id = '${partnerId}'`);

/** Paid commission entries recorded for a partner. */
export const paidEntryCountForPartner = (db, partnerId) =>
  db(
    `select count(*) from commission_entries where partner_id = '${partnerId}' and state = 'paid'`,
  );

/** Subscription status and ended flag of a customer's referral, "status|ended". */
export const referralSubscriptionState = (db, customerKey) =>
  db(
    `select subscription_status || '|' || (subscription_ended_at is not null) from referrals where customer_key = '${customerKey}'`,
  );

/** A string value from a billing provider's saved config JSON ("" until saved). */
export const providerConfigValue = (db, provider, key) =>
  db(`select config->>'${key}' from billing_provider_configs where provider = '${provider}'`);

/** Partner proof files uploaded. */
export const partnerProofCount = (db) => db("select count(*) from partner_proof_files");

/** The web install check flag ("true"/"false"). */
export const installVerifiedText = (db) =>
  db("select (install_verified_at is not null)::text from settings");

/** How many of a provider's events the instance failed to process. */
export const failedEventCount = (db, provider) =>
  db(`select count(*) from billing_events where provider = '${provider}' and status = 'failed'`);
