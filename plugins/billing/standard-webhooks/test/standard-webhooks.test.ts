import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StandardWebhookVerificationError, verifyStandardWebhook } from "../src/index";

// The spec's published test vector (standard-webhooks/libraries/python/tests/test_webhooks.py).
const VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  secretWithoutPrefix: "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};

function headers(overrides: Record<string, string> = {}) {
  return {
    "webhook-id": VECTOR.id,
    "webhook-timestamp": String(VECTOR.timestamp),
    "webhook-signature": VECTOR.signature,
    ...overrides,
  };
}

function sign(secret: string, id: string, timestamp: number, body: string): string {
  const encoded = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(encoded, "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

async function verifyError(
  input: Parameters<typeof verifyStandardWebhook>[0],
): Promise<StandardWebhookVerificationError["code"]> {
  let caught: unknown;
  try {
    await verifyStandardWebhook(input);
  } catch (error) {
    caught = error;
  }
  if (!(caught instanceof StandardWebhookVerificationError)) {
    throw new Error("expected verification to fail with a StandardWebhookVerificationError");
  }
  return caught.code;
}

describe("@betterrewards/standard-webhooks", () => {
  it("verifies the spec's published test vector and returns the webhook id", async () => {
    await expect(
      verifyStandardWebhook({
        headers: headers(),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).resolves.toBe(VECTOR.id);
    // A raw base64 secret (no whsec_ prefix) is accepted too.
    await expect(
      verifyStandardWebhook({
        headers: headers(),
        body: VECTOR.body,
        secret: VECTOR.secretWithoutPrefix,
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).resolves.toBe(VECTOR.id);
  });

  it("accepts Headers objects as well as plain header records, case-insensitively", async () => {
    const request = new Request("https://example.com/webhook", {
      method: "POST",
      headers: headers(),
      body: VECTOR.body,
    });
    await expect(
      verifyStandardWebhook({
        headers: request.headers,
        body: VECTOR.body,
        secret: VECTOR.secret,
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).resolves.toBe(VECTOR.id);
    await expect(
      verifyStandardWebhook({
        headers: {
          "WEBHOOK-ID": VECTOR.id,
          "Webhook-Timestamp": String(VECTOR.timestamp),
          "Webhook-Signature": VECTOR.signature,
        },
        body: VECTOR.body,
        secret: VECTOR.secret,
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).resolves.toBe(VECTOR.id);
  });

  it("rejects a tampered body or the wrong secret", async () => {
    expect(
      await verifyError({
        headers: headers(),
        body: '{"test": 2432232315}',
        secret: VECTOR.secret,
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).toBe("invalid_signature");
    expect(
      await verifyError({
        headers: headers(),
        body: VECTOR.body,
        secret: "whsec_b3RoZXJzZWNyZXRrZXlmb3J0ZXN0aW5nMTIzNDU2Nzg=",
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).toBe("invalid_signature");
  });

  it("rejects missing or malformed headers", async () => {
    const now = new Date(VECTOR.timestamp * 1000);
    for (const missing of ["webhook-id", "webhook-timestamp", "webhook-signature"]) {
      const partial = headers();
      delete partial[missing as keyof typeof partial];
      expect(
        await verifyError({ headers: partial, body: VECTOR.body, secret: VECTOR.secret, now }),
      ).toBe("missing_header");
    }
    expect(
      await verifyError({
        headers: headers({ "webhook-timestamp": "not-a-number" }),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now,
      }),
    ).toBe("invalid_timestamp");
    expect(
      await verifyError({
        headers: headers({ "webhook-signature": "v1" }),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now,
      }),
    ).toBe("invalid_signature");
    expect(
      await verifyError({
        headers: headers({ "webhook-signature": "v2," + VECTOR.signature.slice(3) }),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now,
      }),
    ).toBe("invalid_signature");
    expect(
      await verifyError({
        headers: headers(),
        body: VECTOR.body,
        secret: "whsec_",
        now,
      }),
    ).toBe("invalid_secret");
    expect(
      await verifyError({
        headers: headers(),
        body: VECTOR.body,
        secret: "whsec_!!!notbase64",
        now,
      }),
    ).toBe("invalid_secret");
  });

  it("rejects stale and future timestamps beyond the tolerance, both ways", async () => {
    const at = (secondsOffset: number) => new Date((VECTOR.timestamp + secondsOffset) * 1000);
    // Default 5-minute tolerance.
    await expect(
      verifyStandardWebhook({
        headers: headers(),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now: at(300),
      }),
    ).resolves.toBe(VECTOR.id);
    await expect(
      verifyStandardWebhook({
        headers: headers(),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now: at(-300),
      }),
    ).resolves.toBe(VECTOR.id);
    for (const offset of [301, -301]) {
      expect(
        await verifyError({
          headers: headers(),
          body: VECTOR.body,
          secret: VECTOR.secret,
          now: at(offset),
        }),
      ).toBe("timestamp_out_of_tolerance");
    }
    expect(
      await verifyError({
        headers: headers(),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now: at(31),
        toleranceSeconds: 30,
      }),
    ).toBe("timestamp_out_of_tolerance");
  });

  it("accepts a valid signature among rotated/malformed ones and ignores other versions", async () => {
    const rotatedOld = sign(
      "whsec_b3RoZXJzZWNyZXRrZXlmb3J0ZXN0aW5nMTIzNDU2Nzg=",
      VECTOR.id,
      VECTOR.timestamp,
      VECTOR.body,
    );
    await expect(
      verifyStandardWebhook({
        headers: headers({
          "webhook-signature": [
            "v1",
            "v1,not-base64!",
            "v2,AAAA",
            rotatedOld,
            VECTOR.signature,
          ].join(" "),
        }),
        body: VECTOR.body,
        secret: VECTOR.secret,
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).resolves.toBe(VECTOR.id);
    // Rotating to the new secret verifies the new signature.
    const newSecret = "whsec_b3RoZXJzZWNyZXRrZXlmb3J0ZXN0aW5nMTIzNDU2Nzg=";
    const newSignature = sign(newSecret, VECTOR.id, VECTOR.timestamp, VECTOR.body);
    await expect(
      verifyStandardWebhook({
        headers: headers({ "webhook-signature": `${rotatedOld} ${newSignature}` }),
        body: VECTOR.body,
        secret: newSecret,
        now: new Date(VECTOR.timestamp * 1000),
      }),
    ).resolves.toBe(VECTOR.id);
  });

  it("supports the utf8 secretEncoding hook and binary bodies", async () => {
    const secret = "legacy-polar-secret";
    const body = new Uint8Array([1, 2, 3, 250]);
    const signature = `v1,${createHmac("sha256", Buffer.from(secret, "utf8"))
      .update(Buffer.concat([Buffer.from(`${VECTOR.id}.${VECTOR.timestamp}.`), Buffer.from(body)]))
      .digest("base64")}`;
    await expect(
      verifyStandardWebhook({
        headers: headers({ "webhook-signature": signature }),
        body,
        secret,
        now: new Date(VECTOR.timestamp * 1000),
        secretEncoding: "utf8",
      }),
    ).resolves.toBe(VECTOR.id);
  });
});
