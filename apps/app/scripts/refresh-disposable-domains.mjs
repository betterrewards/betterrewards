// Refreshes the vendored disposable-email domain list the risk sweep checks against.
// Source: https://github.com/disposable-email-domains/disposable-email-domains
// (disposable_email_blocklist.conf, CC0 1.0). Run:
//   pnpm --filter @betterrewards/app refresh-disposable-domains
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SOURCE =
  "https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/master/disposable_email_blocklist.conf";
const target = fileURLToPath(
  new URL("../src/server/services/data/disposable-domains.txt", import.meta.url),
);

const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`fetching the domain list failed: HTTP ${response.status}`);

const domains = [...new Set((await response.text()).split(/\r?\n/))]
  .map((line) => line.trim().toLowerCase())
  .filter((line) => line.length > 0 && !line.startsWith("#"));
if (domains.length < 1000)
  throw new Error(`the fetched list looks wrong: only ${domains.length} domains`);
for (const domain of domains) {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
    throw new Error(`the fetched list holds a non-domain line: ${domain}`);
  }
}

const header = [
  "# Disposable email domains, vendored for the risk sweep (services/risk.ts).",
  "# Source: https://github.com/disposable-email-domains/disposable-email-domains (disposable_email_blocklist.conf)",
  "# Licence: CC0 1.0 (public domain dedication).",
  `# Retrieved: ${new Date().toISOString().slice(0, 10)} with scripts/refresh-disposable-domains.mjs`,
  "# Loaded lazily by the sweep only; keep it out of every bundle that serves pages.",
  "",
].join("\n");

mkdirSync(fileURLToPath(new URL("../src/server/services/data/", import.meta.url)), {
  recursive: true,
});
writeFileSync(target, `${header}${domains.join("\n")}\n`);
console.info(`wrote ${domains.length} domains to ${target}`);
