# Security

## Reporting a vulnerability

Please report vulnerabilities privately rather than in a public issue.
**TODO before publishing:** add the security contact (address or private advisory link).

Include the version or commit, a description, and steps to reproduce. We aim to acknowledge
reports within a few working days.

## Security model

betterrewards is self-hosted. You operate the instance, its database and its secrets.

### Secrets

- Infrastructure secrets come from environment variables: `AUTH_SECRET`, `SMTP_PASSWORD`,
  `GOOGLE_CLIENT_SECRET`, the database password. None are written to the database or logs.
- The Stripe key and webhook signing secret come from `STRIPE_API_KEY` /
  `STRIPE_WEBHOOK_SECRET` when set. Otherwise the owner pastes the key in the admin UI and it is
  stored encrypted (AES-256-GCM, key derived from `AUTH_SECRET` with HKDF), as is the webhook
  secret. A database dump alone does not reveal them; the UI only ever shows the last four
  characters, and only the owner can change them. To rotate `AUTH_SECRET`, set the old value as
  `PREVIOUS_AUTH_SECRET`: stored secrets (Stripe credentials, payout details, network keys) stay
  readable and are encrypted with the new secret when saved again.
- Outbound webhook signing secrets are derived from `AUTH_SECRET` and the endpoint id (HMAC).
  They are not stored; rotating `AUTH_SECRET` rotates them, and also signs everyone out.
- Use a restricted Stripe key with only the permissions in
  [docs/guides/stripe-setup.md](docs/guides/stripe-setup.md). Write access is needed only for
  coupons and promotion codes, and only if you offer customer discounts.

### Money

The instance never holds, moves or has credentials to move money. It computes what you owe and
exports a CSV; you pay and mark payouts paid, which sends a signed `payout.confirmed` notification
to systems you control.

### Authentication and authorization

- Sign-in is by email magic link (single use, 10 minutes) or Google. There are no passwords.
- Roles: `owner` (set from the server shell with `create-owner`, or `OWNER_EMAIL`: the first
  sign-in with that address, while the instance has no owner), `admin` (added by the owner),
  `partner` (everyone else who signs in). Signing in proves control of the address; nobody else
  can make themselves owner through the web. Once an owner exists, `OWNER_EMAIL` does nothing.
  Every admin server function checks the session role. Partners only see their own data.
- Sessions are httpOnly cookies managed by better-auth. State-changing requests must be
  same-origin (CSRF middleware); only the Stripe webhook and the public tracking endpoints are
  exempt, and those are authenticated by signature or anonymous by design.

### Public endpoints

`/api/stripe/webhook`, `/api/track/*` and short links on `TRACKING_DOMAIN` are rate limited per
client IP. The Stripe webhook verifies the signature on the raw body and stores each event once.
`X-Forwarded-For` is trusted only when `TRUST_PROXY=true`; set it only behind your own proxy.

### Integrity of the commission ledger

Database triggers make `commission_entries` append-only (only the state may change, and only
forward) and refuse deletes and truncation. Every transition is logged in the append-only
`commission_entry_events`. Owner and admin actions are recorded in `audit_events`.

### Data minimization

- Clicks store a keyed hash of the IP, not the IP, and no user agent.
- Stripe event payloads are deleted once processed. The instance keeps Stripe ids (customer,
  payment), amounts and currencies, not customer names, emails or addresses.
- The optional network connection (off unless `NETWORK_PRIVATE_KEY` is set)
  sends program terms of the programs you list, application decisions and daily counts. It
  never sends customer data, Stripe ids, per-customer revenue or partner payout details. Every
  request is Ed25519-signed with a key that lives only in the environment. Partner emails
  arrive from the network only after the partner agrees there, as an assertion signed by the
  network's published key. Details: [docs/guides/network.md](docs/guides/network.md).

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
