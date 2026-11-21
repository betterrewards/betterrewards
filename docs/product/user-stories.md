# User stories

Derived from the predecessor's test suite (its numbered story document was not available),
mapped to the two roles of a self-hosted instance. Marketplace and platform-admin stories
(product verification, partner eligibility review, settlement collection, platform fees,
payment default, discovery) belong to the hosted network and are not listed.

Each story names the test that covers it. Paths are relative to the repository root.

## Owner and admins

### Setup

- **O1.** As the owner, I run `create-owner <email>` once after deploying, then sign in with
  that email and get full access; anyone else who signs up is a partner account, never an admin.
  *(`apps/app/test/db/owner.test.ts`)*
- **O2.** As the owner, I connect my own Stripe account with a restricted key and a webhook
  endpoint, and see which permissions are granted. *(Admin → Stripe; [stripe-setup](../guides/stripe-setup.md))*
- **O3.** As the owner, I import my Stripe products so a program can pay only on some of them.
  *(`calculateCommissionableRevenue`, `packages/core/test/rules.test.ts`)*
- **O4.** As the owner, I add admins to my team and remove them.

### Programs

- **O5.** As an admin, I create a program with a percentage or flat commission, a duration
  (first payment, N months, lifetime), a hold period and an attribution window.
  *(`packages/core/test/rules.test.ts`, `duration.test.ts`)*
- **O6.** As an admin, I offer the audience a discount; the instance creates the Stripe coupon,
  and the discount terms cannot change afterwards (Stripe coupons are immutable).
- **O7.** As an admin, I change commission terms later; they apply to later payments and never
  rewrite existing commissions. *(ledger immutability, `apps/app/test/db/schema.test.ts`)*

### Partners

- **O8.** As an admin, I approve, reject or suspend partner applications. Suspending stops new
  attribution and deactivates the partner's promotion code; customers they already referred
  keep earning. *(`packages/core/test/attribution.test.ts`)*
- **O9.** As an admin, I add a partner by email with an external id; they can sign in later with
  that email.
- **O10.** As an admin, I give one partner different terms (override). *(`resolveCommissionRule`)*
- **O11.** As an admin, I add codes for a partner or map a promotion code I created in Stripe.

### Revenue and commissions

- **O12.** When a referred customer pays, a pending commission is created from the eligible,
  net-of-tax revenue. *(`apps/app/test/e2e/acceptance.test.ts` step 3; `rules.test.ts`)*
- **O13.** A redeemed partner promotion code wins over a click from another partner.
  *(`attribution.test.ts`)*
- **O14.** A click outside the attribution window, a forged or unknown click id, or a click for a
  partner who cannot take referrals does not attribute. *(`attribution.test.ts`)*
- **O15.** Replaying the same Stripe event never creates a second commission; a bad signature
  is rejected. *(`acceptance.test.ts` step 3 and signature test)*
- **O16.** Renewals of a referred customer are attributed without cookies, within the program's
  duration. *(`acceptance.test.ts` step 5b; `duration.test.ts`)*
- **O17.** A full refund during the hold period voids the commission; a partial refund reverses
  the refunded share; a second partial refund only adds the difference.
  *(`packages/core/test/ledger.test.ts`, `acceptance.test.ts` step 5b)*
- **O18.** After the hold period, refunds do not change the commission. *(`acceptance.test.ts` step 5a)*
- **O19.** A refund that arrives before its payment is retried until the payment is recorded.
  *(`acceptance.test.ts`, out-of-order refund)*
- **O20.** Commissions are approved automatically when the hold period ends.
  *(`acceptance.test.ts` step 4; `worker-jobs.test.ts`)*
- **O21.** As an admin, I void an approved commission in an exceptional case (fraud), with a reason.

### Payouts

- **O22.** As an admin, I create a payout batch: one payout per partner and currency, reversals
  netted, small balances carried over. *(`packages/core/test/payouts.test.ts`, `acceptance.test.ts` step 6)*
- **O23.** As an admin, I export the batch as CSV, pay partners myself, and mark payouts paid.
  *(`acceptance.test.ts` steps 6 and 7)*
- **O24.** As the owner, my own system receives a signed `payout.confirmed` when a payout is
  marked paid, keyed by the partner's external id, retried until it answers 2xx.
  *(`apps/app/test/e2e/worker-jobs.test.ts`)*

### Insight

- **O25.** As an admin, I see clicks, visits, top referrers, new customers, balances and the
  Stripe event log, with what processing decided for each event.

## Partners

- **P1.** As a creator, I open the program's join page, sign in with my email, and apply.
- **P2.** As an approved partner, I copy my referral link, my short link and my discount code
  from the portal.
- **P3.** When someone opens my link, the click is recorded and attributed to me if they pay
  within the window. *(`acceptance.test.ts` steps 1 to 3)*
- **P4.** I see my clicks, referred customers, and earnings by state (pending, approved, paid),
  and my commission terms including the hold period.
- **P5.** I see each commission and reversal, and my payout history.
- **P6.** If I am suspended, I keep earning on customers I already referred.
  *(`canEarnFromExistingReferral`)*
- **P7.** I use the portal in English or Chinese.
