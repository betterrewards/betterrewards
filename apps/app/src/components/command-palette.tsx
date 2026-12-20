import { Link } from "@tanstack/react-router";
import { Search, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import type { NavGroup } from "~/components/app-shell";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

/**
 * One row in the palette: a sidebar destination ("Go to") or a search result. Internal rows link
 * by `to` (a concrete path, plus `search` when the page reads it); external rows (`href`, e.g. a
 * program in another instance's portal) open in a new tab.
 */
export type PaletteItem = {
  id: string;
  label: string;
  detail?: string;
  icon?: LucideIcon;
  to?: string;
  search?: Record<string, unknown>;
  href?: string;
};

export type PaletteGroup = { id: string; heading: string; items: PaletteItem[] };

/** Server search behind the palette, debounced by the palette itself; at most 8 rows per group. */
export type PaletteSearcher = (query: string) => Promise<PaletteGroup[]>;

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "");
}

const noSubscription = () => () => {};

/**
 * The shortcut hint for the trigger: `null` on the server (and for the hydration render, so SSR
 * agrees), then "⌘K" on Apple platforms and "Ctrl K" elsewhere.
 */
export function useCommandShortcutHint(): string | null {
  return useSyncExternalStore(
    noSubscription,
    () => (isMacPlatform() ? "⌘K" : "Ctrl K"),
    () => null,
  );
}

/** ⌘K on macOS, Ctrl+K elsewhere. Plain "k" never matches, on either platform. */
export function isCommandShortcut(
  event: { key: string; metaKey: boolean; ctrlKey: boolean },
  mac: boolean,
): boolean {
  if (event.key.toLowerCase() !== "k") return false;
  return mac ? event.metaKey : event.ctrlKey;
}

