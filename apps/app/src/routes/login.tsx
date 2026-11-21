import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { useTranslations } from "use-intl";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { authClient } from "~/lib/auth-client";
import { errorMessage } from "~/lib/format";
import { getLoginOptions } from "~/server/fns/session";

export const Route = createFileRoute("/login")({
  validateSearch: z.object({ next: z.string().startsWith("/").optional() }),
  loader: () => getLoginOptions(),
  component: LoginPage,
});

function LoginPage() {
  const t = useTranslations("login");
  const options = Route.useLoaderData();
  const { next } = Route.useSearch();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const callbackURL = next ?? "/";

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        {state === "sent" ? (
          <p className="mt-6 rounded-md border bg-muted p-3 text-sm">{t("sent")}</p>
        ) : (
          <form
            className="mt-6 grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setState("sending");
              setError(null);
              void authClient.signIn
                .magicLink({ email, callbackURL })
                .then((result) => {
                  if (result.error) throw new Error(result.error.message);
                  setState("sent");
                })
                .catch((cause: unknown) => {
                  setError(errorMessage(cause));
                  setState("idle");
                });
            }}
          >
            <Label htmlFor="email">{t("emailLabel")}</Label>
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            <Button type="submit" disabled={state === "sending"}>
              {t("send")}
            </Button>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
          </form>
        )}
        {options.google ? (
          <Button
            variant="outline"
            className="mt-3 w-full"
            onClick={() => void authClient.signIn.social({ provider: "google", callbackURL })}
          >
            {t("google")}
          </Button>
        ) : null}
      </div>
    </main>
  );
}
