import { describe, expect, it } from "vitest";
import {
  computeLogoDimensions,
  hasTransparentPixels,
  isDisplayableLogoUrl,
  isManagedLogoUrl,
} from "~/lib/logo";
import {
  buildBrandLogoUrl,
  detectAllowedLogoMime,
  isOwnBrandLogoUrl,
} from "~/server/services/branding";

describe("brand logo helpers", () => {
  it("sniffs PNG, JPEG, and WebP magic bytes and rejects everything else", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0, 0, 0, 0]);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");

    expect(detectAllowedLogoMime(png)).toBe("image/png");
    expect(detectAllowedLogoMime(jpeg)).toBe("image/jpeg");
    expect(detectAllowedLogoMime(webp)).toBe("image/webp");
    expect(detectAllowedLogoMime(pdf)).toBeNull();
    expect(detectAllowedLogoMime(svg)).toBeNull();
    expect(detectAllowedLogoMime(html)).toBeNull();
    expect(detectAllowedLogoMime(new Uint8Array([0x89, 0x50]))).toBeNull();
  });

  it("builds and recognizes instance-hosted logo URLs", () => {
    const url = buildBrandLogoUrl("https://rewards.example.com", "abcdef123456");
    expect(url).toBe("https://rewards.example.com/api/brand/logo?v=abcdef123456");
    expect(isOwnBrandLogoUrl(url, "https://rewards.example.com")).toBe(true);
    expect(isOwnBrandLogoUrl(url, "https://other.example.com")).toBe(false);
    expect(
      isOwnBrandLogoUrl("https://rewards.example.com/other.png", "https://rewards.example.com"),
    ).toBe(false);
    expect(isManagedLogoUrl(url)).toBe(true);
    expect(isManagedLogoUrl("https://cdn.example.com/logo.png")).toBe(false);
  });

  it("allows https URLs and local managed uploads for preview, rejecting unsafe schemes", () => {
    expect(isDisplayableLogoUrl("https://cdn.example.com/logo.png")).toBe(true);
    expect(isDisplayableLogoUrl("http://localhost:3000/api/brand/logo?v=123456abcdef")).toBe(true);
    expect(isDisplayableLogoUrl("http://cdn.example.com/logo.png")).toBe(false);
    expect(isDisplayableLogoUrl("javascript:alert(1)")).toBe(false);
    expect(isDisplayableLogoUrl("data:image/svg+xml,<svg/>")).toBe(false);
    expect(isDisplayableLogoUrl("")).toBe(false);
  });

  it("downscales oversized logos while preserving aspect ratio and never upscaling", () => {
    expect(computeLogoDimensions(2048, 2048)).toEqual({ width: 512, height: 512, resized: true });
    expect(computeLogoDimensions(1024, 512)).toEqual({ width: 512, height: 256, resized: true });
    expect(computeLogoDimensions(400, 1600)).toEqual({ width: 128, height: 512, resized: true });
    expect(computeLogoDimensions(256, 256)).toEqual({ width: 256, height: 256, resized: false });
    expect(computeLogoDimensions(512, 300)).toEqual({ width: 512, height: 300, resized: false });
  });

  it("detects whether an RGBA pixel buffer has any transparency", () => {
    expect(hasTransparentPixels(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]))).toBe(
      false,
    );
    expect(hasTransparentPixels(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128]))).toBe(
      true,
    );
    expect(hasTransparentPixels(new Uint8ClampedArray([0, 0, 0, 0]))).toBe(true);
  });
});
