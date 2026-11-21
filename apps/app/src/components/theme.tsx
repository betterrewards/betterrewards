import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { Button } from "~/components/ui/button";

export type Theme = "light" | "dark" | "system";

const STORAGE_KEY = "theme";

/**
 * Inline script for <head>: applies the saved theme before first paint, so a dark-mode user
 * never sees a light flash. Mirrors applyTheme below.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem("${STORAGE_KEY}");var d=t==="dark"||((!t||t==="system")&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);document.documentElement.style.colorScheme=d?"dark":"light"}catch(e){}})()`;

function readTheme(): Theme {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

function applyTheme(theme: Theme): void {
  const dark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

const CHANGE_EVENT = "better-rewards:theme";

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const NEXT: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" };
const ICONS = { light: Sun, dark: Moon, system: Monitor } as const;

/** Cycles system → light → dark. The choice is remembered in this browser. */
export function ThemeToggle(props: { labels: Record<Theme, string> }) {
  // The server renders "system"; the browser reads the saved choice after hydration.
  const theme = useSyncExternalStore(subscribe, readTheme, () => "system" as const);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readTheme() === "system") applyTheme("system");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const Icon = ICONS[theme];
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-sm"
      aria-label={props.labels[theme]}
      title={props.labels[theme]}
      onClick={() => {
        const next = NEXT[theme];
        try {
          window.localStorage.setItem(STORAGE_KEY, next);
        } catch {
          // Private mode: the choice just isn't remembered.
        }
        applyTheme(next);
        window.dispatchEvent(new Event(CHANGE_EVENT));
      }}
    >
      <Icon className="size-4" />
    </Button>
  );
}
