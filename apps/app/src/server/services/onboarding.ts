import { createId, isProgramOpen } from "@betterrewards/core";
import type { BillingProvider } from "../../lib/provider-ids";
import { and, desc, eq, inArray, like, or } from "drizzle-orm";
import { z } from "zod";
import {
  AUDIENCE_SIZES,
  CHANNEL_KINDS,
  PROOF_ALLOWED_MIMES,
  PROOF_MAX_BYTES,
  PROOF_MAX_FILES,
  type AudienceSize,
  type PartnerChannel,
  type PartnerProofFileMeta,
  type PartnerProofLink,
  type ProofAllowedMime,
} from "../../lib/onboarding";
import type { SecretList } from "../crypto";
import { APP_BILLING_PROVIDERS, CODE_ONLY_LINK_PROVIDERS } from "../../lib/billing-providers";
import { isReady } from "../billing/connector";
import {
  type BillingConnectorEnv,
  billingConnectors,
  perProvider,
  readBillingConnections,
} from "../billing/connectors";
import type { Database } from "../db/index";
import {
  billingEvents,
  partnerProfiles,
  partnerProofFiles,
  partners,
  payoutProviderConfigs,
  referrals,
  settings,
  users,
} from "../db/schema/index";
import { detectRasterImageMime } from "../../lib/image-sniff";
import { type JobSender, QUEUES } from "../queue";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { getPayeeDetails } from "./payees";
import { countActivePrograms, partnersForUser, programStates } from "./queries";
import { keyedRequestSlot, oncePerRequest, oncePerRequestFor, requestSlot } from "../request-cache";
import { readSettings } from "./settings";

const httpUrl = z
  .url()
  .refine((value) => value.startsWith("https://") || value.startsWith("http://"), "http(s) only");

export const partnerProfileInputSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  /** Bio and channels are required only while the owner reviews applications by hand. */
  bio: z.string().trim().max(1500),
  websiteUrl: httpUrl.nullable().optional(),
  audienceSize: z.enum(AUDIENCE_SIZES).nullable().optional(),
  channels: z
    .array(
      z.object({
        kind: z.enum(CHANNEL_KINDS),
        url: httpUrl,
        followers: z.string().trim().max(60).nullable().optional(),
      }),
    )
    .max(10),
  proofLinks: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(80),
        url: httpUrl,
      }),
    )
    .max(10)
    .default([]),
});

export type PartnerProfileInput = z.infer<typeof partnerProfileInputSchema>;

export type PartnerProfileView = {
  bio: string;
  websiteUrl: string | null;
  audienceSize: AudienceSize | null;
  channels: PartnerChannel[];
  proofLinks: PartnerProofLink[];
  proofFiles: PartnerProofFileMeta[];
};

/** Sniffs magic bytes so spoofed Content-Type headers cannot smuggle HTML/scripts as proofs.
 * The raster-image part is the shared sniff (`lib/image-sniff`); proofs also allow PDF. */
