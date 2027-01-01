const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export type SitemapProgramEntry = {
  slug: string;
  updatedAt?: Date | null;
};

/** Public crawler policy: allow public pages and brand assets; keep signed-in and other API routes out. */
export function buildRobotsTxt(appUrl: string): string {
  const sitemapUrl = new URL("/sitemap.xml", appUrl).toString();
  return [
    "User-agent: *",
    "Allow: /",
    "Allow: /api/brand/",
    "Disallow: /admin",
    "Disallow: /portal",
    "Disallow: /api/",
    "Disallow: /login",
    "Disallow: /confirm",
    "Disallow: /emails/",
    "",
    `Sitemap: ${sitemapUrl}`,
    "",
  ].join("\n");
}

/**
 * XML sitemap of public pages: the program directory (`/`) and each open `/join/<slug>` page.
 * Empty when no open programs exist (since `/` redirects to `/login` on an empty instance).
 */
export function buildSitemapXml(appUrl: string, programs: readonly SitemapProgramEntry[]): string {
  if (programs.length === 0) {
    return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>\n';
  }

  const latestUpdatedAt = programs.reduce<Date | null>((latest, entry) => {
    if (!entry.updatedAt) return latest;
    return !latest || entry.updatedAt > latest ? entry.updatedAt : latest;
  }, null);

  const urls: Array<{ loc: string; lastmod?: Date | null }> = [
    { loc: new URL("/", appUrl).toString(), lastmod: latestUpdatedAt },
    ...programs.map((program) => ({
      loc: new URL(`/join/${encodeURIComponent(program.slug)}`, appUrl).toString(),
      lastmod: program.updatedAt,
    })),
  ];

  const items = urls
    .map(({ loc, lastmod }) => {
      const lastmodTag = lastmod ? `<lastmod>${lastmod.toISOString()}</lastmod>` : "";
      return `  <url><loc>${escapeXml(loc)}</loc>${lastmodTag}</url>`;
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    items,
    "</urlset>",
    "",
  ].join("\n");
}
