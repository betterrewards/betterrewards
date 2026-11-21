import { useRouter } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "~/components/ui/button";
import { errorMessage, formatMoney } from "~/lib/format";
import { type Tone, toneClassName } from "~/lib/tone";
import { cn } from "~/lib/utils";

export function PageHeader(props: { title: string; actions?: ReactNode; description?: string }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{props.title}</h1>
        {props.description ? (
          <p className="mt-1 text-sm text-muted-foreground">{props.description}</p>
        ) : null}
      </div>
      {props.actions ? <div className="flex flex-wrap gap-2">{props.actions}</div> : null}
    </div>
  );
}

export function Card(props: {
  title?: string;
  children: ReactNode;
  className?: string;
  actions?: ReactNode;
}) {
  return (
    <section className={cn("rounded-xl border bg-card p-5 text-card-foreground", props.className)}>
      {props.title || props.actions ? (
        <div className="mb-4 flex items-center justify-between gap-2">
          {props.title ? <h2 className="text-sm font-medium">{props.title}</h2> : <span />}
          {props.actions}
        </div>
      ) : null}
      {props.children}
    </section>
  );
}

export function Stat(props: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-xl border bg-card p-5">
      <div className="text-xs font-medium text-muted-foreground">{props.label}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{props.value}</div>
      {props.hint ? <div className="mt-1 text-xs text-muted-foreground">{props.hint}</div> : null}
    </div>
  );
}

const STATE_TONES: Record<string, Tone> = {
  pending: "pending",
  submitted: "pending",
  received: "pending",
  open: "pending",
  approved: "info",
  active: "good",
  paid: "good",
  processed: "good",
  succeeded: "good",
  completed: "good",
  void: "neutral",
  ignored: "neutral",
  archived: "neutral",
  rejected: "critical",
  suspended: "critical",
  failed: "critical",
};

export function StatusBadge(props: { state: string }) {
  const t = useTranslations("states");
  const tone = STATE_TONES[props.state] ?? "neutral";
  const label = t.has(props.state) ? t(props.state) : props.state;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium">
      <span className={cn("size-1.5 rounded-full", toneClassName(tone, "dot"))} aria-hidden />
      {label}
    </span>
  );
}

export function Money(props: { amount: number; currency: string; className?: string }) {
  const locale = useLocale();
  return (
    <span className={cn("tabular-nums", props.amount < 0 && "text-destructive", props.className)}>
      {formatMoney(props.amount, props.currency, locale)}
    </span>
  );
}

export function Empty(props: { children: ReactNode }) {
  return <p className="py-8 text-center text-sm text-muted-foreground">{props.children}</p>;
}

export function CopyField(props: { value: string; label?: string }) {
  const t = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="flex-1 truncate rounded-md border bg-muted px-3 py-2 font-mono text-xs">
        {props.value}
      </code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={props.label ?? t("copy")}
        onClick={() => {
          void navigator.clipboard.writeText(props.value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? t("copied") : t("copy")}
      </Button>
    </div>
  );
}

/** Daily clicks as bars (visits darker), no chart library. */
export function ClicksChart(props: { data: { day: string; clicks: number; visits: number }[] }) {
  const max = Math.max(1, ...props.data.map((d) => d.clicks));
  return (
    <div className="flex h-32 items-end gap-1" role="img" aria-label="Daily clicks">
      {props.data.map((day) => (
        <div
          key={day.day}
          className="group relative flex h-full flex-1 flex-col justify-end"
          title={`${day.day}: ${day.clicks} / ${day.visits}`}
        >
          <div
            className="w-full rounded-t-sm bg-chart-2/30"
            style={{ height: `${((day.clicks - day.visits) / max) * 100}%` }}
          />
          <div className="w-full bg-chart-2" style={{ height: `${(day.visits / max) * 100}%` }} />
        </div>
      ))}
    </div>
  );
}

/** Runs a server function, shows a toast on failure, then refreshes route data. */
export function useAction() {
  const router = useRouter();
  const t = useTranslations("common");
  const [pending, setPending] = useState(false);
  async function run<T>(action: () => Promise<T>, success?: string): Promise<T | undefined> {
    setPending(true);
    try {
      const result = await action();
      if (success) toast.success(success);
      await router.invalidate();
      return result;
    } catch (error) {
      toast.error(t("error"), { description: errorMessage(error) });
      return undefined;
    } finally {
      setPending(false);
    }
  }
  return { run, pending };
}

export function Field(props: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={props.htmlFor} className="text-sm font-medium">
        {props.label}
      </label>
      {props.children}
      {props.hint ? <p className="text-xs text-muted-foreground">{props.hint}</p> : null}
    </div>
  );
}

export const nativeSelectClass =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
