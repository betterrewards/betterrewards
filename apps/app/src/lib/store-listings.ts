// The owner's app as the App Store lists it, read by the instance and shown on the app link page
// for iPhones and Android phones alike. Nothing here is typed in by the owner.

/** The app as its App Store listing shows it. */
export type StoreListing = {
  name: string;
  developer: string | null;
  category: string | null;
  iconUrl: string | null;
  rating: number | null;
  ratingCount: number | null;
  screenshots: string[];
};

/** Why the App Store could not be read: a code the admin translates, and the store's words. */
export type StoreProblem = { code: string; message: string };

/** The last read of the App Store listing. */
export type AppStoreListing = {
  listing: StoreListing | null;
  error: StoreProblem | null;
  syncedAt: string | null;
};