export function detectAllowedProofMime(bytes: Uint8Array): ProofAllowedMime | null {
  if (bytes.byteLength < 12) return null;
  // PDF: %PDF-
  if (
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }
  return detectRasterImageMime(bytes);
}

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "proof";
  const withoutControls = Array.from(base)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? "_" : char;
    })
    .join("");
  const cleaned = withoutControls.replace(/["<>|:*?]+/g, "_").trim();
  return (cleaned || "proof").slice(0, 120);
}

export function getPartnerProfile(
  db: Database,
  userId: string,
): Promise<PartnerProfileView | null> {
  // Once per page load: the portal's onboarding check and the account page both read it.
  return oncePerRequestFor(profileSlot, userId, () => loadPartnerProfile(db, userId));
}

const profileSlot = keyedRequestSlot<PartnerProfileView | null>();

async function loadPartnerProfile(
  db: Database,
  userId: string,
): Promise<PartnerProfileView | null> {
  const [[profile], files] = await Promise.all([
    db.select().from(partnerProfiles).where(eq(partnerProfiles.userId, userId)),
    db
      .select({
        id: partnerProofFiles.id,
        fileName: partnerProofFiles.fileName,
        mimeType: partnerProofFiles.mimeType,
        sizeBytes: partnerProofFiles.sizeBytes,
        createdAt: partnerProofFiles.createdAt,
      })
      .from(partnerProofFiles)
      .where(eq(partnerProofFiles.userId, userId))
      .orderBy(desc(partnerProofFiles.createdAt)),
  ]);
  if (!profile && files.length === 0) return null;
  return {
    bio: profile?.bio ?? "",
    websiteUrl: profile?.websiteUrl ?? null,
    audienceSize: profile?.audienceSize ?? null,
    channels: profile?.channels ?? [],
    proofLinks: profile?.proofLinks ?? [],
    proofFiles: files,
  };
}

export async function savePartnerProfile(
  db: Database,
  userId: string,
  input: PartnerProfileInput,
): Promise<void> {
  const parsed = partnerProfileInputSchema.parse(input);
  // The bio is optional: the channel link tells the owner more than a sentence would.
  if (await isPartnerReviewRequired(db)) {
    if (parsed.channels.length < 1) {
      throw new ServiceError("channel_required", "Add at least one channel you promote on", 400);
    }
  }
  const channels: PartnerChannel[] = parsed.channels.map((channel) => ({
    kind: channel.kind,
    url: channel.url,
    followers: channel.followers || null,
  }));
  const proofLinks: PartnerProofLink[] = parsed.proofLinks.map((link) => ({
    label: link.label,
    url: link.url,
  }));
  await db.transaction(async (tx) => {
    await tx.update(users).set({ name: parsed.displayName }).where(eq(users.id, userId));
    await tx.update(partners).set({ name: parsed.displayName }).where(eq(partners.userId, userId));
    await tx
      .insert(partnerProfiles)
      .values({
        userId,
        bio: parsed.bio,
        websiteUrl: parsed.websiteUrl ?? null,
        audienceSize: parsed.audienceSize ?? null,
        channels,
        proofLinks,
      })
      .onConflictDoUpdate({
        target: partnerProfiles.userId,
        set: {
          bio: parsed.bio,
          websiteUrl: parsed.websiteUrl ?? null,
          audienceSize: parsed.audienceSize ?? null,
          channels,
          proofLinks,
          updatedAt: new Date(),
        },
      });
    await recordAudit(tx, {
      type: "partner.profile_updated",
      actorUserId: userId,
      subjectType: "user",
      subjectId: userId,
      data: { channels: channels.length, proofLinks: proofLinks.length },
    });
  });
}

export async function uploadPartnerProofFile(
  db: Database,
  userId: string,
  input: { fileName: string; mimeType: string; bytes: Uint8Array },
): Promise<PartnerProofFileMeta> {
  if (input.bytes.byteLength === 0) {
    throw new ServiceError("invalid_file", "File is empty", 400);
  }
  if (input.bytes.byteLength > PROOF_MAX_BYTES) {
    throw new ServiceError("file_too_large", "File must be 2 MB or smaller", 413);
  }
  const detectedMime = detectAllowedProofMime(input.bytes);
  if (
    !detectedMime ||
    !PROOF_ALLOWED_MIMES.some((allowed) => allowed === detectedMime) ||
    (input.mimeType && input.mimeType !== detectedMime)
  ) {
    throw new ServiceError(
      "unsupported_file_type",
      "Only PDF, PNG, JPEG, and WebP files are supported",
      400,
    );
  }
  const existingCount = await db.$count(partnerProofFiles, eq(partnerProofFiles.userId, userId));
  if (existingCount >= PROOF_MAX_FILES) {
    throw new ServiceError(
      "too_many_files",
      `You can upload up to ${PROOF_MAX_FILES} proof files`,
      400,
    );
  }
  const id = createId("prf");
  const fileName = sanitizeFileName(input.fileName);
  const [inserted] = await db
    .insert(partnerProofFiles)
    .values({
      id,
      userId,
      fileName,
      mimeType: detectedMime,
      sizeBytes: input.bytes.byteLength,
      data: Buffer.from(input.bytes),
    })
    .returning({
      id: partnerProofFiles.id,
      fileName: partnerProofFiles.fileName,
      mimeType: partnerProofFiles.mimeType,
      sizeBytes: partnerProofFiles.sizeBytes,
      createdAt: partnerProofFiles.createdAt,
    });
  if (!inserted) throw new Error("Proof file insert returned nothing");
  await recordAudit(db, {
    type: "partner.proof_uploaded",
    actorUserId: userId,
    subjectType: "partner_proof_file",
    subjectId: inserted.id,
    data: { fileName, mimeType: detectedMime, sizeBytes: input.bytes.byteLength },
  });
  return inserted;
}

export async function deletePartnerProofFile(
  db: Database,
  userId: string,
  fileId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(partnerProofFiles)
    .where(and(eq(partnerProofFiles.id, fileId), eq(partnerProofFiles.userId, userId)))
    .returning({ id: partnerProofFiles.id });
  return deleted.length > 0;
}

export async function getPartnerProofFile(db: Database, fileId: string) {
  const [file] = await db.select().from(partnerProofFiles).where(eq(partnerProofFiles.id, fileId));
  return file ?? null;
}

/** Applications wait for the owner (no auto-approve): only then do profile and proof matter. */
export async function isPartnerReviewRequired(db: Database): Promise<boolean> {
  return (await partnerReviewRules(db)).reviewRequired;
}

/** What an application needs before the owner is asked to review it. */
export async function partnerReviewRules(
  db: Database,
): Promise<{ reviewRequired: boolean; requireProof: boolean }> {
  const config = await readSettings(db);
  const reviewRequired = !(config?.autoApprovePartners ?? false);
  return {
    reviewRequired,
    requireProof: reviewRequired && (config?.requirePartnerProof ?? false),
  };
}

/**
 * With manual review the owner needs to see where the partner posts: a name and one channel
 * (the channel link already shows the audience). Proof is asked for only when the owner turned
 * it on. With auto-approve nobody reads any of it, so a display name is enough.
 */
export function isPartnerProfileComplete(input: {
  name: string;
  profile: PartnerProfileView | null;
  reviewRequired: boolean;
  requireProof?: boolean;
}): boolean {
  const { name, profile } = input;
  if (!name.trim()) return false;
  if (!input.reviewRequired) return true;
  if (!profile) return false;
  if (profile.channels.length < 1) return false;
  if (input.requireProof && profile.proofLinks.length < 1 && profile.proofFiles.length < 1) {
    return false;
  }
  return true;
}

/**
 * Tells the owner about the user's pending applications once their profile is complete, so the
 * "new application" email never points at a half-filled application. Safe to call repeatedly:
 * the job key is per application.
 */
export async function announceReadyApplications(
  db: Database,
  jobs: JobSender,
  userId: string,
): Promise<number> {
  if (!(await partnerApplicationReady(db, userId))) return 0;
  const pending = (await partnersForUser(db, userId)).filter(
    (row) => row.partner.status === "pending" && !row.partner.leftAt,
  );
  for (const { partner } of pending) {
    await jobs.send(
      QUEUES.notification,
      { type: "partner_applied", partnerId: partner.id },
      { singletonKey: `applied:${partner.id}:${partner.statusChangedAt?.getTime() ?? 0}` },
    );
  }
  return pending.length;
}

/** A pending application is ready for the owner once the profile it needs is filled in. */
export async function partnerApplicationReady(db: Database, userId: string): Promise<boolean> {
  const [[user], profile, rules] = await Promise.all([
    db.select({ name: users.name }).from(users).where(eq(users.id, userId)),
    getPartnerProfile(db, userId),
    partnerReviewRules(db),
  ]);
  const memberships = await partnersForUser(db, userId);
  const name =
    user?.name.trim() || (memberships.find((row) => row.partner.name.trim())?.partner.name ?? "");
  return isPartnerProfileComplete({ name, profile, ...rules });
}

export type BillingStatusEnv = BillingConnectorEnv;

export type AdminOnboardingStatus = {
  needsOnboarding: boolean;
  brandDone: boolean;
  /** Per-provider readiness keyed by protocol BillingProvider. */
  billingProviders: Record<BillingProvider, boolean>;
  /** Per provider: saved and switched on, proven or not. */
  billingConnected: Record<BillingProvider, boolean>;
  /** True when at least one billing provider (Stripe, App Store, Google Play, or RevenueCat) is ready. */
  billingDone: boolean;
  /** A ready provider takes real payments: not in its test or sandbox mode. */
  billingLive: boolean;
  programDone: boolean;
  installDone: boolean;
  /**
   * A payment arrived carrying a click id (the install check's, or a real one), any provider. Or
   * a partner's code credited one, where hosted links can carry nothing else.
   */
  attributionDone: boolean;
  /** A sale of such a provider was credited through a partner's discount code. */
  codeSaleDone: boolean;
  /** Some App Store / Google Play / RevenueCat event reached this instance: the webhook works. */
  mobileEventsDone: boolean;
  /** Optional: at least one API payout provider (PayPal or Wise) is enabled. */
  payoutsDone: boolean;
  /** Brand and program: the minimum to leave the wizard. */
  requiredComplete: boolean;
  /** Sales reach partners from end to end. In test mode too: see `billingLive`. */
  launchReady: boolean;
  completedAt: Date | null;
};

/**
 * How far the owner is with setting up. Computed once per GET request: the admin layout's guard,
 * its menu and the overview of one page load all ask. Without `env`, only stored provider
 * settings count (env-configured keys are ignored), so that is a separate answer.
 */
export function getAdminOnboardingStatus(
  db: Database,
  env?: BillingStatusEnv,
): Promise<AdminOnboardingStatus> {
  return oncePerRequest(env ? onboardingSlot : storedOnboardingSlot, () =>
    loadAdminOnboardingStatus(db, env),
  );
}

const onboardingSlot = requestSlot<AdminOnboardingStatus>();
const storedOnboardingSlot = requestSlot<AdminOnboardingStatus>();

/**
 * Whether a billing provider is ready to record commissions: the onboarding status's
 * `billingDone`, without the rest of the status.
 */
export async function isBillingReady(db: Database, env?: BillingStatusEnv): Promise<boolean> {
  const connections = await readBillingConnections(db, env ?? null);
  return billingConnectors().some((connector) => isReady(connections[connector.id]));
}

async function loadAdminOnboardingStatus(
  db: Database,
  env?: BillingStatusEnv,
): Promise<AdminOnboardingStatus> {
  const [
    config,
    activeProgramCount,
    clickReferralCount,
    codeReferralCount,
    enabledProviderCount,
    connections,
    mobileEventCount,
  ] = await Promise.all([
    readSettings(db),
    countActivePrograms(db),
    db.$count(referrals, eq(referrals.source, "click")),
    db.$count(
      referrals,
      and(
        eq(referrals.source, "promotion_code"),
        or(
          ...CODE_ONLY_LINK_PROVIDERS.map((provider) =>
            like(referrals.customerKey, `${provider}:%`),
          ),
        ),
      ),
    ),
    db.$count(payoutProviderConfigs, eq(payoutProviderConfigs.enabled, true)),
    readBillingConnections(db, env ?? null),
    // Only an app's purchase proves the app side; web providers log events here too.
    db.$count(billingEvents, inArray(billingEvents.provider, APP_BILLING_PROVIDERS)),
  ]);
  const brandDone = Boolean(config?.businessName.trim() && config.websiteUrl?.trim());
  const billingProviders = perProvider((connector) => isReady(connections[connector.id]));
  const billingConnected = perProvider((connector) => connections[connector.id].connected);
  const ready = (tracking?: "web" | "app") =>
    billingConnectors().some(
      (connector) =>
        (!tracking || connector.tracking === tracking) && billingProviders[connector.id],
    );
  const billingDone = ready();
  const billingLive = billingConnectors().some(
    (connector) => billingProviders[connector.id] && connections[connector.id].mode === "live",
  );
  const programDone = activeProgramCount > 0;
  const installDone = Boolean(config?.installVerifiedAt) || clickReferralCount > 0;
  const codeSaleDone = codeReferralCount > 0;
  const attributionDone =
    Boolean(config?.attributionVerifiedAt) || clickReferralCount > 0 || codeSaleDone;
  const payoutsDone = enabledProviderCount > 0;
  const requiredComplete = brandDone && programDone;
  // Web snippet & Stripe checkout attribution are required when Stripe is used. App stores need
  // proof too, not just a saved config: an event reached the webhook, and one purchase carried a
  // click (the wizard's test code, or a real referral). Only then is "ready" true.
  const mobileEnabled = ready("app");
  const mobileEventsDone = mobileEventCount > 0;
  const webTrackingReady = !ready("web") || (installDone && attributionDone);
  const mobileTrackingReady = !mobileEnabled || (mobileEventsDone && attributionDone);
  const launchReady = requiredComplete && billingDone && webTrackingReady && mobileTrackingReady;
  const completedAt = config?.onboardingCompletedAt ?? null;
  const needsOnboarding = completedAt === null;
  return {
    needsOnboarding,
    brandDone,
    billingProviders,
    billingConnected,
    billingDone,
    billingLive,
    programDone,
    installDone,
    attributionDone,
    codeSaleDone,
    mobileEventsDone,
    payoutsDone,
    requiredComplete,
    launchReady,
    completedAt,
  };
}

export async function completeAdminOnboarding(
  db: Database,
  userId: string,
  now = new Date(),
): Promise<void> {
  const status = await getAdminOnboardingStatus(db);
  if (!status.requiredComplete) {
    throw new ServiceError(
      "onboarding_incomplete",
      "Complete your brand profile and create at least one program before finishing setup",
      400,
    );
  }
  await db.update(settings).set({ onboardingCompletedAt: now });
  await recordAudit(db, {
    type: "onboarding.admin_completed",
    actorUserId: userId,
    subjectType: "settings",
    subjectId: "1",
  });
}

export type PartnerOnboardingStatus = {
  needsOnboarding: boolean;
  /** Manual review: the profile needs a channel (and proof, when `requireProof`). */
  reviewRequired: boolean;
  /** The owner also asks for proof (a screenshot, media kit or stats link). */
  requireProof: boolean;
  profileDone: boolean;
  programDone: boolean;
  /** Optional during onboarding: only needed before the first payout. */
  payoutDone: boolean;
  requiredComplete: boolean;
  hasApprovedProgram: boolean;
  hasOpenPrograms: boolean;
  /** True when at least one open program exists that this partner has not joined yet. */
  hasOtherOpenPrograms: boolean;
  completedAt: Date | null;
};

/** What the partner onboarding status needs of the account row. */
export type PartnerAccount = { name: string; onboardingCompletedAt: Date | null };

/**
 * `account`, when given, is the account row as the caller already has it (the session reads it),
 * so it is not read again.
 */
export async function getPartnerOnboardingStatus(
  db: Database,
  authSecret: SecretList,
  userId: string,
  now = new Date(),
  account?: PartnerAccount,
): Promise<PartnerOnboardingStatus> {
  const [user, profile, memberships, payee, allPrograms, rules] = await Promise.all([
    account ??
      db
        .select({ name: users.name, onboardingCompletedAt: users.onboardingCompletedAt })
        .from(users)
        .where(eq(users.id, userId))
        .then(([row]) => row),
    getPartnerProfile(db, userId),
    partnersForUser(db, userId),
    getPayeeDetails(db, authSecret, userId),
    programStates(db),
    partnerReviewRules(db),
  ]);
  const { reviewRequired, requireProof } = rules;
  if (!user) throw notFound("Account");
  const openPrograms = allPrograms.filter((program) =>
    isProgramOpen({ status: program.status, endsAt: program.endsAt }, now),
  );
  // The join page's application form already asks for a name: count it.
  const name =
    user.name.trim() || (memberships.find((row) => row.partner.name.trim())?.partner.name ?? "");
  const activeMemberships = memberships.filter(
    (row) => !row.partner.leftAt && row.partner.status !== "rejected",
  );
  // The profile is what the owner reviews an applicant by. It is not asked for when that review
  // is over (an approved membership) or has what it needs from elsewhere: an application sent
  // by a source (a partner directory, through the Admin API) carries the source's facts.
  const reviewCovered = activeMemberships.some(
    (row) => row.partner.status === "approved" || row.partner.source !== null,
  );
  const profileDone = isPartnerProfileComplete({
    name,
    profile,
    reviewRequired: reviewRequired && !reviewCovered,
    requireProof,
  });
  const programDone = activeMemberships.length > 0 || openPrograms.length === 0;
  const payoutDone = payee !== null;
  const requiredComplete = profileDone && programDone;
  const completedAt = user.onboardingCompletedAt ?? null;
  const joinedProgramIds = new Set(memberships.map((row) => row.program.id));
  const hasOtherOpenPrograms = openPrograms.some((program) => !joinedProgramIds.has(program.id));
  const hasApprovedProgram = activeMemberships.some((row) => row.partner.status === "approved");
  const needsOnboarding = completedAt === null;
  return {
    needsOnboarding,
    reviewRequired,
    requireProof,
    profileDone,
    programDone,
    payoutDone,
    requiredComplete,
    hasApprovedProgram,
    hasOpenPrograms: openPrograms.length > 0,
    hasOtherOpenPrograms,
    completedAt,
  };
}

export async function completePartnerOnboarding(
  db: Database,
  authSecret: SecretList,
  userId: string,
  now = new Date(),
): Promise<void> {
  const status = await getPartnerOnboardingStatus(db, authSecret, userId, now);
  if (!status.requiredComplete) {
    throw new ServiceError(
      "onboarding_incomplete",
      "Complete your profile and apply to a program first",
      400,
    );
  }
  await db.update(users).set({ onboardingCompletedAt: now }).where(eq(users.id, userId));
  await recordAudit(db, {
    type: "onboarding.partner_completed",
    actorUserId: userId,
    subjectType: "user",
    subjectId: userId,
  });
}
