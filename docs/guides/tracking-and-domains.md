# Tracking and domains

All tracking is first-party: on your SaaS's own domain, and optionally on a short-link domain
you own. No third-party cookies.

## Hostnames

| Hostname | Example | Serves |
|---|---|---|
| The app (`APP_URL`) | `https://rewards.example.com` | admin UI, partner portal, API, webhook, `/v1/br.js` |
| Short links (optional) | `go.example.com` | short links `https://go.example.com/<code>` |

Both hostnames point at the same app container; it routes by the `Host` header. With the
bundled Caddy (`docker compose --profile https`), list both in `CADDY_SITES` and set
`TRUST_PROXY=true` so client IPs (rate limits, click de-duplication) come from
`X-Forwarded-For`. Only set `TRUST_PROXY` behind a proxy you run.

### The short-link domain

Save it under **Integrations → Tracking & links → Short-link domain**. Use a subdomain that serves
nothing else: every path on it is a partner's code. Then point it at the same server as the app,
with its own HTTPS certificate, and click **Check the domain**. Your browser reads
`https://go.example.com/_br/check` and compares the answer with this instance's own. Partners get
links on the domain only after that check, so nobody shares a link that leads nowhere.

`TRACKING_DOMAIN` sets the domain in the environment instead. It takes effect without a check, wins
over the saved one, and makes the field in the console read-only.

## Link forms

Every approved partner gets a referral code, for example `adaexample`. Codes are case-insensitive.

1. **`?via=` on your site**: `https://your-saas.com/?via=adaexample` (any page). The snippet
   reports the click and stores the click id.
