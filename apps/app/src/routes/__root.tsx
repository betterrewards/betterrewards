import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { Toaster } from "~/components/ui/sonner";
import { getLocale } from "~/i18n/locale";
import { MESSAGES } from "~/i18n/messages";
import appCss from "~/styles/app.css?url";

export const Route = createRootRoute({
  loader: async () => ({ locale: await getLocale() }),
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "robots", content: "noindex" },
      { title: "better-rewards" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  headers: () => ({ "cache-control": "private, no-store" }),
  shellComponent: RootDocument,
  component: RootComponent,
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
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
