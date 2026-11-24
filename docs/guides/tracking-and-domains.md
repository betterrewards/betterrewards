# Tracking and domains

All tracking is first-party: on your SaaS's own domain, and optionally on a short-link domain
you own. No third-party cookies.

## Hostnames

| Variable | Example | Serves |
|---|---|---|
| `APP_URL` | `https://rewards.example.com` | admin UI, partner portal, API, webhook, `/v1/br.js` |
| `TRACKING_DOMAIN` (optional) | `go.example.com` | short links `https://go.example.com/<code>` |

Both hostnames point at the same app container; it routes by the `Host` header. With the
bundled Caddy (`docker compose --profile https`), list both in `CADDY_SITES` and set
`TRUST_PROXY=true` so client IPs (rate limits, click de-duplication) come from
`X-Forwarded-For`. Only set `TRUST_PROXY` behind a proxy you run.

## Link forms

Every approved partner gets a referral code, for example `adaexample`. Codes are case-insensitive.

1. **`?via=` on your site**: `https://your-saas.com/?via=adaexample` (any page). The snippet
   reports the click and stores the click id.
2. **Short link** (needs `TRACKING_DOMAIN`): `https://go.example.com/adaexample` records the click
   and redirects to the program's landing page with `?via=adaexample&br_click=clk_…`. The snippet
   only stores the id.

Partners see both links in their portal.

## Add the snippet

**Admin → Install** shows this code with your address filled in, and a test that proves the
snippet runs on your site without recording a click.

On every page of your marketing site and app where visitors can land:

```html
<script async src="https://rewards.example.com/v1/br.js"></script>
```

It is about 2.4 KB, never throws, and does nothing without `?via=` or `?br_click=` in the URL.
It sets the cookie `br_click` on the widest domain the browser accepts (your registrable domain,
for example `.example.com`), so `www.example.com` and `app.example.com` share it. To pin the
domain, add `data-domain="example.com"`. Client-side navigation (`pushState`) is handled.

The snippet exposes:

```js
await window.BetterRewards.ready;              // click id or null, after the landing request
window.BetterRewards.getClickId();             // "clk_…" or null
await window.BetterRewards.getPromotionCode(); // { code, id } of the partner's discount, or null
```

## Pass the click id to Stripe

Attribution happens when Stripe tells the instance about a customer or payment that carries
the click id. Write it at signup **and** checkout. `@betterrewards/sdk` has helpers (they only
shape parameters; use your own Stripe client):

```ts
import { readClickId, referralMetadata, withReferral } from "@betterrewards/sdk";

// Signup: tag the Stripe customer, so every future payment is attributed.
const clickId = readClickId(request.headers.get("cookie"));
await stripe.customers.create({ email, metadata: { ...referralMetadata(clickId) } });

// Checkout: client_reference_id + metadata (and subscription metadata in subscription mode).
await stripe.checkout.sessions.create(
  withReferral({ mode: "subscription", customer, line_items, success_url }, clickId),
);
```

Without the SDK, set `client_reference_id` to the click id or
`metadata: { br_click_id: "<click id>" }` yourself. Values that are not click ids are ignored,
so an existing `client_reference_id` is safe.

### Check that it works end to end

**Install** in the admin (also the last step of the setup wizard) runs two checks without
needing a partner:

1. **Snippet.** Open your site with the test link it gives you. The snippet reports back and
   the step turns green. No click is recorded.
2. **Checkout.** The test link also stores a test click id in the snippet's cookie. In the same
   browser, sign up or pay on your site. When Stripe sends that payment with the test click id
   (as `client_reference_id` or `br_click_id` metadata), the step turns green. The payment is
   credited to nobody. With live keys, make a small real purchase and refund it.

The worker must be running, and Stripe must be able to reach your webhook endpoint (locally,
use `stripe listen --forward-to`). Until both checks pass, the admin overview shows a reminder
that partners can't earn from their links yet.

### Pre-applying the partner's discount (optional)

If the program has a customer discount, each partner has a Stripe promotion code. At checkout:

```ts
const promo = await window.BetterRewards.getPromotionCode(); // browser
// send promo?.id to your backend, then:
await stripe.checkout.sessions.create({ ..., discounts: promo ? [{ promotion_code: promo.id }] : [] });
```

A promotion code always identifies its partner, even when the customer types it without a
click. It beats a click from another partner.

## Channel tags

Partners can add `br_ch=<tag>` to a link (the link builder in the portal does it), for example
`?via=ada&br_ch=youtube`. Tags are lowercase letters, digits, `-` and `_`, and appear in analytics.

## Safari and cookie lifetimes

Do not rely on long cookie lifetimes. Safari (Intelligent Tracking Prevention) caps cookies set
by JavaScript at 7 days, and shorter in some cases. Other browsers increasingly do the same.
betterrewards is designed around this:

- The cookie only has to survive from the landing page to **signup or checkout**, which usually
  happens in the same visit or within days. It defaults to 7 days.
- At signup or checkout your backend writes the click id into Stripe (above). From then on the
  customer is attributed in the database and every renewal is attributed without a cookie.
- The attribution window (per program, default 30 days) is checked on the server against the
  click time recorded by the instance, not against the cookie's age.

If customers often buy weeks after their first visit, tag the Stripe customer at **signup**
(the cookie is fresh then), not only at checkout.

## What is recorded per click

Partner, code, source (snippet or short link), landing URL, referrer, a bot flag, and a keyed
hash of the IP for de-duplication. Raw IPs and user agents are not stored. Bot clicks are counted
as clicks but not as visits.