2. **Short link** (needs a [short-link domain](#the-short-link-domain)): `https://go.example.com/adaexample` records the click
   and redirects to the program's landing page with `?via=adaexample&betterrewards_referral=clk_…`. The snippet
   only stores the id.

3. **Custom short link on your own site** (optional): `https://your-saas.com/r/adaexample`. You
   add one redirect rule on your site that sends `/r/<code>` to `/?via=<code>`; the instance does
   not serve it. See [Custom short links](#custom-short-links).

Partners are given the short link to share when there is one, and the `?via=` link otherwise or when
they point it at a specific page. All forms keep working. The short-link domain comes before a custom
short link.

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

It is about 3 KB gzipped, never throws, and does nothing without `?via=` or `?betterrewards_referral=` in the URL.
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

## Mobile apps

Links on the [short-link domain](#the-short-link-domain) also work for your iOS and Android app. Under
**Integrations → Tracking & links → Mobile app links**, enter:

| Field | Where to find it | Used for |
|---|---|---|
| Team ID | Apple Developer → Membership details | Universal Links |
| Bundle ID | Xcode (filled in from the App Store connection) | Universal Links |
| App Store ID | The number in `apps.apple.com/app/id1234567890` | The iPhone page |
| Package name | Filled in from the Google Play connection | Google Play, App Links |
| SHA-256 certificate fingerprints | Play Console → App integrity → App signing (the app signing key and the upload key) | App Links |
| App URL scheme (optional) | Your app's own scheme, e.g. `acme` | "Open the app" on the iPhone page |

None of these is secret. The instance then serves, on the short-link domain only:

- `/.well-known/apple-app-site-association`: every `/<code>` opens the app; the bare domain and
  `/.well-known/*` do not.
- `/.well-known/assetlinks.json`: verifies the Android package with its signing certificates.

Both are JSON with no redirect, and return 404 until the fields they need are saved. iOS and
Android download them when the app is installed, so changes reach phones that install or update
the app afterwards. In the app, add the domain to Associated Domains (`applinks:go.example.com`)
and an `android:autoVerify` intent filter for `https://go.example.com`; with Expo, set the
plugin's `trackingDomain` instead.

Every short-link request records the click first, then sends the visitor on:

| Visitor | Destination |
|---|---|
| Phone with the app | Never reaches the instance: the phone opens the app, and the SDK records the click |
| Android phone | The app link page with a Google Play button. The button is `intent://go.example.com/<code>?…` with `browser_fallback_url` to Google Play: the app opens if installed, otherwise Play, with `via`, `betterrewards_referral`, `br_days` (and `br_first`) in `&referrer=` for the Play Install Referrer. In Android WebViews (in-app browsers) the button goes to Play directly |
| iPhone | The app link page with an App Store button, which also copies the partner's link |
| Computer, iPad on iPadOS (it reports a Mac), bots | The program's landing page, as before |

Each platform is routed only once its store is known (App Store ID for iPhones, package name for
Android); before that, phones get the landing page. A program can turn routing off with **Send
phone visitors to the app** under **Programs → Edit**, for example when it only sells on the web.

### The app link page

The page shows, in English or Chinese following the browser:

- who invited the visitor (the partner's display name);
- the app as the App Store shows it: icon, name, developer, category, rating (iPhone only) and
  screenshots;
- a coupon with the program's customer discount (for example "20% off your first 3 months") and
  the partner's code with a Copy button;
- the official "Download on the App Store" or "Get it on Google Play" badge, as a full-width
  button;
- "Already installed? Open Acme" (`<scheme>://betterrewards?…`, when an app URL scheme is set),
  and the website.

The discount is the program's (**Programs → Customer discount**), in the visitor's language, and
only where this phone's store gives it:

- the instance made the store offer for products the program picked, and it is live. It is worded
  per billing period: "20% off: first 3 months monthly, first year yearly" / "8 折：月付前 3 个月，
  年付首年" (see [Products and store offers](products-and-store-offers.md));
- or referred customers buy a product that already costs less, picked under the program's
  products; it is worded the same way;
- or you set up the offer yourself and entered it under **Mobile offers**: "20% off your first 3
  months" / "前 3 个月 8 折".

Otherwise the page shows the code alone, as for a program without a discount. Programs can have a
discount without Stripe: it then stays editable; with Stripe it is a Stripe coupon, fixed once the
program is created.

The app itself (icon, name, developer, category, rating, screenshots) is the App Store listing,
read by App Store ID from the app's public App Store page, or, where that cannot be read, from the
public iTunes Search API (its screenshots can be older), with no credentials: when you save
Mobile app links, every day (`STORE_INFO_SYNC_CRON`, default `0 6 * * *`), and with
**Refresh from the stores**. Android pages show the same listing without the App Store's rating: Google
Play has no public listing API, and an app built with Expo looks the same on both. Without an App
Store ID, both pages show the business name and logo.

The badges are Apple's and Google's official artwork, served by the instance from
`/_br/badges/` on the short-link domain; only their thin outer outline is removed so the button's
own border frames them.

The page is the only path on iPhones that needs the user's help: the App Store does not pass
anything to a newly installed app. The App Store button therefore copies the partner's link, and
the Expo SDK's `applyCopiedLink` (0.4.0 and later) picks it up when the app first opens its paywall:
iOS asks the user to allow the paste, once, and only when a web address was copied. An address that
is not on your short-link domain is dropped on the phone. Users who do not allow it, and apps
without the SDK, enter the code from the page; the code field also takes the link. The instance
does not match installs to clicks by IP address or device characteristics.

A custom short link on your own site (above) is a redirect rule this instance never sees, so it
cannot route phones or serve these files; apps need the short-link domain. Your own redirect may also
drop advertising parameters (`gclid` and friends) from the visit before the recorded click, so the
paid-search risk hint ([Risk hints](risk-hints.md)) cannot see clicks that arrived that way; on
`TRACKING_DOMAIN` the recognised parameters are kept with the recorded click (the redirect itself
is unchanged).

## Channel tags

Partners can add `br_ch=<tag>` to a link (the link builder in the portal does it), for example
`?via=ada&br_ch=youtube`. Tags are lowercase letters, digits, `-` and `_`, and appear in analytics.

## Partner materials

Under **Programs → Materials** you can give a program's partners ready-to-post
material, in three kinds (50 per program at most):

- **Text** — a caption or post to copy as-is. Write `{link}` where the partner's own
  link belongs and `{code}` where their referral code belongs; both are replaced for
  each partner when they copy it (`{link}` is their short link when you have one set
  up, otherwise their `?via=` link). Text without `{link}` is copied exactly as
  written — the form reminds you, but lets you save it. The form previews the text
  with an example partner's link and code.
- **Link** — a page on your own site (the same site as the program's landing page,
  or a subdomain of it; https, unless the landing page itself is http). Partners
  get that page with their own `?via=` added; any query string and `#part` you add
  stay. A `via` already in the address is removed when you save. A page on another
  site is refused, because clicks there would not be recorded. If you later move
  the program's landing page to another site, such links stop showing to partners
  (the admin page says so) until you point them at the new site or delete them.
- **Image** — PNG, JPEG or WebP, 2 MB at most. Partners see a preview and a
  download button. SVG is not accepted. Replacing the file in the edit form swaps
  the image for one with new content.

Partners find the program's notes (Programs → Edit → Notes for partners: talking
points and rules) first on their links page, then the materials: text with their
link and code filled in and a copy button, links with their `?via=` added, and
images to download. Only approved members of the program see materials, and an
image is served only to staff and to that program's approved (or suspended —
suspended partners keep their portal and links) members: anyone else gets a 404.

Deleting a material stops partners seeing it from then on; anything already copied
and posted elsewhere, of course, stays where it was posted.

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

Partner, code, source (snippet or short link), landing URL, referrer, the partner's channel tag,
the country (when a trusted proxy reports it) and a bot flag. IP addresses and user agents are not
stored, not even hashed. Bot clicks are counted as clicks but not as visits.
