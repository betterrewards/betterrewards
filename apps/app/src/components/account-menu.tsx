import { useRouter } from "@tanstack/react-router";
import { ChevronsUpDown, LogOut, Monitor, Moon, Sun } from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";
import { type ReactNode, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useTheme } from "~/components/theme";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { setClientLocale } from "~/i18n/client-locale";
import { setLocale } from "~/i18n/locale";
import { authClient } from "~/lib/auth-client";
import { cn } from "~/lib/utils";

const THEMES = [
  { value: "light", label: "themeLight", icon: Sun },
  { value: "dark", label: "themeDark", icon: Moon },
  { value: "system", label: "themeSystem", icon: Monitor },
] as const;

/** The person's photo; without one, or while it does not load, the first letter of the name on a tile. */
function AccountMark(props: { label: string; image?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const image = props.image && props.image !== failed ? props.image : null;
  return (
    <span
      aria-hidden="true"
      className="relative flex size-9 flex-none items-center justify-center overflow-hidden rounded-lg bg-secondary type-section text-foreground"
    >
      {props.label.charAt(0).toUpperCase()}
      {image ? (
        // Google serves its photos only to requests without a referrer.
        <img
          // It can fail before the page is hydrated, when nobody hears the error event.
          ref={(element) => {
            if (element?.complete && element.naturalWidth === 0) setFailed(image);
          }}
          onError={() => setFailed(image)}
          src={image}
          alt=""
          referrerPolicy="no-referrer"
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
    </span>
  );
}

/** One setting of the menu: its name, and every choice in view. Choosing keeps the menu open. */
function Choice<Value extends string>(props: {
  label: string;
  value: Value;
  onChange: (value: Value) => void;
  options: { value: Value; label: string; content: ReactNode }[];
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-1 pr-1 pl-2">
      <span aria-hidden className="text-sm">
        {props.label}
      </span>
      <Menu.RadioGroup
        aria-label={props.label}
        value={props.value}
        onValueChange={(value) => {
          const option = props.options.find((item) => item.value === value);
          if (option) props.onChange(option.value);
        }}
        className="flex rounded-md bg-muted p-0.5"
      >
        {props.options.map((option) => (
          <Menu.RadioItem
            key={option.value}
            value={option.value}
            aria-label={option.label}
            title={option.label}
            onSelect={(event) => event.preventDefault()}
            className="flex h-7 min-w-8 cursor-pointer items-center justify-center rounded-sm border border-transparent px-2 text-xs font-medium text-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50 data-[highlighted]:text-foreground data-[state=checked]:border-border data-[state=checked]:bg-background data-[state=checked]:text-foreground pointer-coarse:h-10 pointer-coarse:min-w-11"
          >
            {option.content}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </div>
  );
}

/**
 * The signed-in person, and everything that is about them rather than the page: language, theme
 * and signing out. A card at the bottom of the sidebar; on phones (`compact`) only the mark, in
 * the top corner.
 */
export function AccountMenu(props: {
  /** What the card shows: the person, or the workspace they act in. */
  label: string;
  detail: string;
  name?: string | null;
  image?: string | null;
  email: string;
  compact?: boolean;
  className?: string;
  /** The app's own items, between the person and the settings. */
  children?: ReactNode;
}) {
  const t = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();
  const [theme, setTheme] = useTheme();
  const name = props.name?.trim();

  return (
    <DropdownMenu>
      {props.compact ? (
        <DropdownMenuTrigger
          aria-label={t("accountMenu")}
          className={cn(
            "flex-none rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
            props.className,
          )}
        >
          <AccountMark label={props.label} image={props.image} />
        </DropdownMenuTrigger>
      ) : (
        <DropdownMenuTrigger
          title={props.label}
          className={cn(
            "flex w-full items-center gap-3 rounded-xl border border-sidebar-border bg-sidebar-primary p-2.5 text-left text-sidebar-primary-foreground transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-sidebar-accent",
            props.className,
          )}
        >
          <AccountMark label={props.label} image={props.image} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{props.label}</span>
            <span className="block truncate text-xs text-muted-foreground">{props.detail}</span>
          </span>
          <ChevronsUpDown className="size-4 flex-none text-muted-foreground" aria-hidden />
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent
        side={props.compact ? "bottom" : "right"}
        align="end"
        sideOffset={props.compact ? 8 : 14}
        collisionPadding={12}
        className="w-72 rounded-xl"
      >
        <div className="flex items-center gap-3 p-2">
          <AccountMark label={name || props.email} image={props.image} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold" title={name || props.email}>
              {name || props.email}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {name ? props.email : props.detail}
            </span>
          </span>
        </div>
        <DropdownMenuSeparator />
        {props.children}
        <Choice
          label={t("language")}
          value={locale === "zh" ? "zh" : "en"}
          onChange={(next) => {
            setClientLocale(next);
            void setLocale({ data: { locale: next } }).then(() => router.invalidate());
          }}
          options={[
            { value: "en", label: "English", content: "English" },
            { value: "zh", label: "中文", content: "中文" },
          ]}
        />
        <Choice
          label={t("theme")}
          value={theme}
          onChange={setTheme}
          options={THEMES.map((option) => ({
            value: option.value,
            label: t(option.label),
            content: <option.icon className="size-4" aria-hidden />,
          }))}
        />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            void authClient
              .signOut()
              .then(() => router.navigate({ to: "/login", search: { signedOut: true } }));
          }}
        >
          <LogOut aria-hidden />
          {t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
