import { AsyncLocalStorage } from "node:async_hooks";
import type { Env } from "./env";
import type { QueueName } from "./queue";

// Where the server runs:
//   Docker (Node)  one long-lived process: the context in server/context.ts is created once and
//                  shared, and the worker container runs background jobs.
//   Vercel         Node functions that are suspended between requests: the context is shared too,
//                  but there is no worker. Jobs a request queues are worked off after it
//                  responds (waitUntil), and a cron schedule calls /api/cron/tick.
//   Cloudflare     database connections must not outlive the request that opened them, so the
//                  Worker entry (server/cloudflare.ts) runs every request and cron tick inside a
//                  request scope, and getContext() builds a fresh context per scope.

/** The Cloudflare Email Service binding (`bindings.sendEmail()` in cloudflare.config.ts). */
export type EmailBinding = {
  send(message: {
    to: string;
    from: string | { email: string; name: string };
    subject: string;
    html: string;
    text: string;
  }): Promise<unknown>;
};

/** Bindings of the Worker: plain vars and secrets, Hyperdrive and the optional email binding. */
export type CloudflareBindings = {
  HYPERDRIVE?: { connectionString: string };
  EMAIL?: EmailBinding;
  [name: string]: unknown;
};

export type RequestScope = {
  env: Env;
  bindings: CloudflareBindings;
  /** Created on first use by getContext(). */
  context?: unknown;
};

const storage = new AsyncLocalStorage<RequestScope>();

export function runInScope<T>(scope: RequestScope, fn: () => T): T {
  return storage.run(scope, fn);
}

/** The current request's scope on Cloudflare; always undefined in Docker and on Vercel. */
export function currentScope(): RequestScope | undefined {
  return storage.getStore();
}

/** Vercel sets VERCEL=1 in its builds and functions. */
export function onVercel(): boolean {
  return process.env.VERCEL === "1";
}

/** Serverless deployments have no worker: jobs are sent one at a time and worked off later. */
export function isServerless(): boolean {
  return currentScope() !== undefined || onVercel();
}

/**
 * True whenever there is no polling worker container: Cloudflare, Vercel, or Docker/Node with
 * `JOBS_MODE=inline` (single-container / Neon scale-to-zero mode).
 */
export function usesInlineJobs(env?: { JOBS_MODE?: "worker" | "inline" }): boolean {
  return isServerless() || env?.JOBS_MODE === "inline" || process.env.JOBS_MODE === "inline";
}

// The queues a request sent jobs to, so its jobs can be worked off once it has responded.
const queuedJobs = new AsyncLocalStorage<Set<QueueName>>();

export async function trackQueuedJobs<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; queued: ReadonlySet<QueueName> }> {
  const queued = new Set<QueueName>();
  const result = await queuedJobs.run(queued, fn);
  return { result, queued };
}

export function noteQueuedJob(queue: QueueName): void {
  queuedJobs.getStore()?.add(queue);
}
