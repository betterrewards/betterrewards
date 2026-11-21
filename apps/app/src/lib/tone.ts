/** Shared semantic colors — StatusBadge, banners, checklist markers, nav dots. */
export type Tone = "good" | "pending" | "critical" | "neutral" | "info";

type ToneVariant = "border" | "text" | "dot" | "solid" | "line" | "rail";

const TONE_CLASSES: Record<ToneVariant, Record<Tone, string>> = {
  /** Cards, banners, list rows — colored border only, no fill, no forced text color. Large
   * surfaces stay restrained; pair with bg-card and let body text stay neutral. */
  border: {
    good: "border-emerald-500/40",
    pending: "border-amber-500/40",
    critical: "border-rose-500/40",
    info: "border-blue-500/40",
    neutral: "border-border/50",
  },
  /** Icon / label color. */
  text: {
    good: "text-emerald-600 dark:text-emerald-400",
    pending: "text-amber-600 dark:text-amber-400",
    critical: "text-rose-600 dark:text-rose-400",
    info: "text-blue-600 dark:text-blue-400",
    neutral: "text-muted-foreground",
  },
  /** Solid indicator dot. */
  dot: {
    good: "bg-emerald-500",
    pending: "bg-amber-500",
    critical: "bg-rose-500",
    info: "bg-blue-500",
    neutral: "bg-muted-foreground",
  },
  /** Solid fill (e.g. completed checklist step). */
  solid: {
    good: "border-emerald-600 bg-emerald-600 text-white",
    pending: "border-amber-600 bg-amber-600 text-white",
    critical: "border-rose-600 bg-rose-600 text-white",
    info: "border-blue-600 bg-blue-600 text-white",
    neutral: "border-muted-foreground bg-muted-foreground text-white",
  },
  /** Left edge of a rounded card — real border-left so it follows border-radius.
   * hover:border-l-* keeps the rail when the rest of the card uses hover:border-primary/40. */
  rail: {
    good: "border-l-2 border-l-emerald-500 hover:border-l-emerald-500",
    pending: "border-l-2 border-l-amber-500 hover:border-l-amber-500",
    critical: "border-l-2 border-l-rose-500 hover:border-l-rose-500",
    info: "border-l-2 border-l-blue-500 hover:border-l-blue-500",
    neutral: "border-l-2 border-l-muted-foreground hover:border-l-muted-foreground",
  },
  /** Connector line between reached steps in a sequence. */
  line: {
    good: "bg-emerald-500/60",
    pending: "bg-amber-500/60",
    critical: "bg-rose-500/60",
    info: "bg-blue-500/60",
    neutral: "bg-muted-foreground/60",
  },
};

export function toneClassName(tone: Tone, variant: ToneVariant): string {
  return TONE_CLASSES[variant][tone];
}
