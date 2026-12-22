/** What a state means: `good` is paid, verified or running; `pending` waits; `critical` failed. */
export type Tone = "good" | "pending" | "critical" | "neutral" | "info";

type ToneVariant = "badge" | "dot" | "solid";

const TONE_CLASSES: Record<ToneVariant, Record<Tone, string>> = {
  /** A status label's ground and text. */
  badge: {
    good: "bg-success-soft text-success-foreground",
    pending: "bg-warning-soft text-warning-foreground",
    critical: "bg-danger-soft text-danger-foreground",
    info: "bg-secondary text-foreground",
    neutral: "bg-secondary text-muted-foreground",
  },
  /** The dot in a status label. */
  dot: {
    good: "bg-success",
    pending: "bg-warning",
    critical: "bg-danger",
    info: "bg-foreground",
    neutral: "bg-muted-foreground",
  },
  /** A filled icon tile (toasts). */
  solid: {
    good: "border-success bg-success text-card",
    pending: "border-warning bg-warning text-card",
    critical: "border-danger bg-danger text-card",
    info: "border-foreground bg-foreground text-card",
    neutral: "border-muted-foreground bg-muted-foreground text-card",
  },
};

export function toneClassName(tone: Tone, variant: ToneVariant): string {
  return TONE_CLASSES[variant][tone];
}
