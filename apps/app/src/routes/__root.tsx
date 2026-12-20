import {
  createRootRoute,
  ErrorComponent,
  HeadContent,
  Outlet,
  Scripts,
  rootRouteId,
  useMatch,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { THEME_BOOT_SCRIPT } from "~/components/theme";
import { Toaster } from "~/components/ui/sonner";
import { FormValidation } from "~/components/form-validation";
import { useResolvedLocale } from "~/i18n/client-locale";
import { getLocale } from "~/i18n/locale";
import { MESSAGES } from "~/i18n/messages";
import { getBrand, getHostingEnv } from "~/server/fns/session";
import appCss from "~/styles/app.css?url";

/** A letter tile: the company's initial once the owner has named it, else the product's "b". */
function letterFavicon(name: string): string {
  const letter = Array.from(name.trim())[0] ?? "b";
  const escaped = letter.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='#1c2bb5'/><text x='16' y='22' text-anchor='middle' font-family='-apple-system,Segoe UI,Helvetica,Arial,sans-serif' font-weight='600' font-size='20' fill='#fcebd2'>${escaped}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const Route = createRootRoute({
  loader: async () => {
    const [locale, brand, hosting] = await Promise.all([getLocale(), getBrand(), getHostingEnv()]);
    return { locale, brand, hosting };
  },
  head: ({ loaderData }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "robots", content: "noindex" },
      { title: loaderData?.brand.name || "betterrewards" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      // The company's logo once the owner has set one.
      loaderData?.brand.logoUrl
        ? { rel: "icon", href: loaderData.brand.logoUrl }
        : { rel: "icon", type: "image/svg+xml", href: letterFavicon(loaderData?.brand.name ?? "") },
    ],
  }),
  headers: () => ({ "cache-control": "private, no-store" }),
  shellComponent: RootDocument,
  component: RootComponent,
  // A failed root loader has no translations yet, so the translated error page cannot render.
  errorComponent: ErrorComponent,
});

function RootComponent() {
  const { locale: serverLocale } = Route.useLoaderData();
  const locale = useResolvedLocale(serverLocale);
  return (
    <IntlProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC">
      <Outlet />
      <Toaster />
      <FormValidation />
    </IntlProvider>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  // The root loader's locale; a failed loader leaves no data, so fall back to English.
  const serverLocale = useMatch({ from: rootRouteId, shouldThrow: false })?.loaderData?.locale;
  const locale = useResolvedLocale(serverLocale ?? "en");
  return (
    <html lang={locale === "zh" ? "zh-CN" : "en"} suppressHydrationWarning>
      <head>
        {/* Applies the saved light/dark theme before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
