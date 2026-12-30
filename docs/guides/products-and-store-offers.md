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
  commissions. Under each one, **Referred customers** says what they get:

| Referred customers | App Store | Google Play |
|---|---|---|
| Pay the regular price | commissions only | commissions only |
| Get an offer the instance creates | on a **referral product** at the same price | on the base plan itself |
| Buy a product that already costs less | another subscription | another base plan |

A store with nothing chosen works as before: every product there earns, and the instance
discounts nothing there (you can still enter an offer you set up yourself under **Mobile
offers**). A product referred customers buy instead earns commissions too. RevenueCat purchases are not filtered by product.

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

A base plan gets the offer unless **Referred customers** says otherwise. Choose **Pay the regular
price** for one that should only earn commissions: one that already sells at a lower price (the
offer would discount it again), or one you discount with an offer of your own (enter that one
under **Mobile offers**). If the instance had made an offer for it, the sync deactivates it.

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

### Either store: a product that already costs less

Instead of an offer, referred customers can buy a separate product you price yourself (for
example `pro_monthly.partner` at 20% off). Choose **Buy a product that already costs less** and
pick it; the instance creates nothing in the store and the app sells it to referred customers.

| | An offer the instance creates | A product that already costs less |
|---|---|---|
| Discounted for | the program's first N months | every renewal, for as long as they stay |
| Free trial | App Store: none, the offer takes its place. Google Play: referred customers get the offer instead of the trial | keep yours: put the same trial on the product |
| App Store customers who had a trial or offer in the group | pay the regular price | get the lower price |
| Work for you | App Store: one product to create. Google Play: none | one product per plan and store to create |

- Give it the same billing period and put it in the same App Store subscription group.
- Pick it only once the store has approved it: from then on the app sells it. Have the app sell
  the regular product when the store does not return this one.
- The program still needs its customer discount: the percentage and months are what the app link
  page and the web checkout show. Set it to what the product really saves.
- To stop, change **Referred customers** back. Do not remove the product from sale in App Store
  Connect while people subscribe to it: that ends their renewals.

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
  "appStore": [{ "productId": "pro_monthly", "referralProductId": "pro_monthly_ref" }],
  "googlePlay": [
    { "productId": "pro", "basePlanId": "monthly", "offerId": "br-launch-2000-3" }
  ],
  "googlePlayProducts": [
    {
      "productId": "pro",
      "basePlanId": "yearly",
      "referralProductId": "pro_partner",
      "referralBasePlanId": "yearly"
    }
  ]
}
```

`appStoreOfferId` and `googlePlayOfferId` are the single offer when there is one (or what you
entered under **Mobile offers**). `appStore` and `googlePlayProducts` name the product to sell
instead, `googlePlay` the offer to sell the base plan with. With the Expo SDK (0.5.0 or later),
ask for the product the paywall shows:

```ts
const offer = offerFor({ productId: "pro", basePlanId: "monthly" }); // from useBetterRewards()
// null: sell the regular product. Otherwise sell offer.productId, and on Android
// offer.basePlanId with the offerToken of offer.offerId, when it is set.
```

The app link page shows the discount only for a store that gives it: once an offer is live
there, when referred customers buy a product that already costs less, or when you entered your own
offer under **Mobile offers**. A live offer is worded per billing
period ("20% off: first 3 months monthly, first year yearly").