export function CommandPalette({
  open,
  onOpenChange,
  nav,
  searcher,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nav: NavGroup[];
  searcher?: PaletteSearcher;
}) {
  const t = useTranslations("palette");
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  // ⌘K / Ctrl+K opens the palette from anywhere (it is not a typing key, so inputs do not block
  // it), and toggles it closed while open. Esc is the Radix dialog's own close.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      if (!isCommandShortcut(event, isMacPlatform())) return;
      event.preventDefault();
      onOpenChange(!openRef.current);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogTitle className="sr-only">{t("title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("searchButton")}</DialogDescription>
        <PaletteBody nav={nav} searcher={searcher} onOpenChange={onOpenChange} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The dialog's contents. Radix unmounts it on close, so every open starts with a clean query and
 * the first row active — no reset bookkeeping.
 */
function PaletteBody({
  nav,
  searcher,
  onOpenChange,
}: {
  nav: NavGroup[];
  searcher?: PaletteSearcher;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("palette");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PaletteGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const requestRef = useRef(0);
  const searcherRef = useRef(searcher);
  useEffect(() => {
    searcherRef.current = searcher;
  }, [searcher]);
  const itemRefs = useRef(new Map<string, HTMLElement>());
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const listboxId = `palette-listbox-${uid}`;
  const inputId = `palette-input-${uid}`;

  const needle = query.trim().toLowerCase();
  // Debounced server search (~150ms); a newer keystroke invalidates the in-flight request, so a
  // slow answer can never overwrite a fresher one.
  useEffect(() => {
    const currentSearcher = searcherRef.current;
    if (!needle || !currentSearcher) {
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      const ticket = ++requestRef.current;
      currentSearcher(needle)
        .then((groups) => {
          if (ticket !== requestRef.current) return;
          setResults(groups.map((group) => ({ ...group, items: group.items.slice(0, 8) })));
          setLoading(false);
        })
        .catch(() => {
          if (ticket !== requestRef.current) return;
          setResults([]);
          setLoading(false);
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      requestRef.current += 1;
    };
  }, [needle]);

  const navItems: PaletteItem[] = nav
    .flatMap((group) => group.items)
    .filter((item) => !needle || item.label.toLowerCase().includes(needle))
    .map((item) => ({
      id: `nav:${item.to}`,
      label: item.label,
      icon: item.icon,
      to: item.to,
    }));
  const groups: PaletteGroup[] = [
    ...(navItems.length > 0 ? [{ id: "go-to", heading: t("goTo"), items: navItems }] : []),
    ...results.filter((group) => group.items.length > 0),
  ].filter((group) => group.items.length > 0);
  const flat = groups.flatMap((group) => group.items);
  const indexById = new Map(flat.map((item, index) => [item.id, index]));
  const activeIndex = flat.length > 0 ? Math.min(active, flat.length - 1) : 0;
  const activeItem = flat[activeIndex];
  const optionId = (index: number) => `palette-option-${uid}-${index}`;

  useEffect(() => {
    if (!activeItem) return undefined;
    itemRefs.current.get(activeItem.id)?.scrollIntoView({ block: "nearest" });
    return undefined;
  }, [activeItem, itemRefs]);

  const showEmpty = needle.length > 0 && flat.length === 0 && !loading;

  return (
    <>
      <div className="relative flex items-center border-b">
        <Search
          className="pointer-events-none absolute left-4 size-4 text-muted-foreground"
          aria-hidden
        />
        <Input
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={true}
          aria-controls={listboxId}
          aria-activedescendant={activeItem ? optionId(activeIndex) : undefined}
          aria-autocomplete="list"
          aria-label={t("title")}
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder={t("searchButton")}
          className="h-12 rounded-none border-0 pr-4 pl-11 shadow-none focus-visible:ring-0"
          onChange={(event) => {
            setQuery(event.target.value);
            setResults([]);
            setActive(0);
            setLoading(Boolean(searcherRef.current && event.target.value.trim()));
          }}
          onKeyDown={(event) => {
            // IME: Enter confirms the composition candidate; it must never open a row.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (flat.length > 0) setActive((index) => (index + 1) % flat.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              if (flat.length > 0) setActive((index) => (index - 1 + flat.length) % flat.length);
            } else if (event.key === "Home") {
              event.preventDefault();
              setActive(0);
            } else if (event.key === "End") {
              event.preventDefault();
              if (flat.length > 0) setActive(flat.length - 1);
            } else if (event.key === "Enter") {
              const item = flat[Math.min(active, flat.length - 1)];
              if (item) {
                event.preventDefault();
                itemRefs.current.get(item.id)?.click();
              }
            }
          }}
        />
      </div>
      {showEmpty ? (
        <div className="px-4 py-10 text-center">
          <p className="m-0 text-sm text-foreground">{t("noResults", { query: query.trim() })}</p>
          <p className="mt-1.5 text-xs text-muted-foreground">{t("noResultsHint")}</p>
        </div>
      ) : (
        <div
          id={listboxId}
          role="listbox"
          aria-labelledby={inputId}
          className="max-h-[min(60dvh,360px)] overflow-y-auto p-1.5"
        >
          {groups.map((group) => {
            const headingId = `palette-heading-${uid}-${group.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
            return (
              <div key={group.id} role="group" aria-labelledby={headingId}>
                <div
                  id={headingId}
                  className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted-foreground"
                >
                  {group.heading}
                </div>
                {group.items.map((item) => {
                  const index = indexById.get(item.id) ?? 0;
                  const isActive = index === activeIndex;
                  const className = cn(
                    "relative flex min-h-11 items-center gap-2.5 rounded-md px-2.5 py-2 text-left outline-none",
                    isActive ? "bg-accent text-accent-foreground" : "text-foreground",
                  );
                  const shared = {
                    role: "option" as const,
                    "aria-selected": isActive,
                    id: optionId(index),
                    tabIndex: -1,
                    onMouseEnter: () => setActive(index),
                    onClick: () => onOpenChange(false),
                    ref: (element: HTMLElement | null) => {
                      if (element) itemRefs.current.set(item.id, element);
                      else itemRefs.current.delete(item.id);
                    },
                  };
                  const body = (
                    <>
                      {item.icon ? <item.icon className="size-4 flex-none" aria-hidden /> : null}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{item.label}</span>
                        {item.detail ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {item.detail}
                          </span>
                        ) : null}
                      </span>
                    </>
                  );
                  return item.href ? (
                    <a
                      key={item.id}
                      href={item.href}
                      target="_blank"
                      rel="noreferrer"
                      className={className}
                      {...shared}
                    >
                      {body}
                    </a>
                  ) : (
                    <Link
                      key={item.id}
                      to={item.to ?? "/"}
                      search={item.search}
                      className={className}
                      {...shared}
                    >
                      {body}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
