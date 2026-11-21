#!/usr/bin/env node
// Fails if the predecessor project's name or domain appears anywhere outside docs/migration/.
// Runs as part of `pnpm lint` and in CI.
import { execFileSync } from "node:child_process";

// Built from parts so this file does not match itself.
const name = ["l", "y", "m"].join("");
const patterns = [name, `${name}.sh`];
const regex = `(${patterns.map((p) => p.replace(".", "\\.")).join("|")})`;

let output = "";
try {
  output = execFileSync(
    "git",
    [
      "grep",
      "--untracked",
      "-n",
      "-w",
      "-i",
      "-I",
      "-E",
      regex,
      "--",
      ".",
      ":(exclude)docs/migration/**",
    ],
    { encoding: "utf8" },
  );
} catch (error) {
  // git grep exits 1 when nothing matches.
  if (error.status === 1) process.exit(0);
  throw error;
}

if (output.trim()) {
  console.error(`Predecessor branding found outside docs/migration/:\n${output}`);
  process.exit(1);
}
