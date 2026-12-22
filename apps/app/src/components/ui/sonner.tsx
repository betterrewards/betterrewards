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
      position="bottom-right"
      offset="20px"
      duration={5000}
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
          "--success-bg": "var(--success-soft)",
          "--success-border": "color-mix(in oklch, var(--success) 40%, transparent)",
          "--success-text": "var(--popover-foreground)",
          "--error-bg": "var(--danger-soft)",
          "--error-border": "color-mix(in oklch, var(--danger) 40%, transparent)",
          "--error-text": "var(--popover-foreground)",
          "--warning-bg": "var(--warning-soft)",
          "--warning-border": "color-mix(in oklch, var(--warning) 40%, transparent)",
          "--warning-text": "var(--popover-foreground)",
          "--info-bg": "var(--popover)",
          "--info-border": "var(--border)",
          "--info-text": "var(--popover-foreground)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
}
