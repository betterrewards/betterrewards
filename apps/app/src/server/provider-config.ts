import { eq } from "drizzle-orm";
import { sealSecret, unsealSecret } from "./crypto";
import type { Database } from "./db/index";
import { billingProviderConfigs, payoutProviderConfigs } from "./db/schema/index";
import type { Env } from "./env";
import { forgetRequestLoad, oncePerRequest, type RequestSlot, requestSlot } from "./request-cache";
import { recordAudit } from "./services/audit";
import { ServiceError } from "./services/errors";

/**
 * Owner-entered provider settings, shared by every integration that keeps them in the database
 * (App Store, Google Play, RevenueCat, PayPal, Wise): non-secret settings as JSON, secrets as
 * one JSON object sealed with AES-256-GCM under a key derived from `AUTH_SECRET`. A value sealed
 * under `PREVIOUS_AUTH_SECRET` still opens, so the secret can be rotated. Environment variables
 * take precedence; each integration decides when they do.
 */

export type ProviderMode = "sandbox" | "live";

export type StoredProviderConfig = {
  enabled: boolean;
  mode: ProviderMode;
  /** Non-secret settings (bundle id, package name, profile id, last sync, …). */
  config: Record<string, unknown>;
  /** Opened secrets. Empty when none are stored or they no longer open (AUTH_SECRET changed). */
  secrets: Record<string, string>;
  /** True when encrypted secrets are present in the database. */
  hasSecrets: boolean;
  /** True when stored encrypted secrets could not be decrypted with the current AUTH_SECRET. */
  undecryptable: boolean;
};

export type StoredProviderState = Pick<
  StoredProviderConfig,
  "enabled" | "mode" | "config" | "hasSecrets"
>;

export type ProviderSecretEnv = Pick<Env, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">;

const KINDS = {
  billing: {
    // Same columns as `payout_provider_configs`; only the provider names differ.
    table: billingProviderConfigs,
    purpose: "betterrewards:billing-providers",
    subjectType: "billing_provider",
  },
  payout: {
    table: payoutProviderConfigs,
    purpose: "betterrewards:payout-providers",
    subjectType: "payout_provider",
  },
} as const;

export type ProviderKind = keyof typeof KINDS;

export type ProviderConfigStore = {
  read(db: Database, env: ProviderSecretEnv): Promise<StoredProviderConfig | null>;
  /** Whether it is switched on and its non-secret metadata, without opening secrets. */
  readState(db: Database): Promise<StoredProviderState | null>;
  /** Replaces the stored settings; `secrets` with no values stores none. Audited. */
  write(
    db: Database,
    env: ProviderSecretEnv,
    input: {
      enabled: boolean;
      mode: ProviderMode;
      config: Record<string, unknown>;
      secrets: Record<string, string | null | undefined>;
      actorUserId: string;
      /** What the audit event records (never secrets). */
      audit: Record<string, unknown>;
    },
  ): Promise<void>;
  /** Merges non-secret settings, creating a disabled row when there is none (sync bookkeeping). */
  patchConfig(db: Database, patch: Record<string, unknown>, now: Date): Promise<void>;
  /** Deletes the stored settings. Audited. */
  remove(db: Database, actorUserId: string): Promise<void>;
};

type StoredRow = {
  provider: string;
  enabled: boolean;
  mode: string;
  config: Record<string, unknown>;
  secretsEncrypted: string | null;
};

const storedRowSlots: Record<ProviderKind, RequestSlot<StoredRow[]>> = {
  billing: requestSlot(),
  payout: requestSlot(),
};

/**
 * Every stored provider of a kind, a row or two each: read together and once per page load, which
 * asks for all of them (the onboarding status and the admin menu check each billing provider).
 */
function storedRows(db: Database, kind: ProviderKind): Promise<StoredRow[]> {
  const { table } = KINDS[kind];
  return oncePerRequest(storedRowSlots[kind], () =>
    db
      .select({
        provider: table.provider,
        enabled: table.enabled,
        mode: table.mode,
        config: table.config,
        secretsEncrypted: table.secretsEncrypted,
      })
      .from(table),
  );
}

