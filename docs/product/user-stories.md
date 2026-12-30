# User stories

The stories of the two roles of a self-hosted instance. Marketplace and platform-admin stories
(product verification, partner eligibility review, settlement collection, platform fees,
payment default, discovery) belong to the hosted network and are not listed.

Each story names the test that covers it. Paths are relative to the repository root.

## Owner and admins

### Setup

- **O1.** As the owner, I run `create-owner <email>` once after deploying, then sign in with
  that email and get full access; anyone else who signs up is a partner account, never an admin.
  *(`apps/app/test/db/owner.test.ts`)*
- **O2.** As the owner, I connect my own Stripe account with a restricted key and a webhook
  endpoint, and see which permissions are granted. *(Integrations → Stripe; [stripe-setup](../guides/stripe-setup.md))*
- **O3.** As the owner, I import my Stripe products so a program can pay only on some of them.
  *(`calculateCommissionableRevenue`, `packages/core/test/rules.test.ts`)*
- **O4.** As the owner, I add admins to my team and remove them.

### Programs

- **O5.** As an admin, I create a program with a percentage or flat commission, a duration
  (first payment, N months, lifetime), a hold period and an attribution window.
  *(`packages/core/test/rules.test.ts`, `duration.test.ts`)*
- **O6.** As an admin, I offer the audience a discount (a percentage for the first 1 to 12
  months); the instance creates the Stripe coupon, limited to the program's products, and the
  discount terms and products cannot change afterwards (Stripe coupons are immutable).
  *(`e2e/sandbox/stripe.spec.ts`, `store-offers.test.ts`)*
- **O7.** As an admin, I change commission terms later; they apply to later payments and never
  rewrite existing commissions. *(ledger immutability, `apps/app/test/db/schema.test.ts`)*
- **O7a.** As an admin, I archive a program or give it an end date. It then takes no new
  attribution, clicks or applications, its short links show an ended page, its Stripe codes are
  turned off, its approved partners are emailed and it leaves the directory; customers already
  referred keep earning. It takes no new members until it is restored, and restoring turns its
  codes back on, including codes mapped from Stripe.
  *(`apps/app/test/integration/program-rules.test.ts`, `e2e/sandbox/stripe.spec.ts`)*

### Partners

- **O8.** As an admin, I approve, reject or suspend partner applications. Suspending stops new
  attribution and deactivates the partner's promotion code; customers they already referred
  keep earning. *(`packages/core/test/attribution.test.ts`)*
- **O8a.** A direct applicant I reject gets an email. *(`program-rules.test.ts`)*
- **O8b.** Before approving, I see the code the applicant asked for.
- **O9.** As an admin, I add a partner by email with an external id; they can sign in later with
  that email.
- **O10.** As an admin, I give one partner different terms (override). *(`resolveCommissionRule`)*
- **O11.** As an admin, I add codes for a partner or map a promotion code I created in Stripe.

### Revenue and commissions

- **O12.** When a referred customer pays, a pending commission is created from the eligible,
  net-of-tax revenue. *(`apps/app/test/integration/acceptance.test.ts` step 3; `rules.test.ts`)*
- **O13.** A redeemed partner promotion code wins over a click from another partner.
  *(`attribution.test.ts`)*
- **O14.** A click outside the attribution window, a forged or unknown click id, or a click for a
  partner who cannot take referrals does not attribute. *(`attribution.test.ts`)*
- **O15.** Replaying the same Stripe event never creates a second commission; a bad signature
  is rejected. *(`acceptance.test.ts` step 3 and signature test)*
- **O16.** Renewals of a referred customer are attributed without cookies, within the program's
  duration. *(`acceptance.test.ts` step 5b; `duration.test.ts`)*
- **O17.** A refund or dispute during the hold period appends a negative reversal for the refunded
  share (Stripe refunds/disputes and Apple refunds reverse rather than void so failed refunds, won
  disputes or Apple `REFUND_REVERSED` can restore the commission; other stores void when fully
  refunded); a second partial refund only adds the difference.
  *(`packages/core/test/ledger.test.ts`, `acceptance.test.ts` step 5b, `apps/app/test/recorded`)*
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
- **O23a.** As the owner, I connect PayPal Payouts or Wise and pay a batch in one click from my
  own account; payouts are Submitted, then Paid or Failed when PayPal or Wise confirms, and a
  retry never pays twice. Partners only see the payout methods my channels can pay.
  *(`payout-providers.test.ts`)*
- **O24.** As the owner, my own system receives a signed `payout.confirmed` when a payout is
  marked paid, keyed by the partner's external id, retried until it answers 2xx.
  *(`apps/app/test/integration/worker-jobs.test.ts`)*

### Insight

- **O25.** As an admin, I see clicks, visits, top referrers, new customers, balances and the
  Stripe event log, with what processing decided for each event.
- **O26.** As an admin, I filter analytics by time range and program, and compare partners and
  traffic sources. *(`program-rules.test.ts`)*
