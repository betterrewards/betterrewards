/**
 * Semantic SQL for the live scripts: the recurring ledger/event/platform questions every
 * sandbox run asks, in one place. Scripts call these instead of spelling table and column
 * names inline, so a schema rename touches this file (plus the invariant test that bans
 * retired names) rather than every assertion in five scripts. One-off checks stay inline
 * in the owning spec, next to the assertion that needs them.
 *
 * `db` is the runner's pg helper from runner.mjs (async, returns text). All values interpolated here are
 * ids/codes the scripts themselves created during the run.
 */

/** The recorded outcome (JSON text) of a processed provider event, or "" until processed. */
export const processedEventOutcome = async (db, provider, type, objectId) =>
  await db(
    `select coalesce(outcome::text, '{}') from billing_events where provider = '${provider}' and event_type = '${type}' and object_id = '${objectId}' and status = 'processed' limit 1`,
  );

/** "kind amount state [reason]" rows for a customer's referral, oldest first. */
export const ledgerTextForCustomer = async (db, customerKey) =>
  (
    await db(
      `select e.kind || ' ' || e.amount || ' ' || e.state || coalesce(' ' || e.void_reason, '') from commission_entries e join referrals r on r.id = e.referral_id where r.customer_key = '${customerKey}' order by e.created_at, e.id`,
    )
  )
    .split("\n")
    .filter(Boolean);

/** "kind amount state [reason]" rows for the referral a click/attribution created. */
export const ledgerTextForClick = async (db, clickId) =>
  (
    await db(
      `select e.kind || ' ' || e.amount || ' ' || e.state || coalesce(' ' || e.void_reason, '') from commission_entries e join referrals r on r.id = e.referral_id where r.click_id = '${clickId}' order by e.created_at, e.id`,
    )
  )
    .split("\n")
    .filter(Boolean);

/** The referral id created from a click/attribution id ("" until it exists). */
export const referralIdForClick = async (db, clickId) =>
  await db(`select id from referrals where click_id = '${clickId}'`);

/** Count of a referral's processed events matching an SQL condition on the event row. */
export const processedEventCount = async (db, provider, referralId, where) =>
  Number(
    await db(
      `select count(*) from billing_events where provider = '${provider}' and status = 'processed' and outcome->>'referralId' = '${referralId}' and ${where}`,
    ),
  );

/** Event types of one subscription (by its original transaction id), in arrival order. */
export const subscriptionEventTypes = async (db, provider, referralId) =>
  (
    await db(
      `select string_agg(event_type, ',' order by received_at) from billing_events where provider = '${provider}' and original_transaction_id in (select original_transaction_id from billing_events where provider = '${provider}' and outcome->>'referralId' = '${referralId}')`,
    )
  ).split(",");

/** Id of the program with this exact name ("" until it exists). */
export const programIdByName = async (db, name) =>
  db(`select id from programs where name = '${name}'`);

/** Status of a program by id ("" until it exists). */
export const programStatusById = async (db, programId) =>
  await db(`select status from programs where id = '${programId}'`);

/** The coupon a program's discount created in its payment provider ("" until created). */
export const programCouponId = async (db, name) =>
  await db(`select coupon_id from programs where name = '${name}'`);

/** Id of the program whose name starts with the run prefix and has a coupon (one per line). */
export const programCouponIdsByNamePrefix = async (db, prefix) =>
  (
    await db(
      `select coupon_id from programs where name like '${prefix}%' and coupon_id is not null`,
    )
  ).split("\n");

/** Whether a web catalog product has been imported. */
export const webProductExists = async (db, productId) =>
  await db(`select id from web_products where id = '${productId}'`);

/** Approved partner id for an email in a program ("" until approved). */
export const partnerIdByEmail = async (db, email, programId) =>
  await db(
    `select id from partners where email = '${email}' and program_id = '${programId}' and status = 'approved'`,
  );

/** Status of a partner by email ("" until the application exists). */
export const partnerStatusByEmail = async (db, email) =>
  await db(`select status from partners where email = '${email}'`);

/** The ?via= code of a partner ("" until issued). */
export const referralCodeForPartner = async (db, partnerId) =>
  await db(`select code from referral_codes where partner_id = '${partnerId}' limit 1`);

/** How a referral was attributed: its source ("click", "code", …). */
export const referralSourceForCustomer = async (db, customerKey) =>
  await db(`select source from referrals where customer_key = '${customerKey}'`);

/** How a click was recorded: its source ("snippet", "code", …). */
export const clickSourceById = async (db, clickId) =>
  await db(`select source from clicks where id = '${clickId}'`);

/** Referrals recorded for a partner. */
export const referralCountForPartner = async (db, partnerId) =>
  await db(`select count(*) from referrals where partner_id = '${partnerId}'`);

/** Referrals recorded for a customer key ("" / "0" until the first payment attributes). */
export const referralCountForCustomer = async (db, customerKey) =>
  await db(`select count(*) from referrals where customer_key = '${customerKey}'`);

/** Subscription status of a referral by id. */
export const subscriptionStatusForReferral = async (db, referralId) =>
  await db(`select subscription_status from referrals where id = '${referralId}'`);

/** Commission entries recorded for a partner. */
export const entryCountForPartner = async (db, partnerId) =>
  await db(`select count(*) from commission_entries where partner_id = '${partnerId}'`);

/** Payouts recorded for a partner. */
export const payoutCountForPartner = async (db, partnerId) =>
  await db(`select count(*) from payouts where partner_id = '${partnerId}'`);

