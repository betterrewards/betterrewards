// Wire format and client for the optional instance <-> network connection.
// An instance never contacts the network unless NETWORK_PRIVATE_KEY is set.
//
// Rules every message keeps:
// - Versioned under /v1. Breaking changes get a new version.
// - Requests are Ed25519-signed by the instance key, with a timestamp and an idempotency key.
// - Instances report aggregates, their own product profile and public program terms only. Never
//   customer PII (emails, names, Stripe customer ids) or partner payout details. Schemas are strict.

export * from "./client";
export * from "./keys";
export * from "./messages";
export * from "./signing";
