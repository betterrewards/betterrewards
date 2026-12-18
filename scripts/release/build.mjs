// Builds a release's files into dist/release/ (used by .github/workflows/release.yml, works
// locally too):
//
//   betterrewards-worker-<version>.tar.gz  the Cloudflare Worker, prebuilt: server/ (ES modules,
//                                          entry server/index.js, whose default export has fetch
//                                          and scheduled) and client/ (static assets), with
//                                          manifest.json. A host imports server/index.js from its
//                                          own Worker entry and serves client/ as assets.
//   openapi.json                           the Admin API's OpenAPI document
//   SHA256SUMS                             checksums of both
//
//   node scripts/release/build.mjs <version>     e.g. 0.1.0 (a leading v is dropped)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const version = (process.argv[2] ?? "").replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("usage: node scripts/release/build.mjs <version>   (e.g. 0.1.0)");
  process.exit(2);
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const app = `${root}apps/app`;
const out = `${root}dist/release`;
const name = `betterrewards-worker-${version}`;
const stage = `${out}/${name}`;

const run = (command, args, cwd, env = {}) =>
  execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
const capture = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// The app's workspace packages (core, plugins, the web snippet) are imported from their builds.
run(
  "pnpm",
  ["--filter", "@betterrewards/app^...", "-r", "--workspace-concurrency=1", "build"],
  root,
);
run("node", ["scripts/copy-snippet.mjs"], app);
rmSync(`${app}/dist`, { recursive: true, force: true });
run("pnpm", ["exec", "vite", "build"], app, {
  BR_TARGET: "cloudflare",
  WRANGLER_CONFIG: `${root}scripts/release/wrangler.jsonc`,
});

cpSync(`${app}/dist/server`, `${stage}/server`, { recursive: true });
cpSync(`${app}/dist/client`, `${stage}/client`, { recursive: true });
// The generated deploy config names this build's config file; a host writes its own.
rmSync(`${stage}/server/wrangler.json`);
rmSync(`${stage}/server/.dev.vars`, { force: true });

const wrangler = JSON.parse(
  readFileSync(`${root}scripts/release/wrangler.jsonc`, "utf8").replace(/^\s*\/\/.*$/gm, ""),
);
const manifest = {
  name: "betterrewards-worker",
  version,
  commit: capture("git", ["rev-parse", "HEAD"], root).trim(),
  entry: "server/index.js",
  assets: "client",
  // The host's Worker needs at least these.
  compatibility_date: wrangler.compatibility_date,
  compatibility_flags: wrangler.compatibility_flags,
};
writeFileSync(`${stage}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);

run("tar", ["-czf", `${name}.tar.gz`, "-C", stage, "."], out);
rmSync(stage, { recursive: true });
writeFileSync(`${out}/openapi.json`, capture("pnpm", ["exec", "tsx", "scripts/openapi.ts"], app));

const sha256 = (file) =>
  createHash("sha256")
    .update(readFileSync(`${out}/${file}`))
    .digest("hex");
const files = [`${name}.tar.gz`, "openapi.json"];
writeFileSync(`${out}/SHA256SUMS`, files.map((file) => `${sha256(file)}  ${file}\n`).join(""));
console.info(`release ${version} in dist/release`);
