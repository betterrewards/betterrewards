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
import { getLocale } from "~/i18n/locale";
import { MESSAGES } from "~/i18n/messages";
import { getBrand } from "~/server/fns/session";
import appCss from "~/styles/app.css?url";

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
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  headers: () => ({ "cache-control": "private, no-store" }),
  shellComponent: RootDocument,
  component: RootComponent,
  // A failed root loader has no translations yet, so the translated error page cannot render.
  errorComponent: ErrorComponent,
});

function RootComponent() {
  const { locale } = Route.useLoaderData();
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