- **O27.** As an admin, I list conversions with the products sold and the commission on each.
  *(`e2e/sandbox/stripe.spec.ts`)*
- **O28.** As an admin, I read and filter the audit log.
- **O29.** As a new owner, I follow a get-started checklist built from the real state.
- **O30.** As an owner, I install the snippet from the admin and prove it runs on my site.
  *(`network` role E2E, with a real page)*
- **O31.** As an owner, I set my product's name, logo, about text, partner agreement, display
  currency (converted in reports at daily ECB rates), minimum and payout day; partners see them.
  *(`journeys.test.ts`, `packages/core/test/fx.test.ts`)*
- **O31a.** Once I name my product, partners see it instead of betterrewards: the public directory
  (`/`), join pages (`/join/$slug`), sign-in page, portal, tab title and icon, and every email (sent
  under my product's name, with my logo).
  *(`email.test.ts`, `payees-notifications.test.ts`, `public-pages.test.ts`, `seo.test.ts`)*
- **O32.** A partner buying through their own link or code earns nothing. *(`journeys.test.ts`,
  `e2e/sandbox/stripe.spec.ts`)*
- **O33.** I invite people by email, and reject applicants with a reason. *(`journeys.test.ts`)*
- **O34.** Before paying, I see who is ready and who is held back; partners with no payout method
  stay out and are told. I mark a whole batch paid. *(`journeys.test.ts`, `e2e/sandbox/stripe.spec.ts`)*

### Mobile apps

- **O35.** As the owner, I connect the App Store (one App Store Connect key, uploaded as the
  .p8 file Apple gave me), Google Play (a service account a Cloud Shell script creates) or
  RevenueCat (one webhook), and test with sandbox purchases that never create live commissions.
  *(`app-store.test.ts`, `app-store-setup.test.ts`, `google-play.test.ts`, `store-setup.test.ts`,
  `revenuecat.test.ts`)*
- **O36.** My app reports a StoreKit 2 `transactionId` or Play `purchaseToken` to
  `POST /api/track/conversion`; the instance verifies it with Apple or Google, never trusting the
  amount from the device, and books the commission. *(`app-store.test.ts`, `google-play.test.ts`)*
- **O37.** Renewals, refunds and expirations are reconciled every 12 hours without changing my
  own store notification setup. *(`app-store.test.ts`, `google-play.test.ts`)*
- **O38.** A user who types a partner code in the app, or pastes the partner's link
  (`POST /api/track/attribution`), is attributed without counting as a link click.
  *(`google-play.test.ts`, `entered-code.test.ts`)*
- **O39.** If my app already uses its own user id as `appAccountToken` / `obfuscatedAccountId`, I
  report it as `userId`; it is checked against the store's signed data before it is
  bound. *(`app-store.test.ts`, `google-play.test.ts`)*
- **O40.** Referred users see the program's referral SKU or Play offer on the paywall
  (`mobileOffers`, per product). *(`app-store.test.ts`, `store-offers.test.ts`)*
- **O41.** As an admin, I import my App Store subscriptions (App Store Connect Team key) and
  Google Play base plans, with their billing periods, and pick which ones a program pays on.
  Purchases of other products of that store earn nothing. *(`store-offers.test.ts`)*
- **O42.** The program's discount is set up in the stores for me: a developer-determined offer
  on each picked Play base plan, and introductory offers on the referral product of each picked
  App Store subscription, each in the product's own billing period (a yearly plan gets its first
  year). Offers I made myself are left alone, and I can turn the Play offer off for a base plan
  that should only earn commissions. *(`store-offers.test.ts`, `program-products.test.tsx`)*
  Where I already sell a cheaper product, in either store, I pick it instead: nothing is created,
  and referred users are sold that one. *(`store-offers.test.ts`, `program-products.test.tsx`)*
- **O43.** When I change the discount, drop a product or close the program, the store offers
  follow; I see each one's state and can sync again. *(`store-offers.test.ts`)*
- **O44.** Before saving, I see what customers will pay for each picked product, on every
  store. *(`referral-discount.test.ts`)*

## Partners

- **P1.** As a creator, I browse the public program directory (`/`), estimate my earnings, open a
  program's join page (`/join/$slug`), sign in inline with my email or Google, and apply.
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
- **P8.** As an approved partner, I find this product's other open programs in the portal and
  apply. Each application is reviewed unless the program approves automatically.
- **P9.** When I apply, I can pick my own code and see at once whether it is free.
  *(`program-rules.test.ts`)*
- **P10.** I see my analytics by time range, program and traffic source.
- **P11.** A get-started checklist shows what to do next.
- **P12.** When a program ends, I get an email, the portal tells me and hides its links, and I
  keep earning on customers I already referred.
- **P13.** I build links to any page, tag them by channel, and get a QR code.
- **P14.** I get an email for a first sale and when commissions become payable.
- **P15.** I see my balance, the minimum and the next payout date, and a statement for each payout.
- **P16.** I can rename myself, download my data, leave a program and delete my account.
  *(`journeys.test.ts`)*
