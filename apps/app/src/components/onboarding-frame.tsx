import { useRouter } from "@tanstack/react-router";
import { Check, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { BrandLogo, BrandMark } from "~/components/brand";
import { Button } from "~/components/ui/button";
import { setLocale } from "~/i18n/locale";
import { authClient } from "~/lib/auth-client";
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
  company?: { name: string; logoUrl: string | null } | null;
  steps: OnboardingStepItem[];
  currentStep: string;
  onSelectStep: (key: string) => void;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const tc = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();
  const currentIndex = Math.max(
    0,
    props.steps.findIndex((step) => step.key === props.currentStep),
  );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="halftone bg-sidebar text-sidebar-foreground">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            {props.company?.logoUrl ? (
              <BrandLogo
                src={props.company.logoUrl}
                className="size-8 rounded-lg bg-white/90 object-contain p-0.5"
              />
            ) : null}
            <span className="font-display text-2xl leading-none">
              {props.company?.name ? props.company.name : <BrandMark />}
            </span>
            <span className="hidden rounded-full border border-sidebar-foreground/30 px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase sm:inline-flex">
              {props.eyebrow}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label={tc("language")}
              className="h-8 rounded-lg border border-sidebar-foreground/30 bg-sidebar-foreground/10 px-2 text-xs text-sidebar-foreground"
              value={locale}
              onChange={(event) => {
                void setLocale({
                  data: { locale: event.target.value === "zh" ? "zh" : "en" },
                }).then(() => router.invalidate());
              }}
            >
              <option value="en" className="text-foreground">
                English
              </option>
              <option value="zh" className="text-foreground">
                中文
              </option>
            </select>
            <Button
              variant="outline"
              size="sm"
              className="h-8 border-sidebar-foreground/30 bg-transparent text-xs text-sidebar-foreground hover:bg-sidebar-foreground/15 hover:text-sidebar-foreground"
              onClick={() => {
                void authClient.signOut().then(() => router.navigate({ to: "/login" }));
              }}
            >
              {tc("signOut")}
            </Button>
          </div>
        </div>

        <nav
          aria-label="Onboarding steps"
          className="border-t border-sidebar-foreground/15 bg-sidebar/90"
        >
          <ol className="mx-auto flex max-w-5xl gap-1.5 overflow-x-auto px-4 py-3 sm:px-6">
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
                      "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                      active
                        ? "border-sidebar-primary bg-sidebar-primary text-sidebar-primary-foreground"
                        : step.done
                          ? "cursor-pointer border-sidebar-foreground/30 bg-sidebar-foreground/10 text-sidebar-foreground hover:bg-sidebar-foreground/20"
                          : disabled
                            ? "cursor-not-allowed border-sidebar-foreground/15 text-sidebar-foreground/45"
                            : "cursor-pointer border-sidebar-foreground/25 text-sidebar-foreground/80 hover:bg-sidebar-foreground/10",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-4 items-center justify-center rounded-full text-[10px] font-bold",
                        active
                          ? "bg-sidebar-primary-foreground text-sidebar-primary"
                          : step.done
                            ? "bg-chart-3 text-white"
                            : "bg-sidebar-foreground/20",
                      )}
                    >
                      {step.done ? (
                        <Check className="size-2.5" aria-hidden />
                      ) : disabled ? (
                        <Lock className="size-2.5" aria-hidden />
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

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-2 font-mono text-xs tracking-wider text-muted-foreground uppercase">
          {currentIndex + 1} / {props.steps.length}
        </div>
        {props.aside ? (
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <div className="min-w-0">{props.children}</div>
            <aside className="min-w-0 lg:sticky lg:top-6">{props.aside}</aside>
          </div>
        ) : (
          <div className="max-w-3xl">{props.children}</div>
        )}
      </main>
    </div>
  );
}
