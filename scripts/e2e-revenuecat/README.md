# RevenueCat end-to-end run

The RevenueCat path against a real RevenueCat project and its **Test Store**, with RevenueCat's
real webhooks delivered to the instance. Two tasks, like the App Store and Google Play runs:

- `TASK=check` (a few minutes): steps 1–4 below, the first purchases through real webhooks.
- `TASK=lifecycle` (the default, about 35 minutes): every step below, waiting on Test Store's
  renewals and expiry and on Web Billing's trials. Only this task records a replay fixture.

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

Test Store has no free trials, refunds or cancellations, so those run on RevenueCat **Web
Billing** in sandbox, while Test Store renews (skipped without `REVENUECAT_WEB_PURCHASE_LINK`):

7. Three buyers, attributed like the others, buy a product with a free trial through the
   sandbox Web Purchase Link with a Stripe test card. `INITIAL_PURCHASE` ($0, `TRIAL`)
   attributes each of them and earns nothing.
8. A trial cancelled through API v2 is never charged: `EXPIRATION` ends it with no `RENEWAL`
   and no commission.
9. The other two trials convert after 5 minutes: the first paid `RENEWAL` earns.
10. A refund through API v2 before approval (`CANCELLATION`, `CUSTOMER_SUPPORT`) voids that
    payment's commission.
11. Under a program with no hold the commission is approved within a minute; a refund after
    that leaves it approved (decision Q4).

### Web Billing setup (once)

In the RevenueCat project:

1. Connect the Stripe **test** account under Web Billing, and add a **Web Billing** app.
2. Create a monthly product with a **free trial** (any length: sandbox shortens it to 5
   minutes), attach it to an entitlement, and put it alone in an offering.
3. Create a **Web Purchase Link** for that offering and copy its **sandbox** URL (without an
   App User ID) into the `REVENUECAT_WEB_PURCHASE_LINK` secret.
4. Give the v2 secret key **Customer information: Read & Write** (customers and
   subscriptions), so the run can cancel and refund through API v2.

## Run

```sh
REVENUECAT_TEST_PUBLIC_API_KEY=test_… REVENUECAT_V2_SECRET_KEY=sk_… REVENUECAT_PROJECT_ID=proj… \
REVENUECAT_WEB_PURCHASE_LINK=https://pay.rev.cat/sandbox/… \
PLAYWRIGHT_DIR=<dir with node_modules/playwright-core> CHROMIUM=<chrome binary> \
  scripts/e2e-revenuecat/ci.sh
# TASK=check stops after the first purchases; SKIP_BUILD=1 reuses the image; KEEP=1 leaves the
# stack running.
```

The v2 secret key needs **Project configuration → Integrations: Read & Write**. With
**Customer information → Customers: Read & Write** the run also deletes its Test Store
customers. A lifecycle run takes about 30 minutes, most of it waiting for Test Store's renewals;
a check run takes a few minutes.

## CI

`.github/workflows/e2e-revenuecat.yml` runs `check` on pushes to `main` that change RevenueCat's
own code (the plugin, `revenuecat-*.ts`, the webhook route, this script), and `lifecycle` weekly
on schedule and on demand (a manual run can pick `check`). Shared billing and attribution code is
covered on every CI run by the recorded RevenueCat replay
(`apps/app/test/fixtures/recorded/revenuecat.json.gz`). It needs the
`REVENUECAT_TEST_PUBLIC_API_KEY`, `REVENUECAT_V2_SECRET_KEY` and `REVENUECAT_PROJECT_ID` secrets,
plus the optional `REVENUECAT_WEB_PURCHASE_LINK`.
