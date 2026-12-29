import { describe, expect, it } from "vitest";
import { buildRobotsTxt, buildSitemapXml } from "../../src/server/seo";

describe("SEO helpers", () => {
  it("builds robots.txt allowing public pages and brand assets, and pointing to sitemap.xml", () => {
    const body = buildRobotsTxt("https://partners.example.com/nested/ignored");
    expect(body).toContain("User-agent: *\nAllow: /\nAllow: /api/brand/\n");
    expect(body).toContain("Disallow: /admin\n");
    expect(body).toContain("Disallow: /portal\n");
    expect(body).toContain("Disallow: /api/\n");
    expect(body).toContain("Disallow: /login\n");
    expect(body).toContain("Sitemap: https://partners.example.com/sitemap.xml\n");
  });

  it("returns an empty urlset when no open programs exist", () => {
    const xml = buildSitemapXml("https://partners.example.com", []);
    expect(xml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>\n',
    );
  });

  it("lists the directory and every open program with encoded slugs and lastmod", () => {
    const earlier = new Date("2026-01-10T00:00:00.000Z");
    const later = new Date("2026-02-15T12:30:00.000Z");
    const xml = buildSitemapXml("https://partners.example.com", [
      { slug: "creators", updatedAt: earlier },
      { slug: "a&b", updatedAt: later },
    ]);
    expect(xml).toContain(
      "<url><loc>https://partners.example.com/</loc><lastmod>2026-02-15T12:30:00.000Z</lastmod></url>",
    );
    expect(xml).toContain(
      "<url><loc>https://partners.example.com/join/creators</loc><lastmod>2026-01-10T00:00:00.000Z</lastmod></url>",
    );
    expect(xml).toContain(
      "<url><loc>https://partners.example.com/join/a%26b</loc><lastmod>2026-02-15T12:30:00.000Z</lastmod></url>",
    );
  });
});
