import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { useTranslations } from "use-intl";
import { BrandMark, useBrand } from "~/components/brand";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { authClient } from "~/lib/auth-client";
import { errorMessage } from "~/lib/format";
import { getLoginOptions } from "~/server/fns/session";

export const Route = createFileRoute("/login")({
  validateSearch: z.object({
    next: z.string().startsWith("/").optional(),
    /** Prefilled after a network partner shared their details (see /api/network/consent). */
    email: z.email().optional(),
    linked: z.literal("1").optional(),
  }),
  loader: () => getLoginOptions(),
  component: LoginPage,
});

function LoginPage() {
  const t = useTranslations("login");
  const options = Route.useLoaderData();
  const brand = useBrand();
  const { next, email: suggestedEmail, linked } = Route.useSearch();
  const [email, setEmail] = useState(suggestedEmail ?? "");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const callbackURL = next ?? "/";

  return (
    <main className="force-light flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6">
        {brand.name ? (
          <div className="mb-4 font-display text-lg">
            <BrandMark />
          </div>
        ) : null}
        <h1 className="text-2xl">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {brand.name ? t("subtitleBrand", { name: brand.name }) : t("subtitle")}
        </p>
        {options.ownerMissing ? (
          <p className="mt-4 rounded-md border border-sun/40 bg-secondary p-3 text-xs">
            {t("ownerMissing")}{" "}
            <code className="font-mono">node worker/index.mjs create-owner you@example.com</code>
          </p>
        ) : null}
        {linked ? (
          <p className="mt-4 rounded-md border bg-muted p-3 text-sm">{t("linked")}</p>
        ) : null}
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
