import { createFileRoute, redirect } from "@tanstack/react-router";
import { ArrowRight, CheckCircle2, ChevronLeft, Link2, LoaderCircle, RotateCw } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { BrandMark, useBrand } from "~/components/brand";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { LoginPreview } from "~/components/login-preview";
import {
  isBetterRewardsOidc,
  OidcButton,
  oidcDisplayName,
  OidcMessage,
  startOidcSignIn,
} from "~/components/oidc-sign-in";
import { PoweredByFooter } from "~/components/powered-by";
import { ButtonSpinner, useHydrated } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";
import { errorMessage } from "~/lib/format";
import { safeNextPath } from "~/lib/safe-redirect";
import { cn } from "~/lib/utils";
import { getPendingSignIn } from "~/server/fns/identity";
import { getLoginOptions, getViewer } from "~/server/fns/session";

const noLinkSubscription = () => () => {};
/** Back from a failed sign-in: "sso" from the OIDC provider, anything else from an email link. */
const readLinkError = () => {
  const error = new URLSearchParams(window.location.search).get("error");
  return error === null ? null : error === "sso" ? "sso" : "link";
};

export const Route = createFileRoute("/login")({
  validateSearch: z.object({
    // A malformed link falls back to a plain sign-in instead of an error page.
    next: z.string().startsWith("/").optional().catch(undefined),
    /** Prefills the address, e.g. from a link in an email sent to it. */
    email: z.email().optional().catch(undefined),
    /** Starts the OIDC sign-in at once, for a link from the provider's own site. */
    provider: z.literal("oidc").optional().catch(undefined),
    /** Just signed out: with a single way in, going there at once would sign them back in. */
    signedOut: z.boolean().optional().catch(undefined),
  }),
  beforeLoad: async ({ search }) => {
    const viewer = await getViewer();
    if (!viewer) {
      if (await getPendingSignIn()) {
        throw redirect({ to: "/confirm", search: { next: search.next } });
      }
      return;
    }
    // A link meant for another account must still allow switching.
    if (search.email && search.email.toLowerCase() !== viewer.email.toLowerCase()) return;
    throw redirect({ href: safeNextPath(search.next) });
  },
  loader: () => getLoginOptions(),
  component: LoginPage,
});

const LAST_METHOD_KEY = "br-last-sign-in";
const noSubscription = () => () => {};

/** A per-browser convenience: which way this person signed in last. */
function readLastMethod(): string | null {
  try {
    return window.localStorage.getItem(LAST_METHOD_KEY);
  } catch {
    return null;
  }
}

function rememberMethod(method: "google" | "oidc" | "email") {
  try {
    window.localStorage.setItem(LAST_METHOD_KEY, method);
  } catch {
    // Private windows may refuse storage; the badge is only a convenience.
  }
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-5 flex-none" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.7-.4-3.9z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.7-.4-3.9z"
      />
    </svg>
  );
}

