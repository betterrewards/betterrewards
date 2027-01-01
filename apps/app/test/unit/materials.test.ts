import { describe, expect, it } from "vitest";
import { buildPartnerLink, buildPartnerMaterialLink, partnerShareLink } from "~/lib/links";
import {
  fillMaterialText,
  isMaterialUrlOnProgramSite,
  materialEtagMatches,
  materialFileName,
  materialTextNeedsLink,
} from "~/lib/materials";

describe("material text placeholders", () => {
  it("replaces every {link} and {code}, several times over", () => {
    expect(
      fillMaterialText("See {link} or {link} again, code {code} ({code})", {
        link: "https://go.example.com/ada",
        code: "ada",
      }),
    ).toBe("See https://go.example.com/ada or https://go.example.com/ada again, code ada (ada)");
  });

  it("inserts values literally: $& and other patterns are not interpreted", () => {
    expect(
      fillMaterialText("Go: {link}", { link: "https://x.example.com/?a=$&$'$`", code: null }),
    ).toBe("Go: https://x.example.com/?a=$&$'$`");
    expect(fillMaterialText("Code {code}", { link: null, code: "$&" })).toBe("Code $&");
  });

  it("never rescans an inserted value", () => {
    // A code that itself contains {link} stays exactly as written.
    expect(
      fillMaterialText("Code {code}", { link: "https://x.example.com/", code: "{link}" }),
    ).toBe("Code {link}");
    expect(fillMaterialText("{link}", { link: "https://x.example.com/{code}", code: "ada" })).toBe(
      "https://x.example.com/{code}",
    );
  });

  it("leaves unknown braces and unknown-valued placeholders as written", () => {
    expect(fillMaterialText("{foo} {} {link } {LINK}", { link: "L", code: "C" })).toBe(
      "{foo} {} {link } {LINK}",
    );
    expect(fillMaterialText("Hi {link}, code {code}", { link: null, code: null })).toBe(
      "Hi {link}, code {code}",
    );
    expect(materialTextNeedsLink("no placeholder here")).toBe(false);
    expect(materialTextNeedsLink("see {link}")).toBe(true);
  });
});

describe("material link site rule", () => {
  const destination = "https://www.acme.example.com/";

  it("allows the site itself and its subdomains, www on the destination ignored", () => {
    expect(isMaterialUrlOnProgramSite("https://acme.example.com/pricing", destination)).toBe(true);
    expect(isMaterialUrlOnProgramSite("https://www.acme.example.com/pricing", destination)).toBe(
      true,
    );
    expect(isMaterialUrlOnProgramSite("https://app.acme.example.com/pricing", destination)).toBe(
      true,
    );
    expect(
      isMaterialUrlOnProgramSite("https://deep.app.acme.example.com/pricing", destination),
    ).toBe(true);
    // A bare destination too: a www link is a subdomain of it.
    expect(
      isMaterialUrlOnProgramSite(
        "https://www.acme.example.com/pricing",
        "https://acme.example.com/",
      ),
    ).toBe(true);
  });

  it("rejects look-alike hosts", () => {
    expect(isMaterialUrlOnProgramSite("https://evil-acme.example.com/pricing", destination)).toBe(
      false,
    );
    expect(
      isMaterialUrlOnProgramSite("https://acme.example.com.evil.example.net/pricing", destination),
    ).toBe(false);
    expect(isMaterialUrlOnProgramSite("https://notacme.example.com/pricing", destination)).toBe(
      false,
    );
    // The parent of a subdomain destination is a different site.
    expect(
      isMaterialUrlOnProgramSite(
        "https://acme.example.com/pricing",
        "https://app.acme.example.com/",
      ),
    ).toBe(false);
    expect(isMaterialUrlOnProgramSite("https://other.example/pricing", destination)).toBe(false);
  });

  it("rejects a non-default port and credentials, accepts an explicit default port", () => {
    expect(isMaterialUrlOnProgramSite("https://acme.example.com:8443/pricing", destination)).toBe(
      false,
    );
    expect(isMaterialUrlOnProgramSite("https://acme.example.com:443/pricing", destination)).toBe(
      true,
    );
    expect(
      isMaterialUrlOnProgramSite("https://user:pw@acme.example.com/pricing", destination),
    ).toBe(false);
    expect(isMaterialUrlOnProgramSite("https://user@acme.example.com/pricing", destination)).toBe(
      false,
    );
    // A destination on its own port keeps that port.
    expect(
      isMaterialUrlOnProgramSite(
        "https://acme.example.com:8443/pricing",
        "https://acme.example.com:8443/",
      ),
    ).toBe(true);
    expect(
      isMaterialUrlOnProgramSite(
        "https://acme.example.com/pricing",
        "https://acme.example.com:8443/",
      ),
    ).toBe(false);
  });

  it("requires https unless the destination itself is http", () => {
    expect(isMaterialUrlOnProgramSite("http://acme.example.com/pricing", destination)).toBe(false);
    expect(
      isMaterialUrlOnProgramSite("http://acme.example.com/pricing", "http://www.acme.example.com/"),
    ).toBe(true);
    expect(
      isMaterialUrlOnProgramSite(
        "https://acme.example.com/pricing",
        "http://www.acme.example.com/",
      ),
    ).toBe(true);
    expect(isMaterialUrlOnProgramSite("ftp://acme.example.com/pricing", destination)).toBe(false);
    expect(isMaterialUrlOnProgramSite("not a url", destination)).toBe(false);
  });
});