type ProviderName<K extends ProviderKind> = (typeof KINDS)[K]["table"]["$inferInsert"]["provider"];

/** The stored settings of one provider, e.g. `providerConfigStore("billing", "app_store")`. */
export function providerConfigStore<K extends ProviderKind>(
  kind: K,
  provider: ProviderName<K>,
): ProviderConfigStore {
  const { table, purpose, subjectType } = KINDS[kind];
  const name = provider;

  return {
    async read(db, env) {
      const row = (await storedRows(db, kind)).find((stored) => stored.provider === name);
      if (!row) return null;
      const opened = openSecrets(env, purpose, row.secretsEncrypted);
      return {
        enabled: row.enabled,
        mode: row.mode === "live" ? "live" : "sandbox",
        config: row.config,
        secrets: opened.secrets,
        hasSecrets: Boolean(row.secretsEncrypted),
        undecryptable: opened.undecryptable,
      };
    },

    async readState(db) {
      const row = (await storedRows(db, kind)).find((stored) => stored.provider === name);
      return row
        ? {
            enabled: row.enabled,
            mode: row.mode === "live" ? "live" : "sandbox",
            config: row.config,
            hasSecrets: Boolean(row.secretsEncrypted),
          }
        : null;
    },

    async write(db, env, input) {
      const secrets = Object.fromEntries(
        Object.entries(input.secrets).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
        ),
      );
      const secretsEncrypted =
        Object.keys(secrets).length > 0
          ? sealSecret(env.AUTH_SECRET, purpose, JSON.stringify(secrets))
          : null;
      const values = {
        enabled: input.enabled,
        mode: input.mode,
        config: input.config,
        secretsEncrypted,
      };
      await db
        .insert(table)
        .values({ provider: name, ...values })
        .onConflictDoUpdate({
          target: [table.tenantId, table.provider],
          set: { ...values, updatedAt: new Date() },
        });
      forgetRequestLoad(storedRowSlots[kind]);
      await recordAudit(db, {
        type: `${subjectType}.updated`,
        actorUserId: input.actorUserId,
        subjectType,
        subjectId: provider,
        data: input.audit,
      });
    },

    async patchConfig(db, patch, now) {
      const [existing] = await db.select().from(table).where(eq(table.provider, name));
      if (existing) {
        await db
          .update(table)
          .set({ config: { ...existing.config, ...patch }, updatedAt: now })
          .where(eq(table.provider, name));
        forgetRequestLoad(storedRowSlots[kind]);
        return;
      }
      await db
        .insert(table)
        .values({
          provider: name,
          enabled: false,
          mode: "sandbox",
          config: patch,
          secretsEncrypted: null,
        })
        .onConflictDoNothing({ target: [table.tenantId, table.provider] });
      forgetRequestLoad(storedRowSlots[kind]);
    },

    async remove(db, actorUserId) {
      await db.delete(table).where(eq(table.provider, name));
      forgetRequestLoad(storedRowSlots[kind]);
      await recordAudit(db, {
        type: `${subjectType}.disconnected`,
        actorUserId,
        subjectType,
        subjectId: provider,
      });
    },
  };
}

function openSecrets(
  env: ProviderSecretEnv,
  purpose: string,
  encrypted: string | null | undefined,
): { secrets: Record<string, string>; undecryptable: boolean } {
  if (!encrypted) return { secrets: {}, undecryptable: false };
  const raw = unsealSecret([env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET], purpose, encrypted);
  if (!raw) return { secrets: {}, undecryptable: true };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { secrets: {}, undecryptable: true };
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return { secrets: out, undecryptable: false };
  } catch {
    return { secrets: {}, undecryptable: true };
  }
}

/** A trimmed, non-empty string setting, or null. */
export function configString(config: Record<string, unknown>, key: string): string | null {
  const value = config[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Refuses to change settings that come from environment variables. */
export function assertNotManagedByEnvironment(managed: boolean, label: string): void {
  if (managed) {
    throw new ServiceError(
      "managed_by_environment",
      `${label} credentials are managed via environment variables.`,
      409,
    );
  }
}
