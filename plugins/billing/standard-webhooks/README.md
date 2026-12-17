# `@betterrewards/standard-webhooks`

Verification of [Standard Webhooks](https://www.standardwebhooks.com) signatures for providers
that sign with the spec (Polar and Dodo Payments). WebCrypto only, so it runs on Node and
Cloudflare Workers.

## Headers and signature

- `webhook-id`: unique delivery/event id (returned as the idempotency key).
- `webhook-timestamp`: Unix seconds; accepted within a 5-minute tolerance both ways.
- `webhook-signature`: space-separated `v1,<base64>` signatures (several during key rotation).
- Signed content: `${webhook-id}.${webhook-timestamp}.${body}`, HMAC-SHA256.
- Secret: `whsec_<base64>` (decoded after the prefix) or raw base64, with or without padding.

```ts
import { verifyStandardWebhook } from "@betterrewards/standard-webhooks";

const id = await verifyStandardWebhook({
  headers: request.headers,
  body: rawBody,
  secret: webhookSecret,
  now,
});
```

Throws `StandardWebhookVerificationError` with a `code` (`missing_header`, `invalid_timestamp`,
`timestamp_out_of_tolerance`, `invalid_secret`, `invalid_signature`).

## Legacy secrets

Polar endpoints created before 2026-09-08 may use a legacy secret format rather than the
spec's `whsec_<base64>`. Callers can pass `secretEncoding: "utf8"` to use the secret string's
UTF-8 bytes directly as the HMAC key.

Docs: <https://www.standardwebhooks.com>, <https://github.com/standard-webhooks/standard-webhooks>.
