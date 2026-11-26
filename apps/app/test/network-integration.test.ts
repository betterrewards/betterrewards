import { describe, expect, it } from "vitest";
import {
  decryptNetworkSecret,
  DEFAULT_NETWORK_URL,
  encryptNetworkSecret,
  oauthNetworkOrigin,
} from "~/server/services/network";

const SECRET_A = "a".repeat(32);
const SECRET_B = "b".repeat(32);

describe("network OAuth secret encryption and defaults", () => {
  it("encrypts and decrypts OAuth keys with AUTH_SECRET and fails closed on wrong secret", () => {
    const plaintext = "ed25519-pkcs8-private-key-material-1234567890";
    const encrypted = encryptNetworkSecret(SECRET_A, plaintext);
    expect(encrypted).not.toContain(plaintext);
    expect(encrypted.split(".")).toHaveLength(2);
    expect(decryptNetworkSecret(SECRET_A, encrypted)).toBe(plaintext);
    expect(decryptNetworkSecret(SECRET_B, encrypted)).toBeNull();
    expect(decryptNetworkSecret(SECRET_A, "malformed")).toBeNull();
  });

  it("defaults OAuth target to the official betterrewards.network origin and rejects third-party hosts", () => {
    expect(oauthNetworkOrigin({})).toBe(DEFAULT_NETWORK_URL);
    expect(oauthNetworkOrigin({ NETWORK_URL: `${DEFAULT_NETWORK_URL}/extra` })).toBe(
      DEFAULT_NETWORK_URL,
    );
    expect(oauthNetworkOrigin({ NETWORK_URL: "http://localhost:3101/extra" })).toBe(
      "http://localhost:3101",
    );
    expect(oauthNetworkOrigin({ NETWORK_URL: "http://host.docker.internal:3101" })).toBe(
      "http://host.docker.internal:3101",
    );
    expect(() => oauthNetworkOrigin({ NETWORK_URL: "https://evil-network.example.com" })).toThrow(
      /app\.betterrewards\.network/,
    );
  });
});
