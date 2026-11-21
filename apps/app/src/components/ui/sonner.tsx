import { Check, Info, Loader2, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { Toaster as SonnerToaster, type ToasterProps } from "sonner";

import { toneClassName, type Tone } from "~/lib/tone";
import { cn } from "~/lib/utils";

function ToastIcon({
  icon: Icon,
  tone,
  className,
}: {
  icon: LucideIcon;
  tone: Tone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex size-6 items-center justify-center rounded-full",
        toneClassName(tone, "solid"),
      )}
    >
      <Icon className={cn("size-3.5", className)} strokeWidth={2.5} aria-hidden />
    </span>
  );
}

export function Toaster(props: ToasterProps) {
  return (
    <SonnerToaster
      theme="system"
      // Sonner defaults to bottom-right, which collides with fixed bottom action bars — the
      // SheetFooter action buttons among them. Top-center clears
      // every such bar without needing per-callsite overrides.
      position="top-center"
      duration={6000} // default 4s is too short to read a full error description
      richColors
      dir="ltr"
      className="toaster group [&_[data-icon]]:size-6"
      icons={{
        success: <ToastIcon icon={Check} tone="good" />,
        error: <ToastIcon icon={X} tone="critical" />,
        warning: <ToastIcon icon={TriangleAlert} tone="pending" />,
        info: <ToastIcon icon={Info} tone="info" />,
        loading: <ToastIcon icon={Loader2} tone="neutral" className="animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--toast-icon-margin-start": "0px",
          "--toast-svg-margin-start": "0px",
          "--success-bg": "color-mix(in oklch, var(--color-emerald-500) 16%, var(--popover))",
          "--success-border": "color-mix(in oklch, var(--color-emerald-500) 50%, var(--border))",
          "--success-text": "var(--popover-foreground)",
          "--error-bg": "color-mix(in oklch, var(--color-rose-500) 18%, var(--popover))",
          "--error-border": "color-mix(in oklch, var(--color-rose-500) 55%, var(--border))",
          "--error-text": "var(--popover-foreground)",
          "--warning-bg": "color-mix(in oklch, var(--color-amber-500) 16%, var(--popover))",
          "--warning-border": "color-mix(in oklch, var(--color-amber-500) 50%, var(--border))",
          "--warning-text": "var(--popover-foreground)",
          "--info-bg": "color-mix(in oklch, var(--color-blue-500) 16%, var(--popover))",
          "--info-border": "color-mix(in oklch, var(--color-blue-500) 50%, var(--border))",
          "--info-text": "var(--popover-foreground)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
}
