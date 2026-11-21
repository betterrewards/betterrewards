import { z } from "zod";

export const workerEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  /** How many jobs of one queue run at the same time in this process. */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().max(64).default(4),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function parseWorkerEnv(source: Record<string, string | undefined>): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid worker configuration:\n${issues}`);
  }
  return result.data;
}
