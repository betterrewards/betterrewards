import { Check, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { AccountMenu } from "~/components/account-menu";
import { BrandLogo, BrandMark } from "~/components/brand";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { cn } from "~/lib/utils";

export type OnboardingStepItem = {
  key: string;
  label: string;
  done: boolean;
  required?: boolean;
  locked?: boolean;
};

/** Distraction-free full-page shell for first-time Product & Partner onboarding. */
export function OnboardingFrame(props: {
  eyebrow: string;
  /** Who is signed in, and what the account is ("Owner account"). */
  viewer: { email: string; name?: string | null; image?: string | null };
  accountDetail: string;
  company?: { name: string; logoUrl: string | null } | null;
  steps: OnboardingStepItem[];
  currentStep: string;
  onSelectStep: (key: string) => void;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const currentIndex = Math.max(
    0,
    props.steps.findIndex((step) => step.key === props.currentStep),
  );

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="border-b border-sidebar-border bg-sidebar text-sidebar-foreground">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            {props.company?.logoUrl ? (
              <BrandLogo
                src={props.company.logoUrl}
                className="size-8 rounded-lg bg-card object-contain p-0.5 ring-1 ring-border"
              />
            ) : null}
            <span className="min-w-0 type-section break-words text-foreground">
              {props.company?.name ? props.company.name : <BrandMark />}
            </span>
            <span className="hidden rounded-sm border px-2.5 py-0.5 text-xs font-medium text-muted-foreground sm:inline-flex">
              {props.eyebrow}
            </span>
          </div>
          <AccountMenu
            compact
            label={props.viewer.name?.trim() || props.viewer.email}
            detail={props.accountDetail}
            name={props.viewer.name}
            image={props.viewer.image}
            email={props.viewer.email}
          />
        </div>

        <nav aria-label="Onboarding steps" className="border-t border-sidebar-border bg-sidebar">
          <ol className="mx-auto flex max-w-5xl flex-wrap gap-1.5 px-4 py-3 sm:px-6">
            {props.steps.map((step, index) => {
              const active = step.key === props.currentStep;
              const disabled = Boolean(step.locked);
              return (
                <li key={step.key} className="flex-none">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      if (!disabled) props.onSelectStep(step.key);
                    }}
                    className={cn(
                      "flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                      active
                        ? "border-transparent bg-card text-card-foreground ring-1 ring-border"
                        : step.done
                          ? "cursor-pointer border-sidebar-border text-sidebar-foreground hover:bg-sidebar-accent"
                          : disabled
                            ? "cursor-not-allowed border-sidebar-border text-muted-foreground"
                            : "cursor-pointer border-sidebar-border text-sidebar-foreground hover:bg-sidebar-accent",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-5 flex-none items-center justify-center rounded-full text-xs font-medium",
                        step.done
                          ? "bg-primary text-primary-foreground"
                          : active
                            ? "bg-primary/10 text-primary"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {step.done ? (
                        <Check className="size-3" aria-hidden />
                      ) : disabled ? (
                        <Lock className="size-3" aria-hidden />
                      ) : (
                        index + 1
                      )}
                    </span>
                    <span>{step.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-2 text-xs font-medium text-muted-foreground">
          {currentIndex + 1} / {props.steps.length}
        </div>
        {props.aside ? (
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <div className="min-w-0">{props.children}</div>
            <aside className="min-w-0 lg:sticky lg:top-6">{props.aside}</aside>
          </div>
        ) : (
          <div className="min-w-0 max-w-3xl">{props.children}</div>
        )}
      </main>
      <footer className="mx-auto flex w-full max-w-5xl justify-center px-4 pb-6 sm:justify-end sm:px-6">
        <LocaleSwitcher className="max-sm:border-transparent max-sm:bg-transparent" />
      </footer>
    </div>
  );
}
