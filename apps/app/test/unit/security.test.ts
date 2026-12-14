import { describe, expect, it } from "vitest";
import { safeNextPath } from "~/lib/safe-redirect";
import { constantTimeEqual, sealSecret, unsealSecret } from "~/server/crypto";
import { BodyTooLargeError, readBodyBytes, readBodyText, readJson } from "~/server/http";
import { securityHeaderDefaults, withSecurityHeaders } from "~/server/security-headers";
import { decryptNetworkSecret, encryptNetworkSecret } from "~/server/services/network";
import { decryptPayeeDetails, encryptPayeeDetails } from "~/server/services/payees";
import {
  assertSafeOutboundUrl,
  isPrivateOrReservedIp,
  isPublicHttpsUrl,
  isPublicUrl,
  safeOutboundErrorMessage,
} from "~/server/url-safety";

describe("outbound URL & SSRF protection", () => {
  it("blocks private, loopback, metadata, CGNAT, and reserved IPv4/IPv6 addresses", () => {
    for (const ip of [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "[::1]",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "64:ff9b::127.0.0.1",
      "2002:7f00:1::1",
    ]) {
      expect({ ip, blocked: isPrivateOrReservedIp(ip) }).toEqual({ ip, blocked: true });
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) {
      expect({ ip, blocked: isPrivateOrReservedIp(ip) }).toEqual({ ip, blocked: false });
    }
  });

  it("rejects non-HTTPS, credentials, localhost, Docker internal names, and metadata URLs", () => {
    for (const bad of [
      "http://hooks.example.com/webhook",
      "https://localhost/hook",
      "https://sub.localhost/hook",
      "https://printer.local/hook",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://postgres:5432/",
      "https://redis/",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.5/hook",
      "https://100.64.1.2/hook",
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://[::ffff:169.254.169.254]/hook",
      "https://[fd00::1]/hook",
      "https://[fe80::1]/hook",
      "https://user:pass@hooks.example.com/hook",
      "https://0x7f000001/hook",
      "https://2130706433/hook",
    ]) {
      expect({ bad, ok: isPublicHttpsUrl(bad) }).toEqual({ bad, ok: false });
    }
    expect(isPublicHttpsUrl("https://hooks.example.com/rewards")).toBe(true);
    expect(isPublicUrl("http://hooks.example.com/rewards", { allowHttp: true })).toBe(true);
  });

  it("blocks DNS rebinding to private or cloud metadata IPs", async () => {
    await expect(
      assertSafeOutboundUrl("https://rebind.example.com/hook", {
        lookup: async () => ["169.254.169.254"],
      }),
    ).rejects.toMatchObject({ code: "unsafe_url" });
    await expect(
      assertSafeOutboundUrl("https://rebind.example.com/hook", {
        lookup: async () => ["93.184.216.34", "127.0.0.1"],
      }),
    ).rejects.toMatchObject({ code: "unsafe_url" });
    await expect(
      assertSafeOutboundUrl("https://hooks.example.com/hook", {
        lookup: async () => ["93.184.216.34"],
      }),
    ).resolves.toBeInstanceOf(URL);
  });

  it("sanitizes internal network error details", () => {
    expect(safeOutboundErrorMessage(new Error("connect ECONNREFUSED 10.0.0.5:5432"))).toBe(
      "Connection failed",
    );
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    expect(safeOutboundErrorMessage(timeout)).toBe("Request timed out");
  });
});

describe("bounded request body reading", () => {
  it("rejects oversized Content-Length before streaming", async () => {
    const req = new Request("https://rewards.example.com/upload", {
      method: "POST",
      headers: { "content-length": "5000" },
      body: "small",
    });
    await expect(readBodyBytes(req, 100)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it("aborts streamed bodies that exceed the byte limit without Content-Length", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(60));
        controller.enqueue(new Uint8Array(60));
        controller.close();
      },
    });
    const req = new Request("https://rewards.example.com/upload", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    await expect(readBodyBytes(req, 100)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it("reads text and JSON safely within limit", async () => {
    const req = new Request("https://rewards.example.com/api", {
      method: "POST",
      body: JSON.stringify({ code: "alice" }),
    });
    expect(await readJson(req, 1024)).toEqual({ code: "alice" });
    const textReq = new Request("https://rewards.example.com/api", {
      method: "POST",
      body: "hello",
    });
    expect(await readBodyText(textReq, 10)).toBe("hello");
  });
});

describe("safeNextPath open-redirect defense", () => {
  it("allows relative same-origin paths and blocks scheme-relative, backslash, and control chars", () => {
    expect(safeNextPath("/portal")).toBe("/portal");
    expect(safeNextPath("/portal?program=prg_1#top")).toBe("/portal?program=prg_1#top");
    for (const bad of [
      undefined,
      "",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example/portal",
      "javascript:alert(1)",
      "/portal\r\nSet-Cookie: a=b",
      "/portal\0",
    ]) {
      expect({ bad, safe: safeNextPath(bad) }).toEqual({ bad, safe: "/" });
    }
  });
});

describe("crypto rotation and constant-time equality", () => {
  const OLD_SECRET = "a".repeat(32);
  const NEW_SECRET = "b".repeat(32);

  it("decrypts secrets sealed under PREVIOUS_AUTH_SECRET across providers, payees, and network", () => {
    const sealed = sealSecret(OLD_SECRET, "test:purpose", "sensitive");
    expect(unsealSecret([NEW_SECRET, OLD_SECRET], "test:purpose", sealed)).toBe("sensitive");
    expect(unsealSecret([NEW_SECRET], "test:purpose", sealed)).toBeNull();

    const providerSealed = sealSecret(
      OLD_SECRET,
      "betterrewards:billing-providers",
      JSON.stringify({ apiKey: "rk_test_1234567890" }),
    );
    expect(
      unsealSecret([NEW_SECRET, OLD_SECRET], "betterrewards:billing-providers", providerSealed),
    ).toBe(JSON.stringify({ apiKey: "rk_test_1234567890" }));

    const payeeSealed = encryptPayeeDetails(OLD_SECRET, "alice@paypal.example");
    expect(decryptPayeeDetails([NEW_SECRET, OLD_SECRET], payeeSealed)).toBe("alice@paypal.example");

    const netSealed = encryptNetworkSecret(OLD_SECRET, "ed25519-key-material");
    expect(decryptNetworkSecret([NEW_SECRET, OLD_SECRET], netSealed)).toBe("ed25519-key-material");
  });

  it("compares strings in constant time", () => {
    expect(constantTimeEqual("abc123", "abc123")).toBe(true);
    expect(constantTimeEqual("abc123", "abc124")).toBe(false);
    expect(constantTimeEqual("abc123", "abc1234")).toBe(false);
  });
});

describe("default security headers", () => {
  const defaults = securityHeaderDefaults("https://rewards.example.com");

  it("adds the headers a route did not set, including HSTS on https", () => {
    const response = withSecurityHeaders(
      new Response("ok", { headers: { "content-security-policy": "sandbox" } }),
      defaults,
    );
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("strict-transport-security")).toContain("max-age=");
    // A route's own, stricter policy wins.
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    expect(securityHeaderDefaults("http://localhost:3000").map(([name]) => name)).not.toContain(
      "strict-transport-security",
    );
  });

  it("copies redirects, whose headers are immutable, instead of failing", async () => {
    const redirect = Response.redirect("https://rewards.example.com/login", 302);
    const response = withSecurityHeaders(redirect, defaults);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://rewards.example.com/login");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const fetched = withSecurityHeaders(new Response("body", { status: 201 }), defaults);
    expect(await fetched.text()).toBe("body");
  });
});
