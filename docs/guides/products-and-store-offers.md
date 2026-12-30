# Products and customer discounts across Stripe, the App Store and Google Play

A program pays partners on the products you pick, and can give referred customers a discount.
The instance imports your catalog from every connected store and sets the discount up in each of
them, so a referred customer gets the same offer on the web, on iPhone and on Android.

## 1. The rule: one percentage, for the first N months

A program's customer discount is a percentage off for the first **N months**, where N is 1 to
12 (1 means the first payment only). Commissions are separate: they can run for the first
payment, N months or a customer's lifetime.

Each store applies the discount per billing period. A period that starts within the first N
months is discounted:

| Billing period | N = 1 | N = 3 | N = 12 |
|---|---|---|---|
| Monthly | first month | first 3 months | first 12 months |
| Quarterly | first quarter | first quarter | first 4 quarters |
| Yearly | first year | first year | first year |
| One-time (Stripe) | the payment | the payment | the payment |

This is how Stripe treats a `repeating` coupon on its own, so one coupon covers monthly and
yearly prices. The App Store and Google Play get the same terms per product, in the product's
own billing period. A yearly plan cannot be discounted "for 3 months" in either store; it gets
its first year.

## 2. Import the catalog

| Store | What is imported | What it needs |
|---|---|---|
| Stripe | Products and prices (amount, billing period) | Products and Prices: Read ([Stripe setup](stripe-setup.md)) |
| App Store | Auto-renewable subscriptions, their group, billing period and US price | An **App Store Connect API Team key** with the App Manager role ([Connect the App Store](connect-app-store.md)) |
| Google Play | Each subscription's base plans, their billing period, regions and US price | The Play service account ([Connect Google Play](connect-google-play.md)) |

The catalog is imported when you save a store connection, and again with **Import App Store and
Google Play products** in the program form. A product that disappears from the store stays
(programs may point at it) but is marked inactive.

The App Store connection's key is an App Store Connect API Team key, which reaches both the App
Store Server API and the App Store Connect API; see [Connect the App Store](connect-app-store.md).

## 3. Pick the products

Under **Programs → Products** (also in onboarding), choose what the program pays on. The list is
grouped by billing period (monthly, yearly, then any other period), with one row per store:
pick a product from the row's menu to add it, and the cross to remove it. A Stripe product shows
under every period it has an active price for, and choosing it in one period covers all of them.

- **Stripe**: the products whose line items earn commissions. With a discount, the coupon
  applies only to them, and they are fixed once the coupon exists.
- **App Store** and **Google Play**: the subscriptions or base plans whose purchases earn
  commissions. Each one also says whether the instance gives it the discount: an App Store
  product through its **Referral product**, a Google Play base plan through **Create the discount
  offer in Google Play** (on by default).

A store with nothing chosen works as before: every product there earns, and the instance
discounts nothing there (you can still enter an offer you set up yourself under **Mobile
offers**). RevenueCat purchases are not filtered by product.

The form previews what customers pay for every chosen product: the regular price, the
discounted price and for how long. App Store prices are rounded to Apple's price points; the
exact price per country shows once the offer is made.

## 4. How the discount reaches each store

### Stripe

One coupon per program (`once` for one month, `repeating` for N months), limited to the chosen
products, and one promotion code per approved partner. See [Stripe setup](stripe-setup.md).

### Google Play: a developer-determined offer

For every chosen base plan the instance creates an offer named `br-<program slug>-<basis
points>-<periods>` (for example `br-launch-2000-3`):

- one phase, in the base plan's billing period, repeated for the discounted periods, with the
  program's percentage off (`relativeDiscount`) in every region the base plan is sold in;
- no eligibility rule (developer-determined): the app decides who gets it, so only referred
  customers do;
- tagged `betterrewards`, then activated.

Turn **Create the discount offer in Google Play** off for a base plan that should only earn
commissions: one that already sells at a lower price (the offer would discount it again), or one
you discount with an offer of your own (enter that one under **Mobile offers**). If the instance
had made an offer for it, the sync deactivates it.

It needs the service account's **Manage store presence** permission on the app in Play Console
(see [Connect Google Play](connect-google-play.md)). Writes name Google's latest regions version,
which the instance reads from Play each time.

### App Store: an introductory offer on a referral product

An introductory offer goes to every new subscriber of a product, so the discount cannot live
on the product everyone buys. Instead, each chosen App Store product names a **referral
product**: a separate subscription you create once in App Store Connect, in the same group,
with the same price and billing period. Referred customers buy the referral product; its
introductory offer is the program's discount.

For each territory the referral product is sold in, the instance creates a Pay As You Go
introductory offer in the subscription's billing period, priced at the highest price point at
or below the discounted price. It never touches introductory offers it did not create: a
territory where the referral product already has one (a free trial, say) is left out and
listed. It also lists territories where the referral product's price differs from the
product's, and territories with no lower price point.

Things to know about introductory offers:

- each customer gets one introductory offer per subscription group, so a customer who already
  had one in that group (for example a trial) pays the regular price for the referral product;
- a referral product carries one program's discount: give each program its own referral product;
- a new subscription has to pass App Review once before it can be sold.

An App Store product without a referral product earns commissions without a discount.

## 5. Keeping the stores in step

The sync runs in the background after a program is created, edited, archived or restored, and
when it ends. Each chosen product shows its state under the program:

| State | Meaning |
|---|---|
| Pending | Waiting for the sync |
| Active | Live in the store |
| Failed | The store refused or the key cannot write; the reason is shown. **Sync again** retries |
| Not possible | The store cannot express these terms (for example a discount without end) |
| Removed | Taken down |

When the terms change (possible while a program has no Stripe coupon), the old offers come
down and new ones go up. A product that is no longer chosen, a Play offer turned off, a removed
discount or a closed program takes its offers down: Play offers are deactivated, the App Store introductory offers
the instance created are deleted.

## 6. In the app

`GET /api/track/attribution?id=<click id>` (the SDKs' `getReferral`) returns the live offers
per product:

```json
"mobileOffers": {
  "appStoreOfferId": "pro_monthly_ref",
  "googlePlayOfferId": "br-launch-2000-3",
  "apple": [{ "productId": "pro_monthly", "referralProductId": "pro_monthly_ref" }],
  "googlePlay": [
    { "productId": "pro", "basePlanId": "monthly", "offerId": "br-launch-2000-3" }
  ]
}
```

`appStoreOfferId` and `googlePlayOfferId` are the single offer when there is one (or what you
entered under **Mobile offers**). With the Expo SDK, pass the product the paywall is about to
sell:

```ts
const { offerId } = (await getPurchaseAttribution({ productId: "pro", basePlanId: "monthly" })) ?? {};
// iOS: offerId is the referral product to sell instead. Android: the offer's id, whose
// offerToken you pass to BillingFlowParams.
```

The app link page shows the discount only for a store that gives it: once an offer is live
there, or when you entered your own under **Mobile offers**. A live offer is worded per billing
period ("20% off: first 3 months monthly, first year yearly").
