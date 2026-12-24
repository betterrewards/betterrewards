// Builds the app as a prebuilt Cloudflare Worker for hosts that wrap it in a Worker of their own
// (betterrewards.network builds it from the head of main), into dist/worker/:
//
//   betterrewards-worker.tar.gz  server/ (ES modules, entry server/index.js, whose default export
//                                has fetch and scheduled), client/ (static assets) and
//                                manifest.json. A host imports server/index.js from its own
//                                Worker entry and serves client/ as assets.
//   openapi.json                 the Admin API's OpenAPI document
//
//   node scripts/worker/build.mjs     (after pnpm install)
//
// apps/app/cloudflare.config.ts (a deployment's own) would put its settings into the build, so it
// must not exist here: the build then has the entry and runtime only (apps/app/vite.config.ts).
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const app = `${root}apps/app`;
const out = `${root}dist/worker`;
const stage = `${out}/stage`;
// The Build Output of @cloudflare/vite-plugin: the Worker's modules and its static assets.
const worker = `${app}/.cloudflare/output/v1/workers/default`;

if (existsSync(`${app}/cloudflare.config.ts`)) {
  throw new Error(
    "apps/app/cloudflare.config.ts exists: its settings would end up in the prebuilt Worker. Move it aside to build.",
  );
}

const run = (command, args, cwd, env = {}) =>
  execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
const capture = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// The app's workspace packages (core, plugins, the web snippet) are imported from their builds.
run(
  "pnpm",
  ["--filter", "@betterrewards/app^...", "-r", "--workspace-concurrency=1", "build"],
  root,
);
run("node", ["scripts/copy-snippet.mjs"], app);
rmSync(`${app}/dist`, { recursive: true, force: true });
rmSync(`${app}/.cloudflare/output`, { recursive: true, force: true });
run("pnpm", ["exec", "vite", "build"], app, { BR_TARGET: "cloudflare" });

// The Worker serves only its assets, so every stylesheet the server renders a link to must be
// there (the plugin moves the server's into them). Tailwind builds each environment's CSS from
// what it sees; if its source scan finds nothing (a checkout under node_modules, say), client and
// server CSS differ and pages load unstyled.
const stylesheets = (dir) =>
  existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".css")) : [];
const clientAssets = new Set(stylesheets(`${worker}/assets/assets`));
const missing = stylesheets(`${worker}/bundle/assets`).filter((name) => !clientAssets.has(name));
if (clientAssets.size === 0 || missing.length > 0) {
  throw new Error(
    `server stylesheets missing from the assets: ${missing.join(", ") || "no stylesheet at all"} (Tailwind scanned different sources for the client and server builds)`,
  );
}

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(`${worker}/bundle`, `${stage}/server`, { recursive: true });
cpSync(`${worker}/assets`, `${stage}/client`, { recursive: true });

// The entry and runtime the build was made for (apps/app/vite.config.ts).
const built = JSON.parse(readFileSync(`${worker}/worker.config.json`, "utf8"));
const manifest = {
  name: "betterrewards-worker",
  commit: capture("git", ["rev-parse", "HEAD"], root).trim(),
  // Built from a working tree with uncommitted changes: not exactly that commit.
  dirty: capture("git", ["status", "--porcelain"], root).trim() !== "",
  entry: "server/index.js",
  assets: "client",
  // The host's Worker needs at least these.
  compatibility_date: built.compatibilityDate,
  compatibility_flags: built.compatibilityFlags,
};
writeFileSync(`${stage}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);

run("tar", ["-czf", "betterrewards-worker.tar.gz", "-C", stage, "."], out);
rmSync(stage, { recursive: true });
writeFileSync(`${out}/openapi.json`, capture("pnpm", ["exec", "tsx", "scripts/openapi.ts"], app));
console.info(
  `worker ${manifest.commit.slice(0, 7)}${manifest.dirty ? "+dirty" : ""} in dist/worker`,
);
