import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en, zh } from "~/i18n/messages";

// These checks replace prose in AGENTS.md/CONTRIBUTING.md. Each one fails with the action to take,
// so a new contributor (human or agent) learns the rule from the failure rather than a document.

const root = fileURLToPath(new URL("../../../../", import.meta.url));

function walk(dir: string, filter: (path: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (
      [
        "node_modules",
        ".git",
        "dist",
        ".output",
        ".vercel",
        ".wrangler",
        ".cloudflare",
        ".turbo",
        "coverage",
      ].includes(entry)
    ) {
      continue;
    }
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...walk(path, filter));
    else if (filter(path)) out.push(path);
  }
  return out;
}

const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => relative(root, path);

function flatKeys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    flatKeys(child, prefix ? `${prefix}.${key}` : key),
  );
}

describe("workspace boundaries", () => {
  it("keeps injected root instructions small", () => {
    // Intentionally tight: when we compared longer versions, agents did no better with more text
    // (docs/agent-text-audit.md in the git history). Grow it only for a mistake agents really make.
    expect(statSync(join(root, "AGENTS.md")).size).toBeLessThan(600);
  });

  it("keeps packages/core free of runtime dependencies", () => {
    const pkg = JSON.parse(read(join(root, "packages/core/package.json"))) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(pkg.devDependencies ?? {}).toEqual({});
  });

  it("keeps mobile SDK dependencies out of the server app", () => {
    const pkg = JSON.parse(read(join(root, "apps/app/package.json"))) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const dep of ["expo", "react-native"]) expect(all).not.toHaveProperty(dep);
  });

  it("registers every plugin as its own workspace package", () => {
    const dirs = walk(join(root, "plugins"), (path) => path.endsWith("package.json"));
    expect(dirs.length).toBeGreaterThanOrEqual(5);
    const names = dirs.map((path) => (JSON.parse(read(path)) as { name: string }).name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps billing and payout providers isolated from sibling provider folders", () => {
    const roots = [
      join(root, "apps/app/src/server/billing/providers"),
      join(root, "apps/app/src/server/payout-providers/providers"),
    ];
    const violations: string[] = [];
    for (const base of roots) {
      const providers = readdirSync(base).filter((entry) =>
        statSync(join(base, entry)).isDirectory(),
      );
      for (const provider of providers) {
        const siblings = providers.filter((other) => other !== provider);
        for (const file of walk(join(base, provider), (path) => path.endsWith(".ts"))) {
          const source = read(file);
          for (const sibling of siblings) {
            if (new RegExp(`from\\s+["']\\.\\./${sibling}(?:/|["'])`).test(source)) {
              violations.push(`${rel(file)} imports sibling provider ${sibling}`);
            }
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("integration boundaries", () => {
  // Core code reaches billing providers and payout channels only through their registries
  // (`billing/connectors.ts`, `payout-providers/registry.ts`) and the ports they implement, so a
  // provider changes in its own folder. Its own pages (components, routes) may import it.
  it("keeps provider folders out of core server code", () => {
    const providerFolder = /from\s+["'][^"']*(?:billing\/providers|payout-providers\/providers)\//;
    const core = walk(join(root, "apps/app/src/server"), (path) => path.endsWith(".ts")).filter(
      (file) =>
        !rel(file).startsWith("apps/app/src/server/billing/") &&
        !rel(file).startsWith("apps/app/src/server/payout-providers/"),
    );
    const offenders = core.filter((file) => providerFolder.test(read(file))).map(rel);
    expect(offenders).toEqual([]);
  });

  // The e2e suites (e2e/) and the store harnesses (scripts/) are typechecked against the app
  // (e2e/tsconfig.json, part of `pnpm typecheck`) and read its database through the Drizzle
  // schema in e2e/support, so a renamed table or a moved module fails the typecheck, not a live
  // run. This keeps them there: no SQL strings and no database client of their own.
  it("keeps e2e code on the typed database helpers", () => {
    const tsconfig = read(join(root, "e2e/tsconfig.json"));
    expect(tsconfig).toContain("../scripts/**/*.ts");
    const offenders: string[] = [];
    const files = [
      ...walk(join(root, "e2e"), (path) => /\.(?:ts|mjs)$/.test(path)),
      ...walk(join(root, "scripts"), (path) => /\.(?:ts|mjs)$/.test(path)),
    ].filter((file) => !rel(file).startsWith("e2e/support/"));
    for (const file of files) {
      const source = read(file);
      if (/["'`]\s*(?:select|update|insert into|delete from)\s/i.test(source)) {
        offenders.push(`${rel(file)} writes SQL by hand`);
      }
      if (/from\s+["'](?:pg|postgres)["']|\bpsql\b/.test(source)) {
        offenders.push(`${rel(file)} opens its own database connection`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("instance scope", () => {
  // A partner network, hosted console or directory reaches an instance only through the generic
  // Admin API, its webhooks and OIDC sign-in (docs/guides/admin-api.md). Code that talks to one
  // particular network, or a protocol package for it, does not come back into the instance.
  it("keeps partner-network code out of the instance", () => {
    const pattern =
      /@betterrewards\/protocol|packages\/protocol|\/api\/network\/|(?<![A-Z_])NETWORK_(?:URL|PRIVATE_KEY|REGISTRATION_CODE|SYNC_CRON|REPORT_CRON)|network_connection|networkConnection|network_applications/;
    const files = [
      ...walk(join(root, "apps"), (path) => /\.(?:ts|tsx|mjs|json)$/.test(path)),
      ...walk(join(root, "packages"), (path) => /\.(?:ts|tsx|json)$/.test(path)),
    ].filter(
      (file) =>
        !rel(file).includes("/db/migrations/") &&
        !rel(file).endsWith("repo-invariants.test.ts") &&
        !rel(file).endsWith("routeTree.gen.ts"),
    );
    const offenders = files.filter((file) => pattern.test(read(file))).map(rel);
    expect(offenders).toEqual([]);
  });
});

describe("generated files", () => {
  it("keeps the TanStack route tree generated, not hand-written", () => {
    const path = join(root, "apps/app/src/routeTree.gen.ts");
    const source = read(path);
    expect(source).toContain("automatically generated by TanStack Router");
    expect(source).toContain("@ts-nocheck");
    const imported = [...source.matchAll(/from '\.\/(routes\/[^']+)'/g)].map((match) => match[1]!);
    expect(imported.length).toBeGreaterThan(10);
    for (const file of imported) {
      const base = join(root, "apps/app/src", file);
      const exists = [".tsx", ".ts"].some((ext) => {
        try {
          statSync(`${base}${ext}`);
          return true;
        } catch {
          return false;
        }
      });
      expect({ file, exists }).toEqual({ file, exists: true });
    }
  });

  it("keeps the Drizzle journal and the migration files in step", () => {
    const dir = join(root, "apps/app/src/server/db/migrations");
    const sql = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .toSorted();
    const journal = JSON.parse(read(join(dir, "meta/_journal.json"))) as {
      entries: { idx: number; tag: string; when: number }[];
    };
    expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual(sql);
    expect(journal.entries.map((entry) => entry.idx)).toEqual(sql.map((_, index) => index));
    // Each `when` after the one before: drizzle-kit and anyone running drizzle's own migrator
    // apply only what is newer than the newest applied migration. Write a migration's `when`
    // as the previous one plus a day, not today's clock.
    const backwards = journal.entries
      .filter((entry, index) => index > 0 && entry.when <= (journal.entries[index - 1]?.when ?? 0))
      .map((entry) => entry.tag);
    expect(backwards).toEqual([]);
  });
});

const codeLike = (text: string) =>
  /[=();]/.test(text) ||
  /^[a-z][\w]*\.[a-z]/.test(text) ||
  /^(Promise|Record|Array|Map|Set|Readonly|Partial|Pick|Omit|ReturnType|typeof|keyof)$/.test(text);

describe("bilingual UI", () => {
  it("keeps English and Chinese message keys identical", () => {
    expect(flatKeys(zh).toSorted()).toEqual(flatKeys(en).toSorted());
  });

  it("keeps user-visible text in the bilingual messages", () => {
    const files = walk(join(root, "apps/app/src"), (path) => path.endsWith(".tsx")).filter(
      // Vendored shadcn primitives stay generic; their labels come from the caller.
      (file) => !rel(file).startsWith("apps/app/src/components/ui/"),
    );
    const inline: Record<string, number> = {};
    const literals: string[] = [];
    for (const file of files) {
      const source = read(file);
      const count = source.match(/\bisZh\s*\?/g)?.length ?? 0;
      if (count > 0) inline[rel(file)] = count;
      for (const line of source.split("\n")) {
        const text = line.match(/>([^<>{}]*[A-Za-z][^<>{}]*)</)?.[1]?.trim();
        if (text && text.length >= 2 && !codeLike(text)) {
          literals.push(`${rel(file)}\t${text}`);
        }
      }
    }
    expect(inline).toEqual({});
    expect(literals.toSorted()).toEqual([]);
  });
});

describe("serverless safety", () => {
  it("creates database, queue and mail clients only inside the owning modules", () => {
    const allowed = new Set([
      "apps/app/src/server/context.ts",
      "apps/app/src/server/cloudflare.ts",
      "apps/app/src/server/db/index.ts",
      "apps/app/src/server/email/mailer.ts",
      "apps/app/src/server/queue.ts",
    ]);
    const files = walk(join(root, "apps/app/src"), (path) => path.endsWith(".ts"));
    const offenders: string[] = [];
    for (const file of files) {
      if (allowed.has(rel(file))) continue;
      for (const [index, line] of read(file).split("\n").entries()) {
        if (
          /^(?:export )?(?:const|let|var) \w+ = (?:createDatabase|createBoss|createTransport|new Pool|new PgBoss)\(/.test(
            line,
          )
        ) {
          offenders.push(`${rel(file)}:${index + 1}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("lists every piece of module-level server state with why it is safe in a shared isolate", () => {
    // A Cloudflare isolate runs many requests, possibly with different bindings (database,
    // secrets, address). State outside the request scope must be keyed by what it depends on,
    // hold nothing configuration-specific, or only run off Workers. Add a new entry here only
    // with that reason.
    const known = new Map([
      ["apps/app/src/server/context.ts:context", "Node only: Workers use the request scope"],
      ["apps/app/src/server/env.ts:cached", "Node only: Workers read the scope's env"],
      ["apps/app/src/server/url-safety.ts:pinnedFetch", "Node only: Workers use platform fetch"],
      [
        "apps/app/src/server/jobs/serverless.ts:inlineSchedulerTimer",
        "Node only (JOBS_MODE=inline)",
      ],
      ["apps/app/src/server/cloudflare.ts:configCache", "keyed by every binding and the address"],
      ["apps/app/src/server/cloudflare.ts:rememberedAppUrls", "keyed by database"],
      ["apps/app/src/server/cloudflare.ts:savedTrackingDomains", "keyed by database"],
      ["apps/app/src/server/cloudflare.ts:freshReadsChecked", "keyed by database"],
      ["apps/app/src/server/db/setup.ts:ready", "keyed by database and tenant"],
      ["apps/app/src/server/db/setup.ts:sharedChecked", "keyed by database and role"],
      [
        "apps/app/src/server/payout-providers/providers/paypal/client.ts:tokenCache",
        "keyed by mode, client id and secret",
      ],
      [
        "apps/app/src/server/billing/providers/stripe/clients.ts:stripeCache",
        "Node only: Workers use scopedStripe",
      ],
      ["apps/app/src/server/billing/providers/stripe/clients.ts:clientCache", "keyed by API key"],
      ["apps/app/src/server/billing/providers/stripe/clients.ts:verifier", "holds no credentials"],
      ["apps/app/src/server/billing/providers/stripe/clients.ts:scopedStripe", "keyed by scope"],
      [
        "apps/app/src/server/billing/providers/stripe/connector.ts:webhookVerifier",
        "holds no credentials",
      ],
    ]);
    const state =
      /^(?:export )?(?:let (\w+)|const (\w+)(?::[^=]+)? = new (?:Map|WeakMap|LruMap)\b|const (\w+)(?::[^=]+)? = new Set(?:<[^>]*>)?\(\))/;
    const found: string[] = [];
    for (const file of walk(join(root, "apps/app/src/server"), (path) => path.endsWith(".ts"))) {
      for (const line of read(file).split("\n")) {
        const match = state.exec(line);
        const name = match?.[1] ?? match?.[2] ?? match?.[3];
        if (name) found.push(`${rel(file)}:${name}`);
      }
    }
    const unlisted = found.filter((entry) => !known.has(entry));
    const gone = [...known.keys()].filter((entry) => !found.includes(entry));
    expect({ unlisted, gone }).toEqual({ unlisted: [], gone: [] });
  });
});

describe("documentation references", () => {
  it("keeps test data fictional", () => {
    const providerDomains = [
      "gmail.com",
      "googlemail.com",
      "iam.gserviceaccount.com",
      "neon.tech",
      "resend.dev",
      "hyperdrive.local",
    ];
    const fictional = (domain: string) =>
      ["example.com", "example.net", "example.org"].includes(domain) ||
      domain.endsWith(".example.com") ||
      domain.endsWith(".example.net") ||
      domain.endsWith(".example.org") ||
      domain.endsWith(".test") ||
      domain.endsWith(".example") ||
      providerDomains.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
    const dirs = [
      join(root, "apps/app/test"),
      join(root, "packages/core/test"),
      join(root, "packages/sdk/test"),
      join(root, "plugins"),
    ];
    const bad: string[] = [];
    for (const dir of dirs) {
      for (const file of walk(dir, (path) => path.endsWith(".ts"))) {
        for (const match of read(file).matchAll(/[\w.+-]+@([\w.-]+\.[a-z]{2,})/gi)) {
          const domain = match[1]!.toLowerCase();
          if (!fictional(domain)) bad.push(`${rel(file)}: ${domain}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("only documents pnpm scripts that exist", () => {
    const scripts = new Set<string>();
    for (const manifest of walk(root, (path) => path.endsWith("package.json"))) {
      if (manifest.includes("node_modules")) continue;
      const pkg = JSON.parse(read(manifest)) as { scripts?: Record<string, string> };
      for (const name of Object.keys(pkg.scripts ?? {})) scripts.add(name);
    }
    const builtins = new Set(["install", "exec", "dlx", "create", "add", "remove", "update"]);
    const docs = ["AGENTS.md", "CONTRIBUTING.md", "README.md"].map((name) => join(root, name));
    const missing: string[] = [];
    for (const doc of docs) {
      for (const match of read(doc).matchAll(/\bpnpm(?: --filter \S+)? ([a-z][\w:.-]*)/g)) {
        const name = match[1]!.replace(/[.,;)]$/, "");
        if (!builtins.has(name) && !scripts.has(name)) missing.push(`${rel(doc)}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

// Slice from the `{` at `open` to its matching `}`, skipping braces inside strings and comments
// so a className or template literal in the handler cannot unbalance the count.
function balanced(source: string, open: number): string {
  let depth = 0;
  let quote = "";
  for (let i = open; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1] ?? "";
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return source.slice(open);
}

// The expression of an `onKey*={...}` attribute; a bare identifier resolves to its same-file
// definition when there is one (an imported handler is out of this file's reach).
function handlerBody(source: string, expr: string): string {
  const inner = expr.trim();
  const trimmed = (
    inner.startsWith("{") && inner.endsWith("}") ? inner.slice(1, -1) : inner
  ).trim();
  if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(trimmed)) return trimmed;
  const name = trimmed.split(".").at(-1)!;
  const def = new RegExp(
    `(?:function\\s+${name}\\b|(?:const|let|var)\\s+${name}(?:\\s*:[^=]+)?\\s*=|\\b${name}\\s*=\\s*(?:async\\s*)?\\()`,
  );
  const at = def.exec(source)?.index;
  if (at === undefined) return "";
  const rest = source.slice(at);
  const arrow = rest.indexOf("=>");
  const brace = rest.indexOf("{", arrow === -1 ? 0 : arrow);
  return brace === -1 ? "" : balanced(source, at + brace);
}

describe("IME-safe Enter handling", () => {
  it("never acts on Enter while an IME composition is in progress", () => {
    const files = walk(join(root, "apps/app/src"), (path) => path.endsWith(".tsx"));
    const offenders: string[] = [];
    for (const file of files) {
      const source = read(file);
      for (const match of source.matchAll(/\bonKey(?:Down|Up|Press)\s*=\s*\{/g)) {
        const open = match.index + match[0].length - 1;
        const body = handlerBody(source, balanced(source, open));
        const checksEnter = /["'`](?:Enter|NumpadEnter)["'`]/.test(body);
        const imeSafe = /isComposing|keyCode[^;\n]*\b229\b/.test(body);
        if (checksEnter && !imeSafe) {
          offenders.push(`${rel(file)}:${source.slice(0, match.index).split("\n").length}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