describe("partner link building (shared with the link builder)", () => {
  it("buildPartnerLink keeps its behaviour for typed pages and channels", () => {
    expect(buildPartnerLink("https://acme.example.com/?via=ada", "/pricing", "")).toEqual({
      url: "https://acme.example.com/pricing?via=ada",
    });
    expect(
      buildPartnerLink(
        "https://acme.example.com/?via=ada",
        "https://acme.example.com/docs?x=1",
        "YouTube",
      ),
    ).toEqual({
      url: "https://acme.example.com/docs?x=1&via=ada&br_ch=youtube",
    });
    expect(
      buildPartnerLink("https://acme.example.com/?via=ada", "https://evil.example/", ""),
    ).toEqual({
      error: "page",
    });
    expect(buildPartnerLink("https://acme.example.com/?via=ada", "", "bad tag!")).toEqual({
      error: "channel",
    });
    // Empty page reuses the base path and query, via included once.
    expect(buildPartnerLink("https://acme.example.com/landing?via=ada", "", "")).toEqual({
      url: "https://acme.example.com/landing?via=ada",
    });
    expect(buildPartnerLink("https://acme.example.com/?via=ada", "", "YouTube")).toEqual({
      url: "https://acme.example.com?via=ada&br_ch=youtube",
    });
  });

  it("shares the short link while it can do what the partner asks", () => {
    const via = "https://acme.example.com?via=ada";
    const domain = { via, short: "https://go.acme.com/ada" };
    expect(partnerShareLink(domain, "", "")).toEqual({ url: domain.short, short: true });
    expect(partnerShareLink(domain, "", "YouTube")).toEqual({
      url: "https://go.acme.com/ada?br_ch=youtube",
      short: true,
    });
    // It leads to one page only.
    expect(partnerShareLink(domain, "/pricing", "")).toEqual({
      url: "https://acme.example.com/pricing?via=ada",
      short: false,
    });
    // The owner's own redirect rule may drop the tag.
    const custom = { via, short: "https://acme.example.com/r/ada" };
    expect(partnerShareLink(custom, "", "")).toEqual({ url: custom.short, short: true });
    expect(partnerShareLink(custom, "", "youtube")).toEqual({
      url: "https://acme.example.com?via=ada&br_ch=youtube",
      short: false,
    });
    expect(partnerShareLink({ via, short: null }, "", "")).toEqual({ url: via, short: false });
    expect(partnerShareLink(domain, "", "bad tag!")).toEqual({ error: "channel" });
  });

  it("stamps a stored material link with the partner's via, keeping query and hash", () => {
    expect(buildPartnerMaterialLink("https://acme.example.com", "ada")).toBe(
      "https://acme.example.com?via=ada",
    );
    expect(buildPartnerMaterialLink("https://acme.example.com/pricing?plan=pro#top", "ada")).toBe(
      "https://acme.example.com/pricing?plan=pro&via=ada#top",
    );
    // A stale via from somebody else's link is overwritten, never kept.
    expect(buildPartnerMaterialLink("https://acme.example.com/pricing?via=bob", "ada")).toBe(
      "https://acme.example.com/pricing?via=ada",
    );
    expect(buildPartnerMaterialLink("not a url", "ada")).toBeNull();
    expect(buildPartnerMaterialLink("https://user@acme.example.com/pricing", "ada")).toBeNull();
  });
});

describe("material image serving helpers", () => {
  it("matches If-None-Match values", () => {
    expect(materialEtagMatches('"abc123"', "abc123")).toBe(true);
    expect(materialEtagMatches('W/"abc123"', "abc123")).toBe(true);
    expect(materialEtagMatches('"other", "abc123"', "abc123")).toBe(true);
    expect(materialEtagMatches("*", "abc123")).toBe(true);
    expect(materialEtagMatches('"other"', "abc123")).toBe(false);
    expect(materialEtagMatches(null, "abc123")).toBe(false);
    expect(materialEtagMatches("", "abc123")).toBe(false);
  });

  it("names downloads from the id and type, never the uploaded name", () => {
    expect(materialFileName("mat_1", "image/png")).toBe("mat_1.png");
    expect(materialFileName("mat_1", "image/jpeg")).toBe("mat_1.jpg");
    expect(materialFileName("mat_1", "image/webp")).toBe("mat_1.webp");
    expect(materialFileName('a/b"c', "image/png")).toBe("a_b_c.png");
  });
});
