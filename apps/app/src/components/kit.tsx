import { Link, useRouter } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "use-intl";
import { Button, useHydrated } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

export { useHydrated };
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Textarea } from "~/components/ui/textarea";
import { en } from "~/i18n/messages";
import { withConfirmation } from "~/lib/confirm-identity";
import { errorMessage, formatDate, formatMoney, isValidationError } from "~/lib/format";
import { type Tone, toneClassName } from "~/lib/tone";
import { cn } from "~/lib/utils";
import type { ReportCurrencyLabel } from "~/server/services/exchange-rates";

export function PageHeader(props: {
  title: string;
  actions?: ReactNode;
  description?: string;
  /** A tile before the title, such as a provider's mark. */
  icon?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="flex items-center gap-3">
          {props.icon}
          <h1 className="type-page text-foreground">{props.title}</h1>
        </div>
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
    <section
      className={cn("min-w-0 rounded-xl border bg-card p-5 text-card-foreground", props.className)}
    >
      {props.title || props.actions ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {props.title ? (
            <h2 className="min-w-0 type-section break-words">{props.title}</h2>
          ) : (
            <span />
          )}
          {props.actions}
        </div>
      ) : null}
      {props.children}
    </section>
  );
}

export function Stat(props: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  trend?: { change: number | null; label: string };
  highlight?: boolean;
  className?: string;
}) {
  const up = (props.trend?.change ?? 0) >= 0;
  return (
    <div className={cn("min-w-0 rounded-xl border bg-card p-5", props.className)}>
      <div
        className={cn(
          "flex items-center justify-between gap-2 text-xs font-medium",
          props.highlight ? "text-primary" : "text-muted-foreground",
        )}
      >
        {props.label}
      </div>
      <div className="mt-2 type-number break-words">{props.value}</div>
      {props.trend ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span
            className={cn(
              "rounded-sm px-2 py-0.5 font-medium tabular-nums",
              "bg-secondary",
              up ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {props.trend.change === null
              ? "—"
              : `${up ? "+" : ""}${props.trend.change.toFixed(1).replace(/\.0$/, "")}%`}
          </span>
          <span className="text-muted-foreground">{props.trend.label}</span>
        </div>
      ) : null}
      {props.hint ? (
        <div className="mt-1 text-xs text-muted-foreground tabular-nums">{props.hint}</div>
      ) : null}
    </div>
  );
}

/** A single-series bar chart (earnings, revenue, sales); negative days render flat. */
export function DailyBars(props: { data: { day: string; value: number }[] }) {
  const t = useTranslations("common");
  const max = Math.max(1, ...props.data.map((point) => point.value));
  if (props.data.every((point) => point.value <= 0)) return <Empty>{t("noActivity")}</Empty>;
  return (
    <div className="flex h-32 items-end gap-1" role="img">
      {props.data.map((point) => (
        <div
          key={point.day}
          className="flex h-full flex-1 flex-col justify-end"
          title={`${point.day}: ${point.value}`}
        >
          <div
            className="w-full rounded-t-xs bg-chart-1"
            style={{ height: `${(Math.max(0, point.value) / max) * 100}%` }}
          />
        </div>
      ))}
    </div>
  );
}

type Point = { day: string; value: number };

/** A `YYYY-MM-DD` day as a short date ("Dec 17", "12月17日"). */
function axisDate(day: string | undefined, locale: string) {
  if (!day) return "";
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function ChartAxis({ data }: { data: { day: string }[] }) {
  const locale = useLocale();
  return (
    <div className="mt-2 flex justify-between text-xs text-muted-foreground tabular-nums">
      <span>{axisDate(data[0]?.day, locale)}</span>
      <span>{axisDate(data[Math.floor(data.length / 2)]?.day, locale)}</span>
      <span>{axisDate(data.at(-1)?.day, locale)}</span>
    </div>
  );
}

const gridLines = [25, 50, 75];

/** A line over a shaded area, with the peak marked. */
export function AreaTrend({ data }: { data: Point[] }) {
  const t = useTranslations("common");
  if (data.every((point) => point.value <= 0)) return <Empty>{t("noActivity")}</Empty>;
  const max = Math.max(1, ...data.map((point) => point.value));
  const step = 100 / Math.max(1, data.length - 1);
  const x = (index: number) => index * step;
  const y = (value: number) => 96 - (Math.max(0, value) / max) * 88;
  const line = data.map((point, index) => `${x(index)},${y(point.value)}`).join(" ");
  const peakIndex = data.findIndex((point) => point.value === max);
  return (
    <div>
      <div className="relative h-52">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          role="img"
          aria-label={t("trendChart")}
          className="absolute inset-0 size-full overflow-visible"
        >
          {gridLines.map((value) => (
            <line
              key={value}
              x1="0"
              x2="100"
              y1={value}
              y2={value}
              className="stroke-border"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <polygon points={`0,100 ${line} 100,100`} className="fill-chart-1/6" />
          <polyline
            points={line}
            fill="none"
            className="stroke-chart-1"
            strokeWidth="2"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {peakIndex >= 0 ? (
          <span
            aria-hidden="true"
            className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-1 ring-2 ring-card"
            style={{ left: `${x(peakIndex)}%`, top: `${y(max)}%` }}
          />
        ) : null}
      </div>
      <ChartAxis data={data} />
    </div>
  );
}

/** Daily bars with a second series drawn as a line on the same scale. */
export function BarsWithLine(props: { bars: Point[]; line: Point[]; label: string }) {
  const t = useTranslations("common");
  const lineByDay = new Map(props.line.map((point) => [point.day, point.value]));
  const lineValues = props.bars.map((point) => lineByDay.get(point.day) ?? 0);
  if (props.bars.every((point) => point.value <= 0) && lineValues.every((value) => value <= 0)) {
    return <Empty>{t("noActivity")}</Empty>;
  }
  const max = Math.max(1, ...props.bars.map((point) => point.value), ...lineValues);
  const count = Math.max(1, props.bars.length);
  const points = lineValues
    .map(
      (value, index) =>
        `${((index + 0.5) / count) * 100},${100 - (Math.max(0, value) / max) * 100}`,
    )
    .join(" ");
  // Grows with a flex-column parent (a card beside a taller one), never below 14rem.
  return (
    <div className="flex flex-1 flex-col">
      <div className="relative min-h-56 flex-1" role="img" aria-label={props.label}>
        <div className="absolute inset-0 flex items-end gap-1">
          {props.bars.map((point) => (
            <div
              key={point.day}
              className="flex h-full flex-1 flex-col justify-end"
              title={`${point.day}: ${point.value}`}
            >
              <div
                className="w-full rounded-t-xs bg-chart-3"
                style={{ height: `${(Math.max(0, point.value) / max) * 100}%` }}
              />
            </div>
          ))}
        </div>
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
        >
          <polyline
            points={points}
            fill="none"
            className="stroke-card"
            strokeWidth="4.5"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          <polyline
            points={points}
            fill="none"
            className="stroke-chart-1"
            strokeWidth="2.5"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      <ChartAxis data={props.bars} />
    </div>
  );
}

/** Segmented control used to switch a chart's metric. */
export function ChartTabs<T extends string>(props: {
  value: T;
  options: { key: T; label: string }[];
  onChange: (key: T) => void;
}) {
  return (
    <div className="inline-flex items-center gap-1 rounded-md bg-muted p-1 text-xs">
      {props.options.map((option) => (
        <button
          key={option.key}
          type="button"
          aria-pressed={props.value === option.key}
          onClick={() => props.onChange(option.key)}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center rounded-sm px-3 py-1 font-medium",
            props.value === option.key
              ? "bg-card text-foreground font-medium ring-1 ring-border"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const STATE_TONES: Record<string, Tone> = {
  pending: "pending",
  received: "pending",
  open: "pending",
  approved: "info",
  active: "good",
  verified: "good",
  paid: "good",
  processed: "good",
  succeeded: "good",
  completed: "good",
  submitted: "info",
  void: "neutral",
  ignored: "neutral",
  archived: "neutral",
  rejected: "critical",
  suspended: "critical",
  failed: "critical",
};

const isStateKey = (state: string): state is keyof typeof en.states =>
  Object.hasOwn(en.states, state);

export function StatusBadge(props: { state: string }) {
  const t = useTranslations("states");
  const tone = STATE_TONES[props.state] ?? "neutral";
  const label = isStateKey(props.state) ? t(props.state) : props.state;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        toneClassName(tone, "badge"),
      )}
    >
      <span className={cn("size-1.5 rounded-full", toneClassName(tone, "dot"))} aria-hidden />
      {label}
    </span>
  );
}

/** Next to a commission's state: its payment was made in the provider's test or sandbox mode. */
export function TestSaleBadge() {
  const t = useTranslations("commissions");
  return (
    <span
      title={t("testSaleHint")}
      className={cn(
        "inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        toneClassName("pending", "badge"),
      )}
    >
      {t("testSale")}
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

type CurrencyTotal = {
  currency: string;
  amount: number;
  unconverted: { currency: string; amount: number }[];
};

/** Amounts that could not be converted, as "+ ¥1,500 + A$9.99". */
export function unconvertedText(total: CurrencyTotal, locale: string): string {
  return total.unconverted
    .map((item) => `+ ${formatMoney(item.amount, item.currency, locale)}`)
    .join(" ");
}

/** A total in the report currency, followed by any amounts it could not convert. */
export function MoneyTotal(props: { total: CurrencyTotal; className?: string }) {
  const locale = useLocale();
  const { total } = props;
  const rest = unconvertedText(total, locale);
  return (
    <span className={cn("tabular-nums", props.className)}>
      <span className={cn(total.amount < 0 && "text-destructive")}>
        {formatMoney(total.amount, total.currency, locale)}
      </span>
      {rest ? <span className="ml-1.5 font-sans text-xs text-muted-foreground">{rest}</span> : null}
    </span>
  );
}

/** Which currency the totals on a page are in, and at which rates. */
export function ReportCurrencyNote(props: {
  report: ReportCurrencyLabel;
  /**
   * Until a currency is chosen, owners are pointed to the setting when there are several to add
   * up; partners see nothing.
   */
  audience: "admin" | "partner";
  className?: string;
}) {
  const t = useTranslations("reportCurrency");
  const locale = useLocale();
  const { report } = props;
  if (!report.chosen && (props.audience === "partner" || !report.undecided)) return null;
  const currency = report.currency.toUpperCase();
  return (
    <p className={cn("text-xs text-muted-foreground", props.className)}>
      {report.chosen && report.rateDate
        ? t("converted", {
            currency,
            date: formatDate(`${report.rateDate}T00:00:00Z`, locale, "UTC"),
          })
        : report.chosen
          ? t("noRates", { currency })
          : t("notChosen", { currency })}
      {!report.chosen ? (
        <>
          {" "}
          <Link to="/admin/settings" className="underline underline-offset-2">
            {t("chooseLink")}
          </Link>
        </>
      ) : null}
    </p>
  );
}

export function Empty(props: { children: ReactNode }) {
  return <p className="py-8 text-center text-sm text-muted-foreground">{props.children}</p>;
}

export function CopyField(props: { value: string; label?: string }) {
  const t = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-2">
      {/* w-0: a long value never widens the parent (grids size columns by content); flex-1 fills. */}
      <code className="w-0 min-w-0 flex-1 truncate rounded-md border bg-muted px-3 py-2 font-mono text-xs">
        {props.value}
      </code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="flex-none"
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

/**
 * Daily clicks as bars, no chart library: each bar is that day's visits (solid) with the
 * remaining clicks (repeats and bots) stacked on top, over a scale and a date axis.
 */
export function ClicksChart(props: {
  data: { day: string; clicks: number; visits: number }[];
  label: string;
  visitsLabel: string;
  otherLabel: string;
}) {
  const t = useTranslations("common");
  const locale = useLocale();
  const max = Math.max(1, ...props.data.map((d) => d.clicks));
  if (props.data.every((day) => day.clicks === 0)) return <Empty>{t("noActivity")}</Empty>;
  const hasOther = props.data.some((day) => day.clicks > day.visits);
  return (
    <div className="flex flex-1 flex-col">
      <div className="grid flex-1 grid-cols-[auto_1fr] grid-rows-[1fr_auto] gap-x-2">
        <div className="flex flex-col justify-between text-right text-xs text-muted-foreground tabular-nums">
          <span>{max}</span>
          <span>0</span>
        </div>
        <div
          className="relative min-h-40 flex-1 border-b border-border"
          role="img"
          aria-label={props.label}
        >
          <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-dashed" />
          <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-dashed" />
          <div className="absolute inset-0 flex items-end gap-px sm:gap-1">
            {props.data.map((day) => {
              const above = day.clicks - day.visits;
              return (
                <div
                  key={day.day}
                  className="flex h-full flex-1 flex-col justify-end hover:opacity-80"
                  title={`${axisDate(day.day, locale)}: ${props.visitsLabel} ${day.visits}${
                    above > 0 ? `, ${props.otherLabel} ${above}` : ""
                  }`}
                >
                  {/* Rounded on whichever segment ends up on top, so every bar has the same cap. */}
                  <div
                    className={`w-full bg-chart-3 ${above > 0 ? "rounded-t-xs" : ""}`}
                    style={{ height: `${(above / max) * 100}%` }}
                  />
                  <div
                    className={`w-full bg-chart-1 ${above > 0 ? "" : "rounded-t-xs"}`}
                    style={{ height: `${(day.visits / max) * 100}%` }}
                  />
                </div>
              );
            })}
          </div>
        </div>
        <span />
        <ChartAxis data={props.data} />
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-xs bg-chart-1" />
          {props.visitsLabel}
        </span>
        {hasOther ? (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2.5 rounded-xs bg-chart-3" />
            {props.otherLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Runs a server function, shows a toast on failure, then refreshes route data. When the server
 * wants to know first that it is still the person, asks them and runs it again.
 */
export function useAction() {
  const router = useRouter();
  const t = useTranslations("common");
  const [pending, setPending] = useState(false);
  async function run<T>(action: () => Promise<T>, success?: string): Promise<T | undefined> {
    setPending(true);
    try {
      const result = await withConfirmation(action);
      if (result.cancelled) return undefined;
      if (success) toast.success(success);
      await router.invalidate();
      return result.value;
    } catch (error) {
      toast.error(t("error"), {
        description: isValidationError(error) ? t("invalidInput") : errorMessage(error),
      });
      return undefined;
    } finally {
      setPending(false);
    }
  }
  return { run, pending };
}

/** A button that asks for one piece of text (a reason, a reference) in a dialog. */
export function PromptButton(props: {
  label: string;
  title: string;
  description?: string;
  fieldLabel: string;
  fieldPlaceholder?: string;
  confirmLabel?: string;
  presets?: string[];
  required?: boolean;
  minLength?: number;
  size?: "sm" | "default";
  variant?: "default" | "outline" | "ghost" | "danger";
  disabled?: boolean;
  /** The confirmed action is running: the trigger shows its spinner (see `Button`). */
  loading?: boolean;
  /** Single-line field (a reference or short reason) instead of the default multi-line one. */
  singleLine?: boolean;
  onConfirm: (value: string) => void;
}) {
  const t = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const trimmed = value.trim();
  const tooShort = props.minLength !== undefined && trimmed.length < props.minLength;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setValue("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          size={props.size ?? "sm"}
          variant={props.variant}
          disabled={props.disabled}
          loading={props.loading}
        >
          {props.label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          {props.description ? <DialogDescription>{props.description}</DialogDescription> : null}
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (tooShort) return;
            props.onConfirm(trimmed);
            setOpen(false);
            setValue("");
          }}
        >
          {props.presets && props.presets.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {props.presets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setValue(preset)}
                  className={cn(
                    "cursor-pointer rounded-sm border px-2.5 py-1 text-left text-xs transition-colors",
                    value === preset
                      ? "border-primary bg-secondary text-foreground"
                      : "bg-muted/40 text-muted-foreground hover:border-primary/40 hover:text-foreground",
                  )}
                >
                  {preset}
                </button>
              ))}
            </div>
          ) : null}
          {props.singleLine ? (
            <Input
              aria-label={props.fieldLabel}
              placeholder={props.fieldPlaceholder ?? props.fieldLabel}
              required={props.required}
              minLength={props.minLength}
              maxLength={1000}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : (
            <Textarea
              aria-label={props.fieldLabel}
              placeholder={props.fieldPlaceholder ?? props.fieldLabel}
              required={props.required}
              minLength={props.minLength}
              rows={3}
              maxLength={1000}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              variant={props.variant === "danger" ? "destructive" : "default"}
              disabled={tooShort}
            >
              {props.confirmLabel ?? props.label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A button that asks "are you sure?" in a dialog before it acts. */
export function ConfirmButton(props: {
  label: string;
  title: string;
  description?: string;
  confirmLabel?: string;
  size?: "sm" | "default";
  variant?: "default" | "outline" | "ghost" | "danger";
  disabled?: boolean;
  /** The confirmed action is running: the trigger shows its spinner (see `Button`). */
  loading?: boolean;
  /** Shown as the button's tooltip. */
  hint?: string;
  onConfirm: () => void;
}) {
  const t = useTranslations("common");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size={props.size ?? "sm"}
          variant={props.variant}
          disabled={props.disabled}
          loading={props.loading}
          title={props.hint}
        >
          {props.label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          {props.description ? <DialogDescription>{props.description}</DialogDescription> : null}
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            variant={props.variant === "danger" ? "destructive" : "default"}
            onClick={() => {
              setOpen(false);
              props.onConfirm();
            }}
          >
            {props.confirmLabel ?? props.label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The row under a page's header (and its tabs) that narrows what the page lists: status chips,
 * then selects and search. Every list page puts its filters here.
 */
export function FilterBar(props: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("mb-4 flex flex-wrap items-center gap-2 text-sm", props.className)}>
      {props.children}
    </div>
  );
}

/** A status chip in a FilterBar (a Link, active when its search matches). */
export const filterChipClass =
  "relative hit-44 rounded-md border px-3 py-1 outline-none hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[status=active]:bg-accent data-[status=active]:font-medium";

export function Field(props: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  children: ReactNode;
  hint?: string;
  error?: string | null;
}) {
  return (
    // content-start: a field stretched to a taller neighbor keeps its label and control on top.
    <div className="grid content-start gap-1.5">
      <label htmlFor={props.htmlFor} className="text-sm font-medium">
        {props.label}
        {props.required ? (
          <span className="ml-0.5 text-destructive" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      {props.children}
      {props.error ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {props.error}
        </p>
      ) : props.hint ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">{props.hint}</p>
      ) : null}
    </div>
  );
}

// A native <select> is a replaced element (`::after` hit area cannot apply), so it grows to
// 44px on coarse pointers only; desktop keeps h-9.
export const nativeSelectClass =
  "native-select-chevron h-9 w-full cursor-pointer rounded-md border border-input bg-transparent py-1 pr-8 pl-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11";

/** A select in a FilterBar: as wide as its options, not the row. */
export const filterSelectClass = cn(nativeSelectClass, "w-auto min-w-40");
