# `@betterrewards/stripe`

Reference implementation of the Stripe side of web attribution. It is **not published to npm**:
integrations need no package. Copy the inline code from the
[web integration guide](https://betterrewards.network/docs/install-tracking), which has a page per
framework.

## What your server does

Read the `betterrewards_referral` cookie that the snippet sets, and put it in Stripe metadata:

```ts
const referral = cookies.get("betterrewards_referral");

// Checkout: one field covers one-time payments and subscriptions, renewals included.
await stripe.checkout.sessions.create({
  mode: "subscription",
  line_items: [{ price: priceId, quantity: 1 }],
  success_url,
  cancel_url,
  ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
});

// Optional, at signup (long free trials, Safari's 7-day cookie limit): tag the customer once.
await stripe.customers.create({
  email,
  ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
});
```

The same metadata works on a standalone PaymentIntent. Stripe Payment Links and pricing tables
need no server code: the snippet sets their `client_reference_id`.

## In this repository

`readClickId`, `referralMetadata` and `withReferral` do the same, plus a format check and
`client_reference_id`. The instance's end-to-end tests use them to play the customer's side.