function LoginPage() {
  const t = useTranslations("login");
  const options = Route.useLoaderData();
  // Nobody owns this instance yet: whoever reads this page is setting it up, not a partner.
  const setup = options.owner !== "present";
  const { next, email: suggestedEmail, provider, signedOut } = Route.useSearch();
  // An application to a program may start on this page too, even when only the team works here.
  const team = options.teamOnly && !/^\/(join|portal)\b/.test(next ?? "");
  const brand = useBrand();
  // Sign-in is client-wired (magic link / social): until hydration the buttons must not
  // submit natively, which would reload the page and silently send no email.
  const hydrated = useHydrated();
  const lastMethod = useSyncExternalStore(noSubscription, readLastMethod, () => null);
  const [email, setEmail] = useState(suggestedEmail ?? options.hintEmail ?? "");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [resendCooldown, setResendCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const LINK_ERROR = t("linkExpired");
  // Back from an expired or already used sign-in link (better-auth adds ?error=…): say so,
  // instead of showing the same form again as if nothing happened.
  const linkError = useSyncExternalStore(noLinkSubscription, readLinkError, () => null);
  const oidcLabel = options.oidc;
  const ssoError =
    options.oidcOnly && oidcLabel
      ? t("ssoOnlyFailed", { provider: oidcDisplayName(oidcLabel) })
      : t("ssoFailed");
  const shownError =
    error ??
    (linkError && state === "idle"
      ? linkError === "sso" || options.oidcOnly
        ? ssoError
        : LINK_ERROR
      : null);
  // Only same-app relative paths; blocks "//host", "/\host", and control characters.
  const callbackURL = safeNextPath(next);
  const oidcFirst = oidcLabel !== null && (options.oidcOnly || isBetterRewardsOidc(oidcLabel));
  const autoOidc =
    oidcLabel !== null &&
    linkError === null &&
    (provider === "oidc" || (options.oidcOnly && !signedOut));

  const signInWithOidc = useCallback(() => {
    rememberMethod("oidc");
    startOidcSignIn(callbackURL);
  }, [callbackURL]);

  useEffect(() => {
    if (!autoOidc || !hydrated) return undefined;
    // Goes to the OIDC provider once the page can run it.
    signInWithOidc();
    // Back from there, the browser may show this page as it was left: on its way out.
    const again = (event: PageTransitionEvent) => {
      if (event.persisted) signInWithOidc();
    };
    window.addEventListener("pageshow", again);
    return () => window.removeEventListener("pageshow", again);
  }, [autoOidc, hydrated, signInWithOidc]);

  useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const timer = setInterval(() => setResendCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  function sendMagicLink() {
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError(t("emailInvalid"));
      return;
    }
    setState("sending");
    setError(null);
    rememberMethod("email");
    void authClient.signIn
      .magicLink({ email: trimmed, callbackURL })
      .then((result) => {
        if (result.error) throw new Error(result.error.message);
        setState("sent");
        setResendCooldown(30);
      })
      .catch((cause: unknown) => {
        setError(errorMessage(cause));
        setState("idle");
      });
  }

  if (options.oidcOnly && autoOidc) {
    // Nothing to choose here, so no sign-in page of our own on the way.
    return (
      <main className="force-light flex min-h-screen items-center justify-center bg-background px-6 text-foreground">
        <p role="status" className="m-0 inline-flex items-center gap-3 text-sm">
          <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-hidden />
          <span>
            <OidcMessage label={oidcLabel} redirecting />
          </span>
        </p>
      </main>
    );
  }

  return (
    <div className="force-light flex min-h-screen flex-col bg-background lg:flex-row">
      <aside className="flex flex-none flex-col bg-sidebar text-sidebar-foreground lg:min-h-screen lg:w-[52.3%] lg:border-r lg:border-sidebar-border">
        <div className="flex flex-1 flex-col gap-10 p-6 sm:p-8 lg:p-12">
          <div className="flex items-center justify-between gap-6">
            <span className="min-w-0 type-page">
              {/* The logo about as tall as the name's capitals and ascenders, not a small icon. */}
              <BrandMark logoClassName="size-7" className="gap-2.5" />
            </span>
            {brand.websiteUrl ? (
              <a
                href={brand.websiteUrl}
                className="inline-flex flex-none items-center gap-1.5 text-xs font-medium whitespace-nowrap lg:gap-2 lg:text-sm"
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                {t("back")}
              </a>
            ) : null}
          </div>
          <div className="hidden max-w-[520px] flex-col gap-5 lg:flex">
            <span className="text-xs font-medium text-muted-foreground">
              {setup
                ? t("setupEyebrow")
                : team
                  ? t("teamEyebrow", { name: brand.name || "Better Rewards" })
                  : brand.name
                    ? t("heroEyebrowBrand", { name: brand.name })
                    : t("heroEyebrow")}
            </span>
            <p className="m-0 type-heading text-foreground">
              {setup ? t("setupTitle") : team ? t("teamTitle") : t("heroTitle")}
            </p>
            <p className="m-0 max-w-[420px] text-sm leading-relaxed">
              {setup
                ? t("setupLead")
                : team
                  ? t("teamLead")
                  : options.oidcOnly
                    ? t("heroLeadOidc")
                    : options.google
                      ? t("heroLead")
                      : t("heroLeadEmail")}
            </p>
          </div>
          <div className="hidden flex-1 items-center lg:flex">
            <LoginPreview team={setup || team} />
          </div>
          <div className="hidden items-center justify-between gap-6 rounded-lg border bg-card px-5 py-3 text-xs text-muted-foreground lg:flex [@media(max-height:860px)]:hidden">
            <span className="inline-flex items-center gap-3 font-mono">
              <Link2 className="size-[18px]" aria-hidden />
              {options.appHost}
            </span>
          </div>
        </div>
      </aside>

      <main className="flex flex-1 flex-col">
        <div className="flex justify-end px-6 pt-5 sm:px-8 lg:px-10">
          <LocaleSwitcher />
        </div>
        <div className="flex flex-1 items-center justify-center px-6 py-8 sm:px-8 lg:px-12 lg:py-12">
          <div className="flex w-full max-w-[440px] flex-col gap-7">
            <div className="flex flex-col gap-3">
              <h1 className="m-0 type-page text-foreground">
                {signedOut ? t("signedOutTitle") : t("title")}
              </h1>
              <p className="m-0 text-sm leading-relaxed text-muted-foreground">
                {signedOut ? t("signedOutLead") : t("subtitle")}
              </p>
              {setup ? (
                <p className="m-0 text-sm leading-relaxed text-muted-foreground">
                  {t("setupHint")}
                </p>
              ) : null}
            </div>
            {options.owner === "claimable" ? (
              // Never shows OWNER_EMAIL itself: this page is public.
              <p className="m-0 rounded-xl border border-warning/40 bg-warning-soft p-3 text-xs">
                {t("ownerClaimable")}
              </p>
            ) : null}
            {options.owner === "missing" ? (
              <p className="m-0 rounded-xl border border-warning/40 bg-warning-soft p-3 text-xs">
                {t("ownerMissing")}{" "}
                <code className="font-mono">
                  node worker/index.mjs create-owner you@example.com
                </code>
              </p>
            ) : null}
            {state === "sent" ? (
              <div className="flex flex-col gap-4 rounded-xl border bg-card p-6">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 size-5 flex-none text-success" aria-hidden />
                  <div className="grid gap-1">
                    <p role="status" className="m-0 text-base font-medium">
                      {t("sentTo", { email: email.trim() })}
                    </p>
                    <p className="m-0 text-sm text-muted-foreground">{t("sent")}</p>
                  </div>
                </div>
                <p className="m-0 rounded-xl bg-secondary/60 px-3.5 py-2.5 text-xs text-muted-foreground">
                  {t("sentHint")}
                </p>
                {shownError ? <p className="m-0 text-sm text-destructive">{shownError}</p> : null}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    disabled={!hydrated || resendCooldown > 0}
                    onClick={sendMagicLink}
                    className="relative hit-44 inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors outline-none hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-55 tabular-nums"
                  >
                    <RotateCw className="size-3.5" aria-hidden />
                    {resendCooldown > 0
                      ? t("resendWait", { seconds: resendCooldown })
                      : t("resend")}
                  </button>
                  <button
                    type="button"
                    className="text-sm font-semibold underline underline-offset-4"
                    onClick={() => {
                      setState("idle");
                      setError(null);
                    }}
                  >
                    {t("differentEmail")}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {oidcLabel ? (
                  <OidcButton
                    label={oidcLabel}
                    // Hosted instances sign in through BetterRewards: that button is the page's
                    // primary and the email form steps back to outline.
                    primary={oidcFirst}
                    busy={autoOidc}
                    disabled={!hydrated}
                    onClick={signInWithOidc}
                  >
                    {lastMethod === "oidc" && !options.oidcOnly ? (
                      <span className="absolute -top-2.5 right-5 rounded-sm border bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        {t("lastUsed")}
                      </span>
                    ) : null}
                  </OidcButton>
                ) : null}
                {options.oidcOnly && shownError ? (
                  <p className="m-0 text-sm text-destructive">{shownError}</p>
                ) : null}
                {options.google ? (
                  <button
                    type="button"
                    disabled={!hydrated}
                    className="relative flex h-11 w-full cursor-pointer items-center justify-center gap-3 rounded-lg border border-input bg-card text-sm font-semibold transition-colors outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60"
                    onClick={() => {
                      rememberMethod("google");
                      void authClient.signIn.social({ provider: "google", callbackURL });
                    }}
                  >
                    <GoogleMark />
                    {t("google")}
                    {lastMethod === "google" ? (
                      <span className="absolute -top-2.5 right-5 rounded-sm border bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        {t("lastUsed")}
                      </span>
                    ) : null}
                  </button>
                ) : null}
                {options.oidcOnly ? null : options.google || oidcLabel ? (
                  <div className="flex items-center gap-4 text-xs font-medium text-muted-foreground">
                    <span className="h-px flex-1 bg-border" />
                    {t("orEmail")}
                    <span className="h-px flex-1 bg-border" />
                  </div>
                ) : null}
                {options.oidcOnly ? null : (
                  <form
                    noValidate
                    className="flex flex-col gap-3.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      sendMagicLink();
                    }}
                  >
                    <label htmlFor="email" className="text-sm font-semibold">
                      {t("emailLabel")}
                    </label>
                    <input
                      id="email"
                      type="email"
                      required
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      className="h-11 w-full rounded-lg border bg-card px-4 text-base outline-none placeholder:text-placeholder focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30"
                    />
                    <button
                      type="submit"
                      disabled={!hydrated || state === "sending"}
                      aria-busy={state === "sending" || undefined}
                      className={cn(
                        "relative flex h-11 w-full cursor-pointer items-center justify-center gap-2.5 rounded-lg text-sm font-semibold transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60",
                        oidcFirst
                          ? "border border-input bg-card text-foreground hover:bg-secondary"
                          : "bg-primary text-primary-foreground hover:bg-primary/90",
                      )}
                    >
                      <span
                        className={cn(
                          "inline-flex items-center gap-2.5",
                          state === "sending" && "invisible",
                        )}
                      >
                        {t("send")}
                        <ArrowRight className="size-4" aria-hidden />
                      </span>
                      {state === "sending" ? <ButtonSpinner /> : null}
                    </button>
                    {shownError ? (
                      <p className="m-0 text-sm text-destructive">{shownError}</p>
                    ) : null}
                    <p className="m-0 text-sm leading-relaxed text-muted-foreground">
                      {t("linkNote")}
                    </p>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
        <PoweredByFooter className="px-6 pt-2 pb-6 sm:px-8 lg:px-10" />
      </main>
    </div>
  );
}
