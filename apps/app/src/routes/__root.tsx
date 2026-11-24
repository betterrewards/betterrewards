import {
  createRootRoute,
  ErrorComponent,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { THEME_BOOT_SCRIPT } from "~/components/theme";
import { Toaster } from "~/components/ui/sonner";
import { useResolvedLocale } from "~/i18n/client-locale";
import { getLocale } from "~/i18n/locale";
import { MESSAGES } from "~/i18n/messages";
import { getBrand } from "~/server/fns/session";
import appCss from "~/styles/app.css?url";

const FAVICON_DATA_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%231c2bb5'/%3E%3Ctext x='16' y='22' text-anchor='middle' font-family='Georgia,serif' font-weight='700' font-size='20' fill='%23fcebd2'%3Eb%3C/text%3E%3C/svg%3E";

export const Route = createRootRoute({
  loader: async () => {
    const [locale, brand] = await Promise.all([getLocale(), getBrand()]);
    return { locale, brand };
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
      { rel: "icon", type: "image/svg+xml", href: FAVICON_DATA_URL },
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
    </IntlProvider>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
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
