import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en, zh } from "~/i18n/messages";

// These checks replace prose in AGENTS.md/CONTRIBUTING.md. Each one fails with the action to take,
// so a new contributor (human or agent) learns the rule from the failure rather than a document.

const root = fileURLToPath(new URL("../../../", import.meta.url));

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
    // The truncation threshold is intentionally tight: the ablation found no score benefit from
    // more text. Grow this only with a transcript-backed reason.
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

  // The e2e scripts under scripts/ talk to Postgres with raw SQL and sit outside the typechecked
  // app, so a table rename (0031) does not break their compilation — only the run. Name the
  // retired tables/columns here whenever one is renamed away.
  it("keeps e2e scripts on the current billing table names", () => {
    const retired = [
      "stripe_products",
      "stripe_prices",
      "stripe_events",
      "billing_provider_events",
      "stripe_coupon_id",
      "stripe_promotion_code_id",
      "stripe_created_at",
      "program_eligible_products",
    ];
    const offenders: string[] = [];
    for (const file of walk(join(root, "scripts"), (path) => /\.(?:mjs|ts|sh)$/.test(path))) {
      for (const name of retired) {
        if (read(file).includes(name)) offenders.push(`${rel(file)} uses ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // The scripts share their psql/polling plumbing from scripts/_lib/runner.mjs; a private
  // copy of db()/waitFor/check() in one script is how the table renames drifted apart.
  it("keeps e2e scripts on the shared runner helpers", () => {
    const offenders: string[] = [];
    for (const file of walk(join(root, "scripts"), (path) => /\.(?:mjs|ts)$/.test(path))) {
      if (rel(file).startsWith("scripts/_lib/")) continue;
      const source = read(file);
      if (/const db = \(query/.test(source)) offenders.push(`${rel(file)} defines its own db()`);
      if (/async function waitFor/.test(source))
        offenders.push(`${rel(file)} defines its own waitFor()`);
    }
    expect(offenders).toEqual([]);
  });

  // Same blind spot for imports: the payouts sandbox scripts imported
  // `payout-providers/paypal` after it moved to `providers/paypal/client`.
  it("keeps e2e script relative imports resolvable", () => {
    const missing: string[] = [];
    const scriptFiles = walk(join(root, "scripts"), (path) => /\.(?:mjs|ts)$/.test(path));
    for (const file of scriptFiles) {
      for (const match of read(file).matchAll(/from\s+["'](\.[^"']+)["']/g)) {
        const spec = match[1]!;
        const base = join(file, "..", spec);
        const candidates = [
          base,
          `${base}.ts`,
          `${base}.mjs`,
          `${base}.js`,
          join(base, "index.ts"),
        ];
        if (
          !candidates.some((candidate) => {
            try {
              return statSync(candidate).isFile();
            } catch {
              return false;
            }
          })
        ) {
          missing.push(`${rel(file)} imports missing ${spec}`);
        }
      }
    }
    expect(missing).toEqual([]);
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
      entries: { idx: number; tag: string }[];
    };
    expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual(sql);
    expect(journal.entries.map((entry) => entry.idx)).toEqual(sql.map((_, index) => index));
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
      join(root, "packages/protocol/test"),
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
