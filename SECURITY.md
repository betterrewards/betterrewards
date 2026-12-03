# Security

## Reporting a vulnerability

Please report vulnerabilities privately to **security@betterrewards.network** (or through a
private GitHub Security Advisory) rather than in a public issue.

Include the version or commit, a description, and steps to reproduce. We aim to acknowledge
reports within a few working days.

## Security model

betterrewards is self-hosted. You operate the instance, its database and its secrets.

### Secrets

- Infrastructure secrets come from environment variables: `AUTH_SECRET`, `SMTP_PASSWORD`,
  `RESEND_API_KEY`, `GOOGLE_CLIENT_SECRET`, `CRON_SECRET`, the database password. None are written
  to the database or logs.
- Billing and payout provider credentials (Stripe, Apple App Store, Google Play, RevenueCat,
  PayPal, Wise) come from environment variables when set. Otherwise the owner configures them in
  the admin UI and they are stored encrypted (AES-256-GCM, key derived from `AUTH_SECRET` with
  HKDF), as are partner payout details and OAuth2 network keys. A database dump alone does not
  reveal them; the UI only ever shows masked suffixes (last four characters), and only the owner
  can edit provider credentials. To rotate `AUTH_SECRET`, set the old value as
  `PREVIOUS_AUTH_SECRET`: stored secrets stay readable and are re-encrypted with the new secret
  when saved again.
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

### Authentication and authorization

- Sign-in is by email magic link (single use, 10 minutes) or Google. There are no passwords.
- Roles: `owner` (set from the server shell with `create-owner`, or `OWNER_EMAIL`: the first
  sign-in with that address, while the instance has no owner), `admin` (added by the owner),
  `partner` (everyone else who signs in). Signing in proves control of the address; nobody else
  can make themselves owner through the web. Once an owner exists, `OWNER_EMAIL` does nothing.
  Every admin server function checks the session role. Partners only see their own data.
- Sessions are httpOnly cookies managed by better-auth. State-changing requests must be
  same-origin (CSRF middleware); only `/api/stripe/*`, `/api/webhooks/*` (Apple, Google Play,
  RevenueCat, PayPal, Wise), `/api/track/*`, `/api/network/sso` and `/api/cron/*` are exempt, and
  each is authenticated by cryptographic signature, bearer/query token, or is anonymous by design.

### Public endpoints

`/api/stripe/webhook`, `/api/webhooks/*`, `/api/track/*` and short links on `TRACKING_DOMAIN` are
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

- Clicks store a keyed hash of the IP, not the IP, and no user agent.
- Stripe event payloads are deleted once processed. The instance keeps billing ids (customer,
  payment/transaction), amounts and currencies, not customer names, emails or addresses.
- The optional network connection (off by default; configured via one-click OAuth2 PKCE or
  `NETWORK_PRIVATE_KEY`) sends product branding, listed program terms, verified billing platform
  capabilities, opt-in salted partner email hashes, application decisions and daily aggregate
  counts. It never sends customer PII, Stripe ids, per-customer revenue or partner payout details.
  Every request is Ed25519-signed. Partner emails arrive from the network only after the partner
  agrees there, as an assertion signed by the network's published key. Details:
  [docs/guides/network.md](docs/guides/network.md).

## Hardening checklist

- Serve over HTTPS (the bundled Caddy profile does this) and set `APP_URL` to the `https://` URL.
- Generate `AUTH_SECRET` with `openssl rand -base64 32`.
- Keep Postgres private: compose publishes it on `127.0.0.1` only. The app port is published on
  `127.0.0.1` too (`APP_BIND`), so outside traffic goes through Caddy.
- Behind your own proxy, set `TRUST_PROXY=true` and `TRUST_PROXY_HOPS` to the number of proxies
  that append to `X-Forwarded-For`; rate limits then key on the real client IP.
- Outbound webhooks and the short-link check only reach public addresses: private, loopback,
  link-local and cloud metadata ranges are refused, also when a public name resolves to one.
- Back up the database. The ledger is the record of what you owe.
