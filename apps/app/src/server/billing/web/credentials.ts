import type { BillingProvider } from "../../../lib/provider-ids";
import type { Database } from "../../db/index";
import {
  assertNotManagedByEnvironment,
  configString,
  type ProviderMode,
  providerConfigStore,
  type ProviderSecretEnv,
} from "../../provider-config";

/**
 * Credentials of a web payment provider that keeps an API key and a webhook signing secret:
 * stored encrypted in `billing_provider_configs` (`provider = <provider>`) and overridden by
 * environment variables when set. Shared by Paddle, Polar, Creem, Dodo Payments and Waffo Pancake
 * (which has no signing secret); Stripe keeps its own restricted-key handling.
 */

export type WebBillingProvider = Extract<
  BillingProvider,
  "paddle" | "polar" | "creem" | "dodo" | "waffo"
>;

export type WebCredentialSource = "environment" | "database";
export type WebBillingSource = WebCredentialSource | "none";

/** What a provider's environment reader returns (its `env.ts` variable names). */
export type WebCredentialEnv = {
  apiKey?: string | undefined;
  webhookSecret?: string | undefined;
  mode?: ProviderMode | undefined;
};

export type WebBillingCredentials = {
  provider: WebBillingProvider;
  apiKey: string | null;
  apiKeySource: WebCredentialSource | null;
  /** Last four characters, safe to show. */
  apiKeyLast4: string | null;
  webhookSecret: string | null;
  webhookSecretSource: WebCredentialSource | null;
  /** The endpoint the integration created through the provider API, if any. */
  webhookEndpointId: string | null;
  mode: ProviderMode;
  source: WebBillingSource;
  /** A saved value no longer decrypts (AUTH_SECRET changed): it has to be entered again. */
  undecryptable: boolean;
};

export type WebCredentialStore<Env extends ProviderSecretEnv> = {
  provider: WebBillingProvider;
  managedByEnvironment(env: Env): boolean;
  assertNotManagedByEnvironment(env: Env, label?: string): void;
  read(db: Database, env: Env): Promise<WebBillingCredentials>;
  readState(db: Database): ReturnType<ReturnType<typeof providerConfigStore>["readState"]>;
  /** Merges credentials and settings; omitted fields keep what is stored. Audited. */
  save(
    db: Database,
    env: Env,
    input: {
      apiKey?: string | null;
      webhookSecret?: string | null;
      mode?: ProviderMode;
      enabled?: boolean;
      config?: Record<string, unknown>;
      actorUserId: string;
      audit?: Record<string, unknown>;
    },
  ): Promise<void>;
  remove(db: Database, env: Env, actorUserId: string): Promise<void>;
};

/** The key to save: the one entered, or the saved one when the form left the field empty. */
export function enteredOrSavedKey(
  entered: string,
  saved: Pick<WebBillingCredentials, "apiKey">,
): string {
  return entered.trim() || saved.apiKey || "";
}

/** Which environments to try a key in when it does not say: the likelier one first. */
export function modesToTry(first: ProviderMode): ProviderMode[] {
  return first === "live" ? ["live", "sandbox"] : ["sandbox", "live"];
}

export function webCredentialStore<Env extends ProviderSecretEnv>(config: {
  provider: WebBillingProvider;
  /** Reads this provider's environment variables (see its `env.ts`). */
  env(env: Env): WebCredentialEnv;
}): WebCredentialStore<Env> {
  const store = providerConfigStore("billing", config.provider);
  const managedByEnvironment = (env: Env) => {
    const values = config.env(env);
    return Boolean(values.apiKey || values.webhookSecret);
  };

  return {
    provider: config.provider,
    managedByEnvironment,
    assertNotManagedByEnvironment(env, label = `${config.provider} billing`) {
      assertNotManagedByEnvironment(managedByEnvironment(env), label);
    },
    async read(db, env) {
      const values = config.env(env);
      const row = await store.read(db, env);
      const storedKey = row?.secrets.apiKey ?? null;
      const storedSecret = row?.secrets.webhookSecret ?? null;
      const apiKey = values.apiKey ?? storedKey;
      const webhookSecret = values.webhookSecret ?? storedSecret;
      const hasStored = Boolean(storedKey || storedSecret);
      const source: WebBillingSource =
        values.apiKey || values.webhookSecret ? "environment" : hasStored ? "database" : "none";
      return {
        provider: config.provider,
        apiKey,
        apiKeySource: values.apiKey ? "environment" : storedKey ? "database" : null,
        apiKeyLast4: apiKey ? apiKey.slice(-4) : null,
        webhookSecret,
        webhookSecretSource: values.webhookSecret
          ? "environment"
          : storedSecret
            ? "database"
            : null,
        webhookEndpointId: row ? configString(row.config, "webhookEndpointId") : null,
        mode: values.mode ?? row?.mode ?? "sandbox",
        source,
        undecryptable: Boolean(row?.undecryptable),
      };
    },
    readState: (db) => store.readState(db),
    async save(db, env, input) {
      assertNotManagedByEnvironment(managedByEnvironment(env), `${config.provider} billing`);
      const values = config.env(env);
      const row = await store.read(db, env);
      const storedKey = row?.secrets.apiKey ?? null;
      const storedSecret = row?.secrets.webhookSecret ?? null;
      const apiKey = input.apiKey === undefined ? storedKey : input.apiKey?.trim() || null;
      const webhookSecret =
        input.webhookSecret === undefined ? storedSecret : input.webhookSecret?.trim() || null;
      const mode = input.mode ?? values.mode ?? row?.mode ?? "sandbox";
      await store.write(db, env, {
        enabled: input.enabled ?? row?.enabled ?? true,
        mode,
        config: { ...row?.config, ...input.config },
        secrets: {
          ...(apiKey ? { apiKey } : {}),
          ...(webhookSecret ? { webhookSecret } : {}),
        },
        actorUserId: input.actorUserId,
        audit: {
          ...input.audit,
          mode,
          hasApiKey: Boolean(apiKey),
          hasWebhookSecret: Boolean(webhookSecret),
        },
      });
    },
    async remove(db, env, actorUserId) {
      assertNotManagedByEnvironment(managedByEnvironment(env), `${config.provider} billing`);
      await store.remove(db, actorUserId);
    },
  };
}
