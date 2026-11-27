// Client-safe onboarding types, constants, and program templates.

export const CHANNEL_KINDS = [
  "youtube",
  "x",
  "newsletter",
  "blog",
  "tiktok",
  "instagram",
  "linkedin",
  "podcast",
  "community",
  "other",
] as const;

export type ChannelKind = (typeof CHANNEL_KINDS)[number];

const CHANNEL_HOSTS: [ChannelKind, RegExp][] = [
  ["youtube", /(^|\.)(youtube\.com|youtu\.be)$/],
  ["x", /(^|\.)(x\.com|twitter\.com)$/],
  ["tiktok", /(^|\.)tiktok\.com$/],
  ["instagram", /(^|\.)instagram\.com$/],
  ["linkedin", /(^|\.)linkedin\.com$/],
  [
    "newsletter",
    /(^|\.)(substack\.com|beehiiv\.com|buttondown\.(email|com)|convertkit\.com|kit\.com|mailchimp\.com|ghost\.io)$/,
  ],
  [
    "podcast",
    /(^|\.)(podcasts\.apple\.com|open\.spotify\.com|anchor\.fm|transistor\.fm|buzzsprout\.com)$/,
  ],
  ["community", /(^|\.)(discord\.gg|discord\.com|reddit\.com|slack\.com|circle\.so|skool\.com)$/],
  ["blog", /(^|\.)(medium\.com|dev\.to|hashnode\.dev|wordpress\.com|blogspot\.com)$/],
];

/** The platform a channel URL belongs to, when its host is a known one. */
export function detectChannelKind(url: string): ChannelKind | null {
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return CHANNEL_HOSTS.find(([, pattern]) => pattern.test(host))?.[0] ?? null;
  } catch {
    return null;
  }
}

export const AUDIENCE_SIZES = ["under_1k", "1k_10k", "10k_50k", "50k_250k", "250k_plus"] as const;

export type AudienceSize = (typeof AUDIENCE_SIZES)[number];

export type PartnerChannel = {
  kind: ChannelKind;
  url: string;
  followers?: string | null;
};

export type PartnerProofLink = {
  label: string;
  url: string;
};

export type PartnerProofFileMeta = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date | string;
};

export const PROOF_ALLOWED_MIMES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type ProofAllowedMime = (typeof PROOF_ALLOWED_MIMES)[number];

export const PROOF_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB per file
export const PROOF_MAX_FILES = 5;

export const ADMIN_ONBOARDING_STEPS = [
  "brand",
  "billing",
  "program",
  "install",
  "payouts",
  "launch",
] as const;
export type AdminOnboardingStep = (typeof ADMIN_ONBOARDING_STEPS)[number];

export const PARTNER_ONBOARDING_STEPS = ["profile", "program", "payout", "share"] as const;
export type PartnerOnboardingStep = (typeof PARTNER_ONBOARDING_STEPS)[number];

export const PROGRAM_TEMPLATES = [
  {
    key: "saasRecurring",
    rateType: "percent" as const,
    percent: "20",
    flatAmount: "",
    flatCurrency: "usd",
    durationKind: "fixed_months" as const,
    months: "12",
    holdDays: "30",
    windowDays: "90",
  },
  {
    key: "highFirst",
    rateType: "percent" as const,
    percent: "30",
    flatAmount: "",
    flatCurrency: "usd",
    durationKind: "first_payment" as const,
    months: "12",
    holdDays: "30",
    windowDays: "90",
  },
  {
    key: "flatBounty",
    rateType: "flat" as const,
    percent: "20",
    flatAmount: "50.00",
    flatCurrency: "usd",
    durationKind: "first_payment" as const,
    months: "12",
    holdDays: "30",
    windowDays: "90",
  },
] as const;
