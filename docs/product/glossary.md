# Glossary

The terms used in the code, the UI and the docs.

**Instance**: one running betterrewards for one business, with its own address, owner, programs
and `AUTH_SECRET`.

**Standalone**: an instance with a database of its own, the default. Every self-hosted instance
is one unless its host sets `TENANT_ID`.

**Shared database**: one database that serves many instances, as a host for many businesses runs
it. Row-level security keeps them apart.

**Tenant**: one business's data in a database. Each instance serves one tenant; a standalone
instance's is `default`, the only one there.

**Host**: whoever runs instances for other businesses. Domains, sign-up, plans and suspension are
the host's, outside this app.

**Owner**: the person in charge of the instance for their SaaS business, set from the server with
`create-owner <email>`, or by signing in first with the address in `OWNER_EMAIL`. Can do
everything, including team, settings and webhook endpoints.

**Admin**: a team member the owner adds. Manages partners, programs, commissions and payouts.

**Partner**: someone who promotes the SaaS and earns commissions: a creator, affiliate or agency.
Statuses: *pending* (applied, waiting for review), *approved* (can get new referrals),
*suspended* (no new referrals, but keeps earning on customers already referred), *rejected*.

**External id**: the owner's own identifier for a partner (for example their account id in the
SaaS). It is sent in `payout.confirmed` webhooks.

**Program**: a named set of commission terms that partners join: rate, duration, hold period,
attribution window, optional customer discount and optional eligible products (Stripe, App
Store, Google Play). One program is the default.

**Customer discount**: a percentage off for the first 1 to 12 months, applied per billing
period: a yearly plan gets its first year. Separate from the commission duration.

**Store product**: an App Store subscription or a Google Play base plan, imported with its billing
period so a program can pay on it and discount it.

**Referral product**: a separate store product that referred customers buy instead of the one it
stands in for. Either an App Store subscription at the same price whose introductory offer carries
the program's discount, or, in both stores, a product the owner already sells at a lower price.

**Store offer**: what the instance creates in a store for a program's product: a Google Play
developer-determined offer, or App Store introductory offers on the referral product.

**Commission rate**: a percentage of commissionable revenue (basis points, 2000 = 20%) or a flat
amount per payment in one currency. Flat amounts never convert currencies.

**Commission duration**: which payments of a referred customer earn a commission: *first payment*
only, payments within *N months* of the first commission, or *lifetime*.

**Partner override**: per-partner rate, duration or hold period that replaces the value below
it. Fields left empty inherit the group's terms, or the program's when the partner is in no
group.

**Partner group**: a named set of partners in one program sharing one layer of commission
terms — rate, duration or hold period, any of which may be left empty to inherit the
program's. Terms layer partner → group → program, field by field (a rate is replaced whole;
0% and 0 hold days are real values). One partner belongs to at most one group, only in their
own program. The group name is the owner's label only: partners never see a group or its
name. Changing a group's terms, or moving a partner, affects later payments only.

**Referral code**: the code in a partner's links (`?via=<code>`, `go.example.com/<code>`).

**Promotion code**: a discount code at the web payment provider (Stripe, Paddle, Polar, Creem,
Dodo Payments or Waffo Pancake), tied to a partner and giving the customer the program's discount. A redeemed code
attributes the checkout to its partner and beats a click.

**Click**: one tracked visit through a partner's link, with an id (`clk_…`) and a timestamp
recorded by the instance. A *visit* is a click not flagged as a bot. Clicks are analytics; only
the click id carried into a checkout or a store purchase attributes revenue.

**Attribution id**: the same `clk_…` id, also issued when someone enters a partner's code or link in an app
(`POST /api/track/attribution`, source *code*); code entries are not counted as link clicks. On the
web it lives in the `betterrewards_referral` cookie and in the checkout metadata key of the same
name.

**Attribution window**: how long after a click a checkout can still be attributed to it
(per program, default 90 days). The referral cookie is set to last this long too.

**Attribution model**: per program, which click counts when a visitor clicks links from several
partners: the latest (default) or the first.

**Referral**: an attributed customer (a customer at Stripe, Paddle, Polar, Creem, Dodo Payments
or Waffo Pancake, an App Store original transaction, a Google Play purchase or a RevenueCat app user), linked to one
partner. Created on the customer's first attributed checkout or payment; every later payment of the
customer resolves through it.

**Commissionable revenue**: what the customer paid, without tax and with the store's fee still
in, so a rate means the same on every platform. For Stripe, the eligible line totals of a
payment after discounts and credits (a proration's unused time counts against the charge) and
minus inclusive tax; exclusive tax and ineligible products are not included. For Google Play,
the order total minus the tax Google reports for it; for RevenueCat, the price minus its
estimated tax share. Apple reports no tax, so App Store commissions are on the price, which
includes tax in storefronts whose prices do. App Store and Google Play fees are never deducted.

**Commission entry**: one row in the append-only ledger. *Earnings* are positive; *reversals*
(from refunds and chargebacks while pending) are negative. A chargeback or a Stripe refund always
reverses rather than voids, so a dispute the merchant wins, or a refund that fails, can void its
reversal and restore the commission.

**Hold period**: days a new earning stays *pending* before it is *approved*. Refunds and
chargebacks during the hold period reduce or void it; after approval they do not.

**Entry states**: *pending* → *approved* → *paid*, or *void* (fully refunded through a store
while pending, voided by an admin, or a reversal undone by a won dispute or a failed refund).

**Commission currency**: the currency the customer paid in (a flat rate: the rate's currency).
Entries, refunds and payouts keep it; PayPal or Wise converts when a partner is paid.

**Display currency**: the one currency the owner picks in Settings for reports and totals. Totals
are converted at the European Central Bank's latest daily rates; amounts in a currency it does
not publish are listed apart. Until one is picked, totals use the most common commission
currency and list the others apart; a note says so once there is a second one. It never changes what a partner earns or is paid.

**Payout batch**: a run that groups approved entries into one *payout* per partner and currency,
netting reversals and applying per-currency minimums.

**Mark paid**: the owner or an admin confirms a payout was paid outside betterrewards. Its
entries become paid and a signed `payout.confirmed` notification is sent.

**Payout channel**: PayPal Payouts or Wise, connected with the owner's own credentials. The owner
pays a batch in one click; payouts are *submitted*, then *paid* or *failed* when the provider
confirms. Manual payouts are always available.

**Billing provider**: where payments come from: Stripe, Paddle, Polar, Creem, Dodo Payments or
Waffo Pancake (web), the App Store (StoreKit 2), Google Play Billing or RevenueCat. Each reports which platforms it
covers (web, iOS, Android).

**Conversion report**: an app's `POST /api/track/conversion` with a StoreKit 2 `transactionId`
or a Play `purchaseToken`. The instance verifies it with Apple or Google before booking anything.

**Account token**: the field that carries the attribution id through a store purchase: StoreKit's
`appAccountToken` (the click id as a UUID) or Play Billing's `obfuscatedAccountId`. An app that
uses it for its own user id reports that id as `userId` instead.

**Mobile offers**: a program's referral SKU (App Store, typically with a Pay Up Front
Introductory Offer) and Play offer id, returned to the paywall for referred users.

**Outbound webhook**: a signed HTTP POST from the instance to an endpoint the owner configures.
