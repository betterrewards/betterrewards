import handler from "@tanstack/react-start/server-entry";
import {
  handleFetch,
  handleScheduled,
  type WorkerExecutionContext,
  type WorkerScheduledController,
} from "./server/cloudflare";
import type { CloudflareBindings } from "./server/runtime";

// Cloudflare Worker entry (cloudflare.config.ts "entrypoint"; BR_TARGET=cloudflare builds). Docker builds
// use Nitro's Node server instead and never load this file.
export default {
  fetch(request: Request, env: CloudflareBindings, ctx: WorkerExecutionContext) {
    return handleFetch({ fetch: async (incoming) => handler.fetch(incoming) }, request, env, ctx);
  },
  scheduled(
    controller: WorkerScheduledController,
    env: CloudflareBindings,
    ctx: WorkerExecutionContext,
  ) {
    ctx.waitUntil(handleScheduled(controller, env));
  },
};
