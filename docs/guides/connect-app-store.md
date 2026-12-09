# Connect the App Store

The instance needs one key from App Store Connect. With it, it verifies purchases, reconciles
renewals and refunds, imports your subscriptions, gives programs' discounts as introductory
offers, and checks that your app's App Store Server Notifications are on.

## 1. Create an App Store Connect API key

1. Sign in to [App Store Connect](https://appstoreconnect.apple.com/access/integrations/api) as
   the Account Holder or an Admin, and open **Users and Access → Integrations → App Store Connect
   API → Team Keys**.
2. Click **+**, name the key (for example `betterrewards`) and give it the **App Manager** role.
3. Download the key. Apple names the file `AuthKey_<KEY ID>.p8` and lets you download it only
   once.
4. Note the **Issuer ID** shown above the list of keys.

| What the instance does | API |
|---|---|
| Verify a purchase, read notification history | App Store Server API |
| Import subscriptions and prices; manage introductory offers | App Store Connect API |
| Read the App Store Server Notifications URLs (never changes them) | App Store Connect API |

The same key signs requests to both APIs. An **In-App Purchase key**
(`SubscriptionKey_<KEY ID>.p8`, under **Integrations → In-App Purchase**) is not accepted: App
Store Connect API refuses it, so it could not import products or manage offers.

## 2. Enter it in betterrewards

Under **Integrations → App Store** (or the billing step of onboarding):

1. **Upload the .p8 file.** Keep Apple's file name: the instance reads the key type and the Key
   ID from it (`AuthKey_<KEY ID>.p8`). A `SubscriptionKey_…` file (an In-App Purchase key) is
   refused with a pointer to Team Keys.
2. **Issuer ID.** One per team, shared by all its keys.
3. **Your app.** Type its bundle ID, or save the key and choose the app from the list.
4. **Save**, then **Verify credentials**.

To manage the key as configuration instead, set `APPLE_IAP_BUNDLE_ID`, `APPLE_IAP_ISSUER_ID`,
`APPLE_IAP_KEY_ID` and `APPLE_IAP_PRIVATE_KEY` (the .p8 contents), and `APPLE_IAP_MODE`.

## 3. App Store Server Notifications

Apple sends App Store Server Notifications to one URL per environment (App Information in App
Store Connect). That URL is yours: betterrewards never changes it, because your own backend may
be using it. Instead, it reads Apple's **Notification History** every 12 hours
(`APPLE_IAP_SYNC_CRON`) to reconcile renewals, refunds and expirations, whatever URL is set.

Apple records that history only for an environment with a **Version 2** URL. When the key is
saved, the instance reads the app's URLs and warns about an environment (production or sandbox)
that has none. Set one in App Store Connect: your own backend's, or, if nothing else needs it,
`https://<your instance>/api/webhooks/billing/apple_iap`, which also delivers renewals and refunds in real
time.

## Troubleshooting

| Message | Cause |
|---|---|
| App Store Connect rejected the key | The Key ID does not belong to this private key, the Issuer ID is wrong, or the key is an In-App Purchase key. Upload the .p8 again with Apple's file name |
| The key sees no app with bundle id … | The bundle ID is mistyped, or the key belongs to another team |
| Apple App Store API rejected credentials | App Store Server API refused the key: the same checks |

See [Products and store offers](products-and-store-offers.md) for what the instance does with
your subscriptions.
