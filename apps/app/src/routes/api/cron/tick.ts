import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import { errorResponse, json } from "~/server/http";
import { cronAuthorized, tickSchedules } from "~/server/jobs/cron-endpoint";
import { runScheduledTick } from "~/server/jobs/serverless";

// Background jobs for serverless deployments without a worker (Vercel): a scheduler calls this
// with "Authorization: Bearer <CRON_SECRET>" (Vercel Schedules do so on their own). It queues
// the scheduled jobs that fell due since the previous call and works off the queues. Off unless
// CRON_SECRET is set; Docker runs jobs in its worker instead.

/** Leaves room within the function's 300-second limit. */
const TICK_BUDGET_MS = 120_000;

async function tick(request: Request): Promise<Response> {
  const { env } = getContext();
  if (!env.CRON_SECRET) return errorResponse(404, "not_found", "Not found");
  if (!cronAuthorized(request, env.CRON_SECRET)) {
    return errorResponse(401, "unauthorized", "Missing or wrong cron secret");
  }
  const result = await runScheduledTick({
    now: new Date(),
    schedules: tickSchedules(env),
    budgetMs: TICK_BUDGET_MS,
  });
  return json(result, { headers: { "cache-control": "no-store" } });
}

export const Route = createFileRoute("/api/cron/tick")({
  server: {
    handlers: {
      GET: ({ request }) => tick(request),
      POST: ({ request }) => tick(request),
    },
  },
});
