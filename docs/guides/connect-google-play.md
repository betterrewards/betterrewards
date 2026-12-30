# Connect Google Play

The instance uses a Google Cloud service account to verify purchases, reconcile renewals and
refunds, import your base plans and give programs' discounts as Play offers. Creating it takes
two places: Google Cloud (the account and its key) and Play Console (what it may do with your
app).

## 1. Create the service account (one script)

In **Integrations → Google Play** (or the billing step of onboarding), click **Copy the script**,
then **Open Google Cloud Shell**. In Cloud Shell:

1. choose the Google Cloud project for your app: `gcloud config set project YOUR_PROJECT_ID`;
2. paste the script and press Enter.

The script:

- enables the **Google Play Android Developer API** in the project;
- creates the service account `betterrewards-play` (or reuses it);
- creates a JSON key, prints the account's email and the key, and deletes the key file from
  Cloud Shell.

The same in the console, by hand: enable the
[Google Play Android Developer API](https://console.cloud.google.com/apis/library/androidpublisher.googleapis.com),
then under [Service accounts](https://console.cloud.google.com/iam-admin/serviceaccounts) create
an account (no Google Cloud roles needed) and **Keys → Add key → Create new key → JSON**.

If Google refuses to create the key, the organization enforces the policy
`iam.disableServiceAccountKeyCreation` (organizations created since 2024 have it on by
default). An organization policy admin must allow keys for the project.

## 2. Add it to Play Console

Open **Users and permissions** in Play Console: the setup page links straight to it once you
paste your Play Console address or developer account ID (the long number in any Play Console
address). Then **Invite new users**, paste the service account's email and, under **App
permissions**, add your app with:

| Permission | Needed for |
|---|---|
| View app information and download bulk reports (read-only) | reading the app and its base plans |
| View financial data, orders, and cancellation survey responses | the amount each order paid |
| Manage orders and subscriptions | subscription states, refunds, voided purchases |
| Manage store presence | creating, activating and deactivating programs' discount offers |

Without **Manage store presence** everything works except the offers, which show **Failed** with
"The caller does not have permission".

**Invite user**, then **Send invite**. Google can take from minutes to a day to apply new
permissions. Until then the API answers 401 or 403: try **Verify** again later.

## 3. Paste the key

Paste the JSON key (from `{` to `}`) and your app's package name, **Save**, then **Verify
Service Account**. To manage it as configuration instead, set `GOOGLE_PLAY_PACKAGE_NAME` and
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.

Real-time developer notifications (Pub/Sub) are optional. Your app reports each new purchase
(`reportPurchases` in the Expo SDK), and the instance reconciles renewals and refunds every 12 hours
(`GOOGLE_PLAY_SYNC_CRON`). Google has no list of purchases to look a missing one up in, so add
Pub/Sub when your app cannot report its purchases, or to catch the ones it missed: see **Cloud
Pub/Sub push** on the setup page. It also delivers one-time purchases, which earn commissions
while the program has no Google Play products selected.

See [Products and store offers](products-and-store-offers.md) for what the instance does with
your base plans.
