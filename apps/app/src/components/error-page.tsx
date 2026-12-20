import { type ErrorComponentProps, Link, Navigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "~/components/ui/button";
import { SIGN_IN_REQUIRED } from "~/lib/auth-errors";

function Message(props: { title: string; body: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="m-0 font-display text-[clamp(36px,5vw,56px)] leading-none text-foreground">
        {props.title}
      </h1>
      <p className="m-0 max-w-[420px] text-sm text-muted-foreground">{props.body}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">{props.children}</div>
    </main>
  );
}

export function NotFoundPage() {
  const t = useTranslations("errors");
  return (
    <Message title={t("notFoundTitle")} body={t("notFoundBody")}>
      <Button asChild>
        <Link to="/">{t("home")}</Link>
      </Button>
    </Message>
  );
}

/** The session ended while the visitor moved between pages: sign in, then come back here. */
function SignInAgain() {
  const router = useRouter();
  // The page that failed, read once: while the redirect runs, the location already is /login.
  const [next] = useState(() => router.state.location.href);
  return <Navigate to="/login" search={{ next }} replace />;
}

/**
 * Replaces the router's bare error text. Service "not found" errors read as a missing page; an
 * ended session goes to sign in (the layouts check the session only on entering them).
 */
export function ErrorPage({ error, reset }: ErrorComponentProps) {
  const t = useTranslations("errors");
  const router = useRouter();
  if (error instanceof Error && error.message === SIGN_IN_REQUIRED) return <SignInAgain />;
  if (error instanceof Error && error.message.endsWith(" not found")) return <NotFoundPage />;
  return (
    <Message title={t("errorTitle")} body={t("errorBody")}>
      <Button
        onClick={() => {
          reset();
          void router.invalidate();
        }}
      >
        {t("retry")}
      </Button>
      <Button asChild variant="outline">
        <Link to="/">{t("home")}</Link>
      </Button>
    </Message>
  );
}
