// Stand-in for undici in the Cloudflare Worker build (vite.config.ts aliases it there). Workers
// use the platform fetch for outbound requests (url-safety.ts), so this is never constructed.
export class Agent {
  constructor(_options?: unknown) {
    throw new Error("undici is not available on Cloudflare Workers");
  }

  async close(): Promise<void> {}
}
