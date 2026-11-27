// Copies the browser snippet built by plugins/clients/web to public/v1/br.js (served by the app).
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../../../plugins/clients/web/dist/br.js", import.meta.url));
const target = fileURLToPath(new URL("../public/v1/br.js", import.meta.url));
if (!existsSync(source)) {
  console.error(
    "plugins/clients/web/dist/br.js is missing; run `pnpm --filter @betterrewards/web build`",
  );
  process.exit(1);
}
mkdirSync(fileURLToPath(new URL("../public/v1/", import.meta.url)), { recursive: true });
copyFileSync(source, target);
