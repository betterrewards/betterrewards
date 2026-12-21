// Cloudflare deployment of betterrewards. Copy to cloudflare.config.ts (git-ignored) and fill in
// the placeholders. Guide: docs/guides/deploy-cloudflare.md
import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "betterrewards",
    entrypoint: "./src/server.cloudflare.ts",
    compatibilityDate: "2026-11-01",
    compatibilityFlags: ["nodejs_compat"],
    observability: { enabled: true },

    // The dashboard host, plus the optional short-link host (TRACKING_DOMAIN).
    domains: [
      "rewards.example.com",
      // "go.example.com",
    ],

    triggers: [
      // Background jobs: every 6 hours on the hour (Workers Paid; Free plan allows 10 ms CPU).
      // Keeps serverless Postgres (Neon) able to auto-suspend while request-triggered jobs run
      // via waitUntil.
      triggers.scheduled({ schedule: "0 */6 * * *" }),
    ],

    env: {
      NODE_ENV: bindings.text("production"),
      // Optional: without it the app uses the address it is opened at, preferring a custom domain.
      // APP_URL: bindings.text("https://rewards.example.com"),
      EMAIL_TRANSPORT: bindings.text("cloudflare"),
      EMAIL_FROM: bindings.text("Rewards <rewards@example.com>"),
      // TRACKING_DOMAIN: bindings.text("go.example.com"),
      // GOOGLE_CLIENT_ID: bindings.text(""),

      // Only for EMAIL_TRANSPORT=cloudflare: Cloudflare Email Service, with EMAIL_FROM on a domain
      // onboarded under Email Service → Email Sending. Remove it for Resend or SMTP.
      EMAIL: bindings.sendEmail(),

      // Secrets, each set with `npx cf workers secrets update <NAME> --worker betterrewards`:
      //   AUTH_SECRET (openssl rand -base64 32) and DATABASE_URL, and as used: OWNER_EMAIL,
      //   RESEND_API_KEY, STRIPE_API_KEY, STRIPE_WEBHOOK_SECRET (or another web provider's key and
      //   webhook secret, see .env.example), GOOGLE_CLIENT_SECRET, OIDC_CLIENT_SECRET,
      //   ADMIN_API_TOKEN, SMTP_PASSWORD.
      // Deploys keep them, so they are not declared here. Locally (pnpm dev:cf) they come from
      // .dev.vars; vite.config.ts passes on every entry.
      //
      // DATABASE_URL: Neon's `-pooler` connection string (`?sslmode=require`, without
      // `channel_binding=require`). Each request closes its connections, so Neon can scale to zero.
      // For self-hosted / RDS Postgres (or lowest warm latency), connect through Hyperdrive instead
      // of DATABASE_URL: create a configuration in the dashboard (Storage & databases →
      // Hyperdrive) with caching disabled (the app reads back what it just wrote) and put its id
      // below. `npx cf hyperdrive edit <hyperdrive-id> --caching-disabled` turns caching off
      // later. For local development (pnpm dev:cf) the Worker connects to dev.connectionString
      // instead, e.g. the Postgres of docker compose.
      // HYPERDRIVE: bindings.hyperdrive({
      //   id: "<hyperdrive-id>",
      //   dev: {
      //     connectionString: "postgres://betterrewards:betterrewards@localhost:5432/betterrewards",
      //   },
      // }),
    },
  },
});
