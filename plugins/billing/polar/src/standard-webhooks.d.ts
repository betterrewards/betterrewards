export type StandardWebhookErrorCode =
  | "missing_header"
  | "invalid_timestamp"
  | "timestamp_out_of_tolerance"
  | "invalid_secret"
  | "invalid_signature";

export class StandardWebhookVerificationError extends Error {
  readonly code: StandardWebhookErrorCode;
  constructor(code: StandardWebhookErrorCode, message: string);
}

export type StandardWebhookSecretEncoding = "base64" | "utf8";

export type StandardWebhookHeaders = Headers | Record<string, string | undefined>;

export type VerifyStandardWebhookInput = {
  headers: StandardWebhookHeaders;
  body: string | Uint8Array;
  secret: string;
  now: Date;
  toleranceSeconds?: number;
  secretEncoding?: StandardWebhookSecretEncoding;
};

export function verifyStandardWebhook(input: VerifyStandardWebhookInput): Promise<string>;
