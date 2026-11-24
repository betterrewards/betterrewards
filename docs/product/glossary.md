# Glossary

The terms used in the code, the UI and the docs.

**Owner**: the person who runs the instance for their SaaS business, set from the server with
`create-owner <email>`. Can do everything, including team, settings and webhook endpoints.

**Admin**: a team member the owner adds. Manages partners, programs, commissions and payouts.

**Partner**: someone who promotes the SaaS and earns commissions: a creator, affiliate or agency.
Statuses: *pending* (applied, waiting for review), *approved* (can get new referrals),
*suspended* (no new referrals, but keeps earning on customers already referred), *rejected*.

**External id**: the owner's own identifier for a partner (for example their account id in the
SaaS). It is sent in `payout.confirmed` webhooks.

**Program**: a named set of commission terms that partners join: rate, duration, hold period,
attribution window, optional customer discount and optional eligible Stripe products. One
program is the default.

**Commission rate**: a percentage of commissionable revenue (basis points, 2000 = 20%) or a flat
amount per payment in one currency. Flat amounts never convert currencies.

**Commission duration**: which payments of a referred customer earn a commission: *first payment*
only, payments within *N months* of the first commission, or *lifetime*.

**Partner override**: per-partner rate, duration or hold period that replaces the program's
value. Fields left empty inherit the program's terms.

**Referral code**: the code in a partner's links (`?via=<code>`, `go.example.com/<code>`).

**Promotion code**: a Stripe promotion code tied to a partner, giving the customer the program's
discount. A redeemed code attributes the checkout to its partner and beats a click.

**Click**: one tracked visit through a partner's link, with an id (`clk_…`) and a timestamp
recorded by the instance. A *visit* is a click not flagged as a bot. Clicks are analytics; only
the click id carried into Stripe attributes revenue.

**Attribution window**: how long after a click a checkout can still be attributed to it
(per program, default 90 days). The referral cookie is set to last this long too.

**Attribution model**: per program, which click counts when a visitor clicks links from several
partners: the latest (default) or the first.

**Referral**: an attributed Stripe customer, linked to one partner. Created on the customer's
first attributed checkout or payment; every later payment of the customer resolves through it.

**Commissionable revenue**: the eligible line totals of a payment after discounts and minus
inclusive tax. Exclusive tax and ineligible products are not included.

**Commission entry**: one row in the append-only ledger. *Earnings* are positive; *reversals*
(from refunds and chargebacks while pending) are negative.

**Hold period**: days a new earning stays *pending* before it is *approved*. Refunds and
chargebacks during the hold period reduce or void it; after approval they do not.

**Entry states**: *pending* → *approved* → *paid*, or *void* (fully refunded or disputed while
pending, or voided by an admin).

**Payout batch**: a run that groups approved entries into one *payout* per partner and currency,
netting reversals and applying per-currency minimums.

**Mark paid**: the owner or an admin confirms a payout was paid outside betterrewards. Its
entries become paid and a signed `payout.confirmed` notification is sent.

**Outbound webhook**: a signed HTTP POST from the instance to an endpoint the owner configures.
