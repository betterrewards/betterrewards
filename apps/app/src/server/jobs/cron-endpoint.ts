import { createHash, timingSafeEqual } from "node:crypto";
import type { Env } from "../env";
import { type JobSchedule, jobSchedules, scheduleEnvSchema } from "./schedules";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** "Authorization: Bearer <CRON_SECRET>", compared in constant time. */
export function cronAuthorized(request: Request, secret: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  return token.length > 0 && timingSafeEqual(digest(token), digest(secret));
}

/** The *_CRON settings from the process environment (Vercel project settings). */
export function tickSchedules(env: Pick<Env, "APP_URL">): JobSchedule[] {
  return jobSchedules(scheduleEnvSchema.parse(process.env), { appUrl: env.APP_URL });
}
