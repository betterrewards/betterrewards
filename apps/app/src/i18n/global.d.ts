import type { en } from "./messages";

// Type the translation keys against the English messages so a missing or mistyped key
// fails `pnpm typecheck` instead of rendering as raw `namespace.key` text at runtime.
declare module "use-intl" {
  interface AppConfig {
    Messages: typeof en;
  }
}
