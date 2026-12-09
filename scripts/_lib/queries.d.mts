type Db = (query: string) => string;

export declare const processedEventOutcome: (
  db: Db,
  provider: string,
  type: string,
  objectId: string,
) => string;
export declare const ledgerTextForCustomer: (db: Db, customerKey: string) => string[];
export declare const ledgerTextForClick: (db: Db, clickId: string) => string[];
export declare const referralIdForClick: (db: Db, clickId: string) => string;
export declare const processedEventCount: (
  db: Db,
  provider: string,
  referralId: string,
  where: string,
) => number;
export declare const subscriptionEventTypes: (
  db: Db,
  provider: string,
  referralId: string,
) => string[];
export declare const failedEventCount: (db: Db, provider: string) => string;
export declare const programIdByName: (db: Db, name: string) => string;
export declare const programStatusById: (db: Db, programId: string) => string;
export declare const programCouponId: (db: Db, name: string) => string;
export declare const programCouponIdsByNamePrefix: (db: Db, prefix: string) => string[];
export declare const webProductExists: (db: Db, productId: string) => string;
export declare const partnerIdByEmail: (db: Db, email: string, programId: string) => string;
export declare const partnerStatusByEmail: (db: Db, email: string) => string;
export declare const referralCodeForPartner: (db: Db, partnerId: string) => string;
export declare const referralSourceForCustomer: (db: Db, customerKey: string) => string;
export declare const clickSourceById: (db: Db, clickId: string) => string;
export declare const referralCountForPartner: (db: Db, partnerId: string) => string;
export declare const referralCountForCustomer: (db: Db, customerKey: string) => string;
export declare const subscriptionStatusForReferral: (db: Db, referralId: string) => string;
export declare const entryCountForPartner: (db: Db, partnerId: string) => string;
export declare const payoutCountForPartner: (db: Db, partnerId: string) => string;
export declare const latestPayoutBatchId: (db: Db) => string;
export declare const payoutStatusForBatch: (db: Db, batchId: string) => string;
export declare const payoutIdForBatch: (db: Db, batchId: string) => string;
export declare const payeeDetailsCount: (db: Db) => string;
export declare const auditEventCount: (db: Db, type: string) => string;
export declare const onboardingCompletedText: (db: Db) => string;
export declare const businessNameSetting: (db: Db) => string;
export declare const providerPlatforms: (db: Db, provider: string) => string;
export declare const providerEnabledText: (db: Db, provider: string) => string;
export declare const enabledProvidersCsv: (db: Db) => string;
export declare const firstProgramSlug: (db: Db) => string;
export declare const clickCountForPartnerEmail: (db: Db, email: string) => string;
export declare const userOnboardingCompletedText: (db: Db, email: string) => string;
export declare const firstCommissionCreatedAt: (db: Db, customerKey: string) => string;
export declare const providerCreatedAtForEvent: (
  db: Db,
  provider: string,
  type: string,
  objectId: string,
) => string;
export declare const commissionSummaryDump: (db: Db) => string;
export declare const payoutSettingsDump: (db: Db) => string;
export declare const providerEventsDump: (db: Db, provider: string) => string;
export declare const commissionsWithClicksDump: (db: Db) => string;
export declare const promotionCodeForPartner: (db: Db, partnerId: string) => string;
export declare const paidEntryCountForPartner: (db: Db, partnerId: string) => string;
export declare const referralSubscriptionState: (db: Db, customerKey: string) => string;
export declare const providerConfigValue: (db: Db, provider: string, key: string) => string;
export declare const partnerProofCount: (db: Db) => string;
export declare const installVerifiedText: (db: Db) => string;
