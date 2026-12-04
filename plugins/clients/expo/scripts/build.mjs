import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(pkgDir, "dist");

rmSync(distDir, { recursive: true, force: true });

for (const config of ["tsconfig.esm.json", "tsconfig.cjs.json", "tsconfig.plugin.json"]) {
  execFileSync("pnpm", ["exec", "tsc", "-p", config], {
    cwd: pkgDir,
    stdio: "inherit",
  });
}

writeFileSync(resolve(distDir, "esm", "package.json"), '{\n  "type": "module"\n}\n');
writeFileSync(resolve(distDir, "cjs", "package.json"), '{\n  "type": "commonjs"\n}\n');
writeFileSync(resolve(distDir, "plugin", "package.json"), '{\n  "type": "commonjs"\n}\n');
