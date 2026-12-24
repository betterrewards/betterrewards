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
import { ConfirmIdentityDialog } from "~/components/confirm-identity";
import { THEME_BOOT_SCRIPT } from "~/components/theme";
import { Toaster } from "~/components/ui/sonner";
import { FormValidation } from "~/components/form-validation";
import { useResolvedLocale } from "~/i18n/client-locale";
import { getLocale } from "~/i18n/locale";
import { MESSAGES } from "~/i18n/messages";
import { getBrand, getHostingEnv } from "~/server/fns/session";
import appCss from "~/styles/app.css?url";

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
      // The company's logo once the owner has set one (unless the hosting plan keeps the default,
      // CUSTOM_FAVICON=false), else the better rewards icon (an ink tile,
      // outlined in dark browsers; the same file as betterrewards.network's).
      loaderData?.brand.logoUrl && loaderData.hosting.customFavicon
        ? { rel: "icon", href: loaderData.brand.logoUrl }
        : { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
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
      <ConfirmIdentityDialog />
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
