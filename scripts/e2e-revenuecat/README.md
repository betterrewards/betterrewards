# RevenueCat end-to-end run

The RevenueCat path against a real RevenueCat project and its **Test Store**, with RevenueCat's
real webhooks delivered to the instance:

1. The owner creates a 30% lifetime program with a 30-day hold and adds a partner.
2. The run creates a webhook integration through RevenueCat API v2, pointing at the instance
   through a Cloudflare quick tunnel, and removes it at the end.
3. Attribution both ways a mobile app uses: a `?via=` link click, and a code typed into a
   "Have a code?" field (`POST /api/track/attribution`, recorded as a code, outside the link
   click funnel). Each is written to a Test Store subscriber as `betterrewards_referral`, as
   `@betterrewards/expo` does.
4. Test Store purchases send `INITIAL_PURCHASE`: each buyer is attributed to the partner and
   earns a pending 30% commission.
5. Test Store renews monthly subscriptions every 5 minutes: each `RENEWAL` earns again.
6. After a few renewals Test Store expires the subscription: `EXPIRATION` ends the referral.
   Test Store delivers the last `RENEWAL` after the `EXPIRATION`; it still earns, but does not
   reopen the subscription. Each buyer ends with one commission per paid period.

Test Store has no refund or cancellation on demand (RevenueCat's refund and cancel endpoints
cover Web Billing and Play Store only), so a refund (`CANCELLATION`) is covered by
`apps/app/test/e2e/revenuecat.test.ts`.

## Run

```sh
REVENUECAT_TEST_PUBLIC_API_KEY=test_… REVENUECAT_V2_SECRET_KEY=sk_… REVENUECAT_PROJECT_ID=proj… \
PLAYWRIGHT_DIR=<dir with node_modules/playwright-core> CHROMIUM=<chrome binary> \
  scripts/e2e-revenuecat/ci.sh
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running.
```

The v2 secret key needs **Project configuration → Integrations: Read & Write**. With
**Customer information → Customers: Read & Write** the run also deletes its Test Store
customers. A run takes about 30 minutes, most of it waiting for Test Store's renewals.

## CI

`.github/workflows/e2e-revenuecat.yml` runs it on demand, weekly on schedule and on pushes to
`main` that touch RevenueCat or attribution code, with the `REVENUECAT_TEST_PUBLIC_API_KEY`,
`REVENUECAT_V2_SECRET_KEY` and `REVENUECAT_PROJECT_ID` secrets.
