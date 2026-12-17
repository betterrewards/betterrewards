// JavaScript shim so the app's typecheck (which enables DOM libs) does not compile the shared
// verifier's source under a different tsconfig; the declaration next to it carries its types.
// At runtime this re-exports the real workspace package.
export {
  StandardWebhookVerificationError,
  verifyStandardWebhook,
} from "@betterrewards/standard-webhooks";
