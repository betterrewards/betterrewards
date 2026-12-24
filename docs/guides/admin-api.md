# Admin API, single sign-on and the portal directory link

An instance has three generic integration points. Other services use them to work with it from
outside its process: a partner directory or console, a hosting provider, your own scripts.

- **Admin API** (`/api/v1`). Read the product, programs, partners and daily reports, manage
  webhook endpoints, send partner applications, and act for a partner in a console of your own.
- **Change webhooks.** Thin `instance.updated`, `program.updated` and `partner.updated` events
  tell a reader what to fetch again.
- **OpenID Connect sign-in.** Partners can sign in through another service's account, next to
  email links and Google.

None of these are on by default. An instance with no token, no endpoint and no `OIDC_*`
settings works the same as before.

## Tokens

The owner creates tokens under **Settings → API**. Each token has a name, a set of scopes and an
optional expiry. The token is shown once, and only its SHA-256 hash is stored. Revoking a token
takes effect at once.

Whoever runs the instance can also give it a token through the environment. This is how a
hosting provider reaches the instances it runs:

```sh
ADMIN_API_TOKEN=<at least 32 random characters>
ADMIN_API_TOKEN_SCOPES=read:instance,read:programs,read:partners   # empty = all scopes
```

Send the token as a Bearer token. A session cookie never authenticates an API request.

```sh
curl -H "Authorization: Bearer brk_…" https://rewards.example.com/api/v1/programs
```

| Scope | Grants |
| --- | --- |
| `read:instance` | `GET /instance`: product, verified capabilities, partner agreement version, when an admin last used the console |
| `read:programs` | `GET /programs`: every program and its terms |
| `read:partners` | `GET /partners`, `GET /partners/{id}/summary`, and one membership's `/commissions`, `/payouts`, `/analytics` and `/materials` |
| `read:reports` | `GET /reports/daily` |
| `write:applications` | `POST /applications` |
| `write:partner-accounts` | `GET`/`PUT /partners/{id}/payee`, `PATCH /partners/{id}`, `POST /partners/{id}/leave`, `DELETE /partners/{id}/account` |
| `write:webhooks` | `GET`/`POST /webhook-endpoints`, `DELETE /webhook-endpoints/{id}` |

Requests are limited to 600 a minute per token. Failed sign-ins are limited per client IP.

## Reference

The instance serves its own OpenAPI 3.1 document at `/api/v1/openapi.json`. The document is built
from the schemas the endpoints validate with, so it always matches the running version. JSON keys
are snake_case. Errors look like this:

```json
{ "error": { "code": "terms_not_accepted", "message": "…", "issues": [] } }
```

### Following partners

`GET /partners` returns memberships oldest change first, at most 200 a page (`limit`), with
`next_cursor` for the next page. A reader that keeps a copy in step can do either of these:

- Remember the newest `updated_at` it has seen, and ask for `updated_since` with a minute of
  overlap.
- Subscribe to `partner.updated` and fetch again when one arrives.

Filter by `program_id`, or by `source` to see only the applications a service sent itself.

`GET /partners/{id}/summary` describes the whole partner account behind one membership: every
program that email belongs to, with balances, links, 30-day stats, the next payout and twelve
months of payouts. It never includes payout details or customer data.

### A partner console of your own

A service that already signs partners in can show them their work here without a second sign-in.
Find the partner's memberships with `GET /partners?email=robin@example.com`, then use an id:

| Request | Answers or does |
| --- | --- |
| `GET /partners/{id}/summary` | Every program of the account: status, terms, links, balances, 30-day stats |
| `GET /partners/{id}/commissions` | The latest 200 commissions, with product names and no customer. `test` marks payments made in a provider's test mode |
| `GET /partners/{id}/payouts` | Balances, the latest 100 payouts, the next payout day, and when money on hold is paid |
| `GET /partners/{id}/analytics?days=30` | Clicks, visits, customers and sales over 7, 30 or 90 days |
| `GET /partners/{id}/materials` | Texts, links and images to post; `/materials/{material_id}/image` has an image's bytes |
| `GET /partners/{id}/payee` | The payout method, account numbers and addresses masked, and the methods you support |
| `PUT /partners/{id}/payee` | Sets the payout method for the whole account. Stored encrypted, never returned in full. The partner is emailed about it, except for the host's `ADMIN_API_TOKEN` with `PARTNER_PORTAL_URL` set: that console tells them itself |
| `PATCH /partners/{id}` | Renames the account |
| `POST /partners/{id}/leave` | Leaves the program. What was earned is still paid |
| `DELETE /partners/{id}/account` | Deletes the account and its personal data, unless money is still owed |

The caller vouches for the person. Send these requests only for someone who proved they own the
partner's email address, and give `write:partner-accounts` only to a service you trust with
where partners are paid. Payout statements and the account's data export hold payout details, so
the API does not return them. Link the partner to `/api/payouts/{payout_id}/statement` or
`/api/portal/export` through [single sign-on](#single-sign-on-oidc) instead.

Set `PARTNER_PORTAL_URL` to that console's address and the built-in portal steps aside: every
`/portal` page, and each link to one in an email, redirects to
`<PARTNER_PORTAL_URL>?instance=<APP_URL>&page=/portal/payouts`. A link about one program adds
`&program=<program_id>`. Join pages, tracking and emails stay on the instance.

### Applications

`POST /applications` turns an application into a partner membership:

```json
{
  "source": "directory",
  "source_ref": "apl_123",
  "program_id": "prg_…",
  "email": "robin@example.com",
  "name": "Robin",
  "note": "I review productivity apps",
  "requested_code": "ROBIN",
  "accepted_terms_version": "3f2a…",
  "locale": "en",
  "attributes": [{ "label": "Level", "value": "Gold", "url": "https://directory.example/robin" }]
}
```

- The membership is pending unless the owner auto-approves partners. The owner reviews it on the
  Partners page, where the source and the attributes appear next to the application. Staff get
  the usual email.
- `(source, source_ref, program_id)` is idempotent. A repeat answers `200` with the same partner,
  and `created: false`. The first request answers `201`. An email that already belongs to the
  program answers with that membership.
- While the owner has a partner agreement, `accepted_terms_version` must equal
  `partner_agreement.version` from `GET /instance`. Otherwise the request fails with `409
  terms_not_accepted`.
- `409 program_closed` means the program has ended. `409 staff_email` means the email belongs to
  the owner or an admin.
- `locale` (`en` or `zh`, optional) is the language of the applicant's emails until they sign in
  here themselves.
- The applicant needs no account yet. When they sign in with that email, by link or through the
  OIDC provider, the membership is theirs.

### Daily reports

`GET /reports/daily?from=2026-12-01&to=2026-12-07` counts each UTC day in the range, at most 92
days: clicks, new referrals, active partners, and per currency what partners earned and were paid,
the revenue behind it and what was reversed. Payments made in a provider's test or sandbox mode are
left out of the money.

### Webhooks

`POST /webhook-endpoints` takes `url`, `description` and `event_types` (empty means every event).
The response includes the signing secret, once. The console's **Settings → Notifications & webhooks**
shows the same endpoints. Deliveries are signed and retried as described in
[Payouts and webhooks](payouts-and-webhooks.md#payoutconfirmed-webhook). An endpoint must be a
public https address unless the instance sets `ALLOW_PRIVATE_WEBHOOK_URLS=true` (a service on
your own network, a local test setup).

| Event | `data` | Sent when |
| --- | --- | --- |
| `instance.updated` | `{}` | Settings, branding or a provider connection changed, or a tracking check passed for the first time |
| `program.updated` | `{ program_id }` | A program was created, edited, archived or ended |
| `partner.updated` | `{ partner_id, program_id }` | A membership was created, approved, rejected, suspended, renamed, left or deleted |
| `payout.confirmed` | the payout | A payout was marked paid |
| `commission.created` | `entry_id`, `partner_id`, `partner_external_id`, `program_id`, `customer_id`, `first_sale`, `revenue {amount, currency}`, `commission {amount, currency}`, `available_at`, `test` | The ledger recorded a commission for a sale |
| `commission.reversed` | `entry_id`, `partner_id`, `program_id`, `commission {amount, currency}` (negative), `reason` (`refund`/`dispute`), `full` | A refund or dispute took a pending commission back |
| `partner.applied` | `{ partner_id, program_id }` | A pending application was saved |
| `partner.flagged` | `{ flag_id, partner_id, program_id, kind }` | The risk check found a new hint for a partner (ids and kind only; see [Risk hints](risk-hints.md)) |

Change events carry ids only. Fetch the current state from the API, so a late or repeated event
does no harm. Sale events are reminders, not an accounting feed — reconcile against the ledger
API reports, and note a restored commission (dispute won) sends no event.

The API manages signed webhook endpoints only: Slack and Discord destinations are created in the
console (Settings → Notifications & webhooks) and never appear here.

## Single sign-on (OIDC)

```sh
OIDC_ISSUER=https://id.example.com        # discovery at <issuer>/.well-known/openid-configuration
OIDC_CLIENT_ID=…
OIDC_CLIENT_SECRET=…
OIDC_LABEL="Example Directory"            # the sign-in button: "Continue with Example Directory"
# OIDC_ALLOW_STAFF=true                   # let the owner and admins use it too
# OIDC_ONLY=true                          # no other way in; needs OIDC_ALLOW_STAFF=true
```

Register `<APP_URL>/api/auth/callback/oidc` as the redirect URI. The provider must sign its ID
tokens: discovery has to publish the issuer and its keys.

- A new person gets a partner account. An existing account is linked only by an email the
  provider says it verified.
- The owner and admins cannot sign in through the provider unless `OIDC_ALLOW_STAFF=true`.
  Whoever runs the provider could otherwise claim a team member's email.
- `/login?provider=oidc&next=/portal` starts the provider's sign-in at once. A partner directory
  can link straight into an instance's portal this way.
- With `OIDC_ONLY=true` the provider is the only way in. Email links and Google are off, `/login`
  goes straight to the provider, and program join pages offer only its button. The provider must
  report the person's email as verified. An admin added by email signs in there with that address.
  Signing out ends the session here, not the one at the provider.

## Listed and invite-only programs

A program is **listed publicly** unless the owner turns that off. A listed program can be found
by people who don't have its link: it appears on the instance's `/` directory, in the sitemap,
in the partner portal as another program to join, and in onboarding. An unlisted program is
invite-only. Its join page works for anyone who has the link, and asks search engines not to
index it.

`GET /programs` returns every program with `open` and `listed`, because a token reads the whole
instance. A directory shows only programs that are `open` and `listed`, the same rule the
instance applies to its own pages.

## Portal directory link

`PORTAL_DISCOVER_URL` adds a "Browse other partner programs" link to the partner portal, for
example to a directory the instance is listed in.

## Hosted instances

A hosting provider may set five generic environment variables; self-hosted instances normally
leave them unset:

- `POWERED_BY=false` hides "Powered by betterrewards.network" on public pages, the admin sidebar
  and emails.
- `CUSTOM_FAVICON=false` keeps the default browser tab icon instead of your logo.
- `HOSTING_MANAGE_URL` adds a "Plan and billing" card at the top of Settings linking to the
  provider's console.
- `HOSTING_PLAN` is a line of plain text in that card (at most 300 characters), such as the plan's
  name and this month's usage.
- `HOSTING_NOTICE` shows a plain-text banner (at most 300 characters) at the top of every admin
  page; with `HOSTING_MANAGE_URL` set, the banner ends with a "Manage plan" link.
