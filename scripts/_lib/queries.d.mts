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
