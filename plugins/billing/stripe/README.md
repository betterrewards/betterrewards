# `@betterrewards/stripe`

Zero-dependency server-side helpers for attaching `betterrewards` referral click IDs to
Stripe Customers, Checkout Sessions, Subscriptions, and PaymentIntents.

## Usage

```ts
import { readClickId, referralMetadata, withReferral } from "@betterrewards/stripe";

const clickId = readClickId(request.headers.get("cookie"));

// On signup:
await stripe.customers.create({
  email,
  metadata: referralMetadata(clickId),
});

// On checkout:
await stripe.checkout.sessions.create(
  withReferral(
    {
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      success_url,
      cancel_url,
    },
    clickId,
  ),
);
```