/** Latest payout batch id ("" until one exists). */
export const latestPayoutBatchId = async (db) =>
  await db("select id from payout_batches order by created_at desc limit 1");

/** Status of a payout batch's payouts (one status per line). */
export const payoutStatusForBatch = async (db, batchId) =>
  await db(`select status from payouts where batch_id = '${batchId}'`);

/** Id of a payout in a batch ("" until the batch picks the partner up). */
export const payoutIdForBatch = async (db, batchId) =>
  await db(`select id from payouts where batch_id = '${batchId}' limit 1`);

/** Whether any payee details have been saved. */
export const payeeDetailsCount = async (db) => db("select count(*) from payee_details");

/** How many audit events of a type have been recorded. */
export const auditEventCount = async (db, type) =>
  await db(`select count(*) from audit_events where type = '${type}'`);

/** The settings row's onboarding completion flag ("true"/"false"). */
export const onboardingCompletedText = async (db) =>
  await db("select (onboarding_completed_at is not null)::text from settings");

/** The saved business name ("" until the brand step saves). */
export const businessNameSetting = async (db) => db("select business_name from settings");

/** Platforms a provider was saved with, comma-joined ("" until saved). */
export const providerPlatforms = async (db, provider) =>
  await db(
    `select array_to_string(platforms, ',') from billing_provider_platforms where provider = '${provider}'`,
  );

/** Whether a billing provider config is enabled ("true"/"false"/""). */
export const providerEnabledText = async (db, provider) =>
  await db(`select enabled::text from billing_provider_configs where provider = '${provider}'`);

/** Enabled billing providers, comma-joined in name order. */
export const enabledProvidersCsv = async (db) =>
  await db(
    "select string_agg(provider, ',' order by provider) from billing_provider_configs where enabled",
  );

/** Slug of the first program ("" until one exists). */
export const firstProgramSlug = async (db) => db("select slug from programs limit 1");

/** Clicks recorded for the partner with this email. */
export const clickCountForPartnerEmail = async (db, email) =>
  await db(
    `select count(*) from clicks where partner_id = (select id from partners where email = '${email}')`,
  );

/** A user's onboarding completion flag by email ("true"/"false"/""). */
export const userOnboardingCompletedText = async (db, email) =>
  await db(
    `select (onboarding_completed_at is not null)::text from users where email = '${email}'`,
  );

/** When the first commission for a customer was recorded (diagnostic line). */
export const firstCommissionCreatedAt = async (db, customerKey) =>
  await db(
    `select min(e.created_at) from commission_entries e join referrals r on r.id = e.referral_id where r.customer_key = '${customerKey}'`,
  );

/** When the provider says an event happened (diagnostic line). */
export const providerCreatedAtForEvent = async (db, provider, type, objectId) =>
  await db(
    `select provider_created_at from billing_events where provider = '${provider}' and event_type = '${type}' and object_id = '${objectId}'`,
  );

/** Commission totals by partner, kind and state (failure diagnostics dump). */
export const commissionSummaryDump = async (db) =>
  await db(
    "select p.name, e.kind, e.state, sum(e.amount) from commission_entries e join partners p on p.id = e.partner_id group by 1, 2, 3 order by 1",
  );

/** Payout day/minimums settings (failure diagnostics dump). */
export const payoutSettingsDump = async (db) =>
  db("select payout_day, payout_minimums from settings");

/** Every event of a provider with its outcome (failure diagnostics dump). */
export const providerEventsDump = async (db, provider) =>
  await db(
    `select event_type || ' ' || status || ' ' || coalesce(outcome::text, '') || ' ' || coalesce(error, '') from billing_events where provider = '${provider}' order by received_at`,
  );

/** Every commission entry with its click (failure diagnostics dump). */
export const commissionsWithClicksDump = async (db) =>
  await db(
    "select r.click_id, e.kind, e.state, e.amount from commission_entries e join referrals r on r.id = e.referral_id order by e.created_at",
  );

/** "code|external_id" of a partner's promotion code ("" until issued). */
export const promotionCodeForPartner = async (db, partnerId) =>
  await db(
    `select code || '|' || external_id from promotion_codes where partner_id = '${partnerId}'`,
  );

/** Paid commission entries recorded for a partner. */
export const paidEntryCountForPartner = async (db, partnerId) =>
  await db(
    `select count(*) from commission_entries where partner_id = '${partnerId}' and state = 'paid'`,
  );

/** Subscription status and ended flag of a customer's referral, "status|ended". */
export const referralSubscriptionState = async (db, customerKey) =>
  await db(
    `select subscription_status || '|' || (subscription_ended_at is not null) from referrals where customer_key = '${customerKey}'`,
  );

/** A string value from a billing provider's saved config JSON ("" until saved). */
export const providerConfigValue = async (db, provider, key) =>
  await db(`select config->>'${key}' from billing_provider_configs where provider = '${provider}'`);

/** Partner proof files uploaded. */
export const partnerProofCount = async (db) => db("select count(*) from partner_proof_files");

/** The web install check flag ("true"/"false"). */
export const installVerifiedText = async (db) =>
  await db("select (install_verified_at is not null)::text from settings");

/** How many of a provider's events the instance failed to process. */
export const failedEventCount = async (db, provider) =>
  await db(
    `select count(*) from billing_events where provider = '${provider}' and status = 'failed'`,
  );
