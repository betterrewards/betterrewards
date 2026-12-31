# Security

## Reporting a vulnerability

Please report vulnerabilities privately to **hello@betterrewards.network** (or through a
private GitHub Security Advisory) rather than in a public issue.

Include the version or commit, a description, and steps to reproduce. We aim to acknowledge
reports within a few working days.

## Security model

When you host betterrewards yourself, you operate the instance, its database and its secrets. When
someone hosts it for you, they do, and this page describes what the app itself guarantees. Instances
that share a host's database are kept apart by row-level security
([Tenancy](docs/ARCHITECTURE.md#tenancy)).

### Secrets

- Infrastructure secrets come from environment variables: `AUTH_SECRET`, `SMTP_PASSWORD`,
  `RESEND_API_KEY`, `GOOGLE_CLIENT_SECRET`, `CRON_SECRET`, the database password. None are written
  to the database or logs.
- Billing and payout provider credentials (Stripe, Paddle, Polar, Creem, Dodo Payments, Waffo
  Pancake, App Store, Google Play, RevenueCat, PayPal, Wise) come from environment variables when set. Otherwise the
  owner configures them in the admin UI and they are stored encrypted (AES-256-GCM, key derived from
  `AUTH_SECRET` with HKDF), as are partner payout details. A database dump alone does not reveal
  them; the UI only ever shows masked suffixes (last four characters), and only the owner can edit
  provider credentials. Partner payout details are also bound to their account: copied into another
  partner's row, they do not open. To rotate `AUTH_SECRET`, set the old value as `PREVIOUS_AUTH_SECRET`: stored
  secrets stay readable and are re-encrypted with the new secret when saved again.
- Outbound webhook signing secrets are derived from `AUTH_SECRET` and the endpoint id (HMAC).
  They are not stored; rotating `AUTH_SECRET` rotates them, and also signs everyone out.
- Use a restricted Stripe key with only the permissions in
  [docs/guides/stripe-setup.md](docs/guides/stripe-setup.md). Write access is needed only for
  coupons and promotion codes (if you offer customer discounts) or webhook endpoints (for one-click
  setup).

### Money

The instance never holds funds. By default payouts are manual (CSV / PayPal bulk file export and
marking paid). Optionally, the owner can connect their own PayPal Payouts or Wise Business API
credentials to submit batches in one click from their own account; only the owner can edit payout
credentials or trigger API payouts, and every submission acquires a row lock with a deterministic
idempotency key before calling the provider. Marking a payout paid (or receiving provider
confirmation) sends a signed `payout.confirmed` notification to systems you control.

Whoever gets into a partner's account changes their payout method first. So the partner is emailed
whenever it changes, the payouts page marks everyone whose method is new since they were last paid,
and an API payout to them is refused until the owner confirms that change. Downloading a payout file
is recorded in the audit log.

### Authentication and authorization

- Sign-in is by email magic link (single use, 10 minutes), Google or, if configured, an OIDC
  provider. There are no passwords.
- Two-step verification: anyone can add an authenticator app (Settings, or the portal's account
  page). Every sign-in, whichever way, then also takes a code from the app or a recovery code, and
  until it is entered the session opens nothing. The secret is stored encrypted, codes work once,
  and tries are limited. For someone who lost both, `reset-two-step <email>` turns it off from the
  server shell.
- Confirming it is still you: sending payouts, connecting or disconnecting a payment or payout
  provider, making API tokens and webhook destinations, reading a signing secret, and adding or
  removing admins take a sign-in or a code from the last 30 minutes. The code comes from the app,
  or by email without one. A sign-in through the OIDC provider does not count, because the
  provider may have asked nothing.
- Roles: `owner` (set from the server shell with `create-owner`, or `OWNER_EMAIL`: the first
  sign-in with that address, while the instance has no owner), `admin` (added by the owner),
  `partner` (everyone else who signs in). Signing in proves control of the address; nobody else
  can make themselves owner through the web. Once an owner exists, `OWNER_EMAIL` does nothing.
  Every admin server function checks the session role. Partners only see their own data.
- Sessions are httpOnly cookies managed by better-auth. State-changing requests must be
  same-origin (CSRF middleware); only `/api/webhooks/*` (the billing providers, PayPal,
  Wise), `/api/track/*`, `/api/v1/*` (the Admin API) and `/api/cron/*` are
  exempt, and each is authenticated by cryptographic signature, bearer/query token, or is
  anonymous by design. The Admin API accepts only a Bearer token, never a session cookie.

### Public endpoints

`/api/webhooks/*`, `/api/track/*` and links on the short-link domain are
rate limited per client IP. Billing and payout webhooks verify signatures or tokens before storing
events once; mobile conversion reports (`POST /api/track/conversion`) are verified with Apple or
Google before booking commissions. `X-Forwarded-For` is trusted only when `TRUST_PROXY=true`;
`TRUST_PROXY=cloudflare` reads `CF-Connecting-IP` and `TRUST_PROXY=vercel` reads
`X-Vercel-Forwarded-For`.

### Integrity of the commission ledger

Database triggers make `commission_entries` append-only (only the state may change, and only
forward) and refuse deletes and truncation. Every transition is logged in the append-only
`commission_entry_events`. Owner and admin actions are recorded in `audit_events`.

### Data minimization

- Clicks store no IP address (not even a hash) and no user agent.
- Stripe event payloads are deleted once processed. The instance keeps billing ids (customer,
  payment/transaction), amounts and currencies, not customer names, emails or addresses. Waffo
  Pancake identifies customers by email address, so those are kept as a hash.
- The instance sends nothing anywhere on its own. The Admin API (`/api/v1`, off until the owner
  creates a token or the host sets `ADMIN_API_TOKEN`) gives each token only the scopes it was
  created with. Its reads carry product settings, program terms, partner names, emails and
  counts, and daily aggregates; never customer PII, billing ids or partner payout details. Tokens
  are stored as SHA-256 hashes and shown once. Details: [docs/guides/admin-api.md](docs/guides/admin-api.md).
- An `OIDC_*` sign-in provider opens partner sessions only, unless `OIDC_ALLOW_STAFF=true`, and
  links to an existing account only by an email it reports as verified. With `OIDC_ONLY=true` it is
  the only way in, and whoever runs it decides who can sign in, as the owner too.

## Hardening checklist

- Serve over HTTPS (the bundled Caddy profile does this) and set `APP_URL` to the `https://` URL.
- Generate `AUTH_SECRET` with `openssl rand -base64 32`.
- Turn on two-step verification for the owner and every admin.
- Keep Postgres private: compose publishes it on `127.0.0.1` only. The app port is published on
  `127.0.0.1` too (`APP_BIND`), so outside traffic goes through Caddy.
- Behind your own proxy, set `TRUST_PROXY=true` and `TRUST_PROXY_HOPS` to the number of proxies
  that append to `X-Forwarded-For`; rate limits then key on the real client IP.
- Outbound webhooks and the short-link check only reach public addresses: private, loopback,
  link-local and cloud metadata ranges are refused, also when a public name resolves to one.
- Back up the database. The ledger is the record of what you owe.
