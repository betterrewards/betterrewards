// Builds the app as a prebuilt Cloudflare Worker for hosts that wrap it in a Worker of their own
// (betterrewards.network builds it from a pinned commit), into dist/worker/:
//
//   betterrewards-worker.tar.gz  server/ (ES modules, entry server/index.js, whose default export
//                                has fetch and scheduled), client/ (static assets) and
//                                manifest.json. A host imports server/index.js from its own
//                                Worker entry and serves client/ as assets.
//   openapi.json                 the Admin API's OpenAPI document
//
//   node scripts/worker/build.mjs     (after pnpm install)
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const app = `${root}apps/app`;
const out = `${root}dist/worker`;
const stage = `${out}/stage`;
const config = `${root}scripts/worker/wrangler.jsonc`;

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
run("pnpm", ["exec", "vite", "build"], app, { BR_TARGET: "cloudflare", WRANGLER_CONFIG: config });

// The Worker serves only client/ as assets, so every stylesheet the server renders a link to
// must be there. Tailwind builds each environment's CSS from what it sees; if its source scan
// finds nothing (a checkout under node_modules, say), client and server CSS differ and pages
// load unstyled.
const clientAssets = new Set(readdirSync(`${app}/dist/client/assets`));
const missing = readdirSync(`${app}/dist/server/assets`).filter(
  (name) => name.endsWith(".css") && !clientAssets.has(name),
);
if (missing.length > 0) {
  throw new Error(
    `server stylesheets missing from client/assets: ${missing.join(", ")} (Tailwind scanned different sources for the client and server builds)`,
  );
}

cpSync(`${app}/dist/server`, `${stage}/server`, { recursive: true });
cpSync(`${app}/dist/client`, `${stage}/client`, { recursive: true });
// The generated deploy config names this build's config file; a host writes its own.
rmSync(`${stage}/server/wrangler.json`);
rmSync(`${stage}/server/.dev.vars`, { force: true });

// JSONC: drop the comment lines and trailing commas.
const wrangler = JSON.parse(
  readFileSync(config, "utf8")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*[}\]])/g, "$1"),
);
const manifest = {
  name: "betterrewards-worker",
  commit: capture("git", ["rev-parse", "HEAD"], root).trim(),
  // Built from a working tree with uncommitted changes: not exactly that commit.
  dirty: capture("git", ["status", "--porcelain"], root).trim() !== "",
  entry: "server/index.js",
  assets: "client",
  // The host's Worker needs at least these.
  compatibility_date: wrangler.compatibility_date,
  compatibility_flags: wrangler.compatibility_flags,
};
writeFileSync(`${stage}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);

run("tar", ["-czf", "betterrewards-worker.tar.gz", "-C", stage, "."], out);
rmSync(stage, { recursive: true });
writeFileSync(`${out}/openapi.json`, capture("pnpm", ["exec", "tsx", "scripts/openapi.ts"], app));
console.info(
  `worker ${manifest.commit.slice(0, 7)}${manifest.dirty ? "+dirty" : ""} in dist/worker`,
);
