import { createFileRoute, redirect } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { BrandMark } from "~/components/brand";
import { CodeForm } from "~/components/confirm-identity";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";
import { safeNextPath } from "~/lib/safe-redirect";
import { confirmFn, getPendingSignIn } from "~/server/fns/identity";
import { getViewer } from "~/server/fns/session";

// The second step of signing in, for accounts with an authenticator app. /login sends here.
export const Route = createFileRoute("/confirm")({
  validateSearch: z.object({ next: z.string().startsWith("/").optional().catch(undefined) }),
  beforeLoad: async ({ search }) => {
    const pending = await getPendingSignIn();
    if (pending) return { email: pending.email };
    if (await getViewer()) throw redirect({ href: safeNextPath(search.next) });
    throw redirect({ to: "/login", search: { next: search.next } });
  },
  component: ConfirmPage,
});

function ConfirmPage() {
  const t = useTranslations("confirmIdentity");
  const { email } = Route.useRouteContext();
  const { next } = Route.useSearch();
  return (
    <main className="force-light flex min-h-screen flex-col bg-background text-foreground">
      <div className="flex items-center justify-between px-6 pt-5 sm:px-8 lg:px-10">
        <BrandMark />
        <LocaleSwitcher />
      </div>
      <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center gap-6 px-6 py-8">
        <div className="grid gap-2">
          <h1 className="m-0 type-page">{t("signInTitle")}</h1>
          <p className="m-0 text-sm text-muted-foreground">{t("appLead")}</p>
          <p className="m-0 text-sm text-muted-foreground">{t("signingInAs", { email })}</p>
        </div>
        <CodeForm
          submitLabel={t("signIn")}
          submit={async (code) => {
            const { result } = await confirmFn({ data: { code } });
            // A full load: everything read so far was read as a visitor.
            if (result === "ok") window.location.assign(safeNextPath(next));
            return result;
          }}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              void authClient.signOut().then(() => window.location.assign("/login?signedOut=true"))
            }
          >
            {t("otherAccount")}
          </Button>
        </CodeForm>
        <p className="m-0 text-xs text-muted-foreground">{t("lostApp")}</p>
      </div>
    </main>
  );
}
