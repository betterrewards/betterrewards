import type { z } from "zod";
import type { Database } from "./db/index";
import type { JobSender } from "./queue";

/**
 * The owner actions every integration's setup page offers, the same for billing connectors and
 * payout channels: what the page shows, saving its settings (validated with `save.input`),
 * disconnecting and testing the connection. The shared server functions in `fns/providers.ts`
 * dispatch them by provider id; provider-only actions live in the provider's own `fns.ts`.
 *
 * Methods, so each provider types its own view, input and results (see `configSave`).
 */
export type ProviderAdmin<Env> = {
  /** The setup page's view of the connection; never secrets. */
  view(deps: ProviderAdminDeps<Env>): Promise<object>;
  save?: {
    input: z.ZodType;
    run(deps: ProviderAdminDeps<Env>, input: unknown, actorUserId: string): Promise<object>;
  };
  /** Removes stored credentials (refuses when the environment manages them). */
  disconnect?(deps: ProviderAdminDeps<Env>, actorUserId: string): Promise<void>;
  /** Checks the credentials against the provider, read only. */
  test?(deps: ProviderAdminDeps<Env>): Promise<object>;
};

/** What a setup page action runs with. */
export type ProviderAdminDeps<Env> = {
  db: Database;
  env: Env;
  jobs: JobSender;
  appUrl: string;
  /** The owner may change the connection; admins only see it. */
  canEdit: boolean;
};

/** A save action whose `run` receives what its schema parsed. */
export function configSave<Env, Schema extends z.ZodType, Result extends object>(
  input: Schema,
  run: (
    deps: ProviderAdminDeps<Env>,
    input: z.output<Schema>,
    actorUserId: string,
  ) => Promise<Result>,
) {
  return { input, run };
}
