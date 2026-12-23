import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { BetterRewardsMark, BetterRewardsWordmark } from "~/components/better-rewards-logo";
import { ButtonSpinner } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";
import { cn } from "~/lib/utils";

const BETTER_REWARDS_OIDC = /^better\s*rewards(\.network)?$/i;

export const isBetterRewardsOidc = (label: string) => BETTER_REWARDS_OIDC.test(label.trim());

/** The provider's name (OIDC_LABEL) as the pages write it. */
export const oidcDisplayName = (label: string) =>
  isBetterRewardsOidc(label) ? "Better Rewards" : label;

/** Leaves for the provider. A sign-in that cannot even start ends on `errorCallbackURL` too. */
export function startOidcSignIn(callbackURL: string, errorCallbackURL = "/login?error=sso") {
  void authClient.signIn
    .social({ provider: "oidc", callbackURL, errorCallbackURL })
    .then((result) => result.error !== null)
    .catch(() => true)
    .then((failed) => {
      if (failed) window.location.assign(errorCallbackURL);
    });
}

/** "Continue with Example", or "Taking you to Example…", with the provider's mark. */
export function OidcMessage(props: { label: string; redirecting?: boolean }) {
  const t = useTranslations("login");
  const own = isBetterRewardsOidc(props.label);
  const name = oidcDisplayName(props.label);
  return t.rich(props.redirecting ? "oidcRedirecting" : "oidc", {
    provider: name,
    brand: (chunks) =>
      own ? (
        <BetterRewardsWordmark
          label={name}
          className="mx-px inline-block h-[11px] w-auto align-baseline"
        />
      ) : (
        <span className="mx-px font-semibold">{chunks}</span>
      ),
  });
}

export function OidcButton(props: {
  label: string;
  /** The page's main way in, rather than one next to the email form. */
  primary: boolean;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled || props.busy}
      aria-busy={props.busy || undefined}
      className={cn(
        "relative flex h-11 w-full cursor-pointer items-center justify-center gap-2.5 rounded-lg px-6 text-sm font-semibold transition-colors duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60",
        props.primary
          ? "bg-primary text-primary-foreground hover:bg-primary/90"
          : "border border-input bg-card text-foreground hover:bg-secondary",
      )}
      onClick={props.onClick}
    >
      <span className={cn("inline-flex items-center gap-2.5", props.busy && "invisible")}>
        {isBetterRewardsOidc(props.label) ? (
          <BetterRewardsMark className="size-[18px] flex-none" />
        ) : (
          <KeyRound className="size-[18px] flex-none opacity-80" aria-hidden />
        )}
        <span className="leading-none">
          <OidcMessage label={props.label} redirecting={props.busy} />
        </span>
      </span>
      {props.busy ? <ButtonSpinner /> : null}
      {props.children}
    </button>
  );
}
