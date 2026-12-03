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
   and redirects to the program's landing page with `?via=adaexample&betterrewards_referral=clk_…`. The snippet
   only stores the id.

3. **Custom short link on your own site** (optional): `https://your-saas.com/r/adaexample`. You
   add one redirect rule on your site that sends `/r/<code>` to `/?via=<code>`; the instance does
   not serve it. See [Custom short links](#custom-short-links).

Partners see the `?via=` link and, when configured, the short link in their portal. A custom
short link takes the place of the `TRACKING_DOMAIN` one.

## Custom short links

**Integrations → Tracking & links → Referral links** (also in the setup wizard's tracking step) takes a format such as
`https://your-saas.com/r/{code}`: https, a fixed path, and `{code}` at the end. The page then
shows the rule for your host, and **Check the redirect** requests a test code without following
the redirect to confirm it lands on `?via=<code>`.

| Host | Rule |
|---|---|
| Cloudflare | Rules → Redirect Rules → Wildcard pattern. Request URL `https://your-saas.com/r/*`, target URL `https://your-saas.com/?via=${1}`, status 302, Preserve query string off. The hostname must be proxied. |
| Vercel | `vercel.json`: `{ "redirects": [{ "source": "/r/:code", "destination": "/?via=:code", "permanent": false }] }` |
| Netlify | `_redirects`: `/r/:code  /?via=:code  302` |
| nginx | `location ~ ^\/r\/([A-Za-z0-9_-]+)$ { return 302 /?via=$1; }` |

The click is recorded by the snippet on the page the redirect lands on, exactly as for a
`?via=` link, so that page needs the snippet. If a rule passes extra text along with the code
(Cloudflare's wildcard also captures a query string), the snippet keeps only the code. Channel
tags (`?br_ch=`) are not carried through these links.

## Parameters for old links

New links always use `?via=`. If partners shared links with another parameter before you
moved to betterrewards (for example `?ref=alice`), add it under **Integrations → Tracking & links**.
The install snippet then carries it, and you update the snippet on your site once:

```html
<script async src="https://rewards.example.com/v1/br.js" data-params="ref"></script>
```

The snippet reads `via` first, then the listed parameters. Parameters can only be added, never
removed, so links already shared keep working; up to five.

## Add the snippet

**Integrations → Tracking & links** shows this code with your address filled in, and a test that proves the
snippet runs on your site without recording a click.

On every page of your marketing site and app where visitors can land:

```html
<script async src="https://rewards.example.com/v1/br.js"></script>
```

It is about 2.5 KB gzipped, never throws, and does nothing without `?via=` or `?betterrewards_referral=` in the URL.
It sets the cookie `betterrewards_referral` on the widest domain the browser accepts (your registrable domain,
for example `.example.com`), so `www.example.com` and `app.example.com` share it. To pin the
domain, add `data-domain="example.com"`. Client-side navigation (`pushState`) is handled.

The snippet exposes:

```js
await window.BetterRewards.ready;              // click id or null, after the landing request
window.BetterRewards.getClickId();             // "clk_…" or null
await window.BetterRewards.getReferral();      // { partner: { name }, discount, promotionCode } or null
await window.BetterRewards.getPromotionCode(); // { code, id } of the partner's discount, or null
```

## Pass the click id to Stripe

Attribution happens when Stripe tells the instance about a payment or customer that carries
the click id. No package is needed: read the cookie on your server and put it in Stripe metadata.

```ts
const referral = cookies.get("betterrewards_referral"); // set by the snippet

// Checkout: one field covers one-time payments and subscriptions, renewals included.
await stripe.checkout.sessions.create({
  mode: "subscription",
  line_items,
  success_url,
  ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
});

// Optional, at signup (long free trials, Safari's 7-day cookie limit): tag the customer once.
await stripe.customers.create({
  email,
  ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
});
```

The same metadata works on a standalone PaymentIntent. The instance also accepts the click id as
`client_reference_id`, which is what the snippet sets on Payment Links and pricing tables. Values
that are not click ids are ignored, so passing the cookie through unchecked is safe. Framework
examples: <https://betterrewards.network/docs/install-tracking>.

### Check that it works end to end

**Integrations → Tracking & links** (also in the setup wizard) runs two checks without
needing a partner:

1. **Snippet.** Open your site with the test link it gives you. The snippet reports back and
   the step turns green. No click is recorded.
2. **Checkout.** The test link also stores a test click id in the snippet's cookie. In the same
   browser, sign up or pay on your site. When Stripe sends that payment with the test click id
   (as `client_reference_id` or `betterrewards_referral` metadata), the step turns green. The payment is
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

### Showing who referred the visitor (optional)

`getReferral()` returns public facts for a banner such as "Alice gave you 20% off": the
partner's display name, the program's customer discount (`percentOff`, `duration`, `months`)
and the partner's promotion code. It returns null when the partner is no longer approved or the
program has ended. Nothing private (email, payout details) is exposed.

```ts
const referral = await window.BetterRewards.getReferral();
if (referral?.discount) {
  banner.textContent = `${referral.partner.name} gave you ${referral.discount.percentOff}% off`;
}
```

## Several domains

If visitors move from your marketing site to an app on another domain (for example
`example.com` to `app.example.io`), the cookie does not travel with them. List the other
domains under **Integrations → Tracking & links → Your other domains**; the snippet then carries
`data-outbound`:

```html
<script async src="https://rewards.example.com/v1/br.js" data-outbound="app.example.io"></script>
```

When a visitor clicks a link to one of those domains (or a subdomain of it), the snippet adds
`?betterrewards_referral=<id>` to it just before the browser follows it. On the other domain, either install
the snippet too (it stores the id in that domain's cookie) or read `betterrewards_referral` on your server
there and keep it until signup.

## Channel tags

Partners can add `br_ch=<tag>` to a link (the link builder in the portal does it), for example
`?via=ada&br_ch=youtube`. Tags are lowercase letters, digits, `-` and `_`, and appear in analytics.

## Safari and cookie lifetimes

Do not rely on long cookie lifetimes. Safari (Intelligent Tracking Prevention) caps cookies set
by JavaScript at 7 days, and shorter in some cases. Other browsers increasingly do the same.
betterrewards is designed around this:

- The cookie only has to survive from the landing page to **signup or checkout**, which usually
  happens in the same visit or within days.
- The cookie is set to last the program's **attribution window** (default 90 days, chosen when
  the program is created). Browsers that cap it (Safari: 7 days) keep it shorter.
- At signup or checkout your backend writes the click id into Stripe (above). From then on the
  customer is attributed in the database and every renewal is attributed without a cookie.
- The attribution window is checked again on the server against the click time recorded by the
  instance, not against the cookie's age, so a cookie never credits a click older than the
  window.

### First click or last click

Each program chooses what happens when a visitor clicks links from several partners:

- **Credit the latest click** (default): every new partner link replaces the stored click.
- **Credit the first click**: the stored click is kept until it expires; later partner links are
  still counted as clicks for those partners, but do not take the referral.

Short links pass the choice along (`br_days`, `br_first`) so the snippet applies it there too.

If customers often buy weeks after their first visit, tag the Stripe customer at **signup**
(the cookie is fresh then), not only at checkout.

## What is recorded per click

Partner, code, source (snippet or short link), landing URL, referrer, a bot flag, and a keyed
hash of the IP for de-duplication. Raw IPs and user agents are not stored. Bot clicks are counted
as clicks but not as visits.
