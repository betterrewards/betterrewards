import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { Slot } from "radix-ui";

import { cn } from "~/lib/utils";

const noSubscription = () => () => {};

/**
 * False during SSR and the first client render, true once hydrated. Action buttons stay
 * disabled until then: our forms and server actions are client-wired, so a click before
 * hydration would either silently do nothing or submit natively and reload the page.
 * (`asChild` links are exempt — they work without JS.)
 */
export function useHydrated(): boolean {
  return React.useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}

const buttonVariants = cva(
  // `relative hit-44`: invisible 44px target on coarse pointers (see app.css). A caller passing
  // `absolute`/`fixed` wins via twMerge in `cn` below, and is a positioning context itself.
  "relative hit-44 inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        outline:
          "border bg-background hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        /** An action that removes, rejects or stops something: always behind a confirmation. */
        danger:
          "border border-destructive/40 bg-background text-destructive hover:bg-destructive/10 dark:bg-input/30 dark:hover:bg-destructive/20",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        link: "text-foreground underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3 has-[>[data-slot=button-label]>svg]:px-3",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 has-[>[data-slot=button-label]>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5 has-[>[data-slot=button-label]>svg]:px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4 has-[>[data-slot=button-label]>svg]:px-4",
        icon: "size-9",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/**
 * The centred spinner a loading button shows over its (invisible) label. Exported for the few
 * hand-styled raw `<button>`s (login, inline join) that cannot use `Button` but follow the same
 * width-locking pattern: keep the label in the layout, overlay this.
 */
export function ButtonSpinner({ className }: { className?: string }) {
  // Wrapped in a span so the spinner is never a direct `svg` child: the size variants' icon
  // padding (`has-[>svg]`) must not flip when a text-only button starts loading.
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 flex items-center justify-center"
    >
      <Loader2 className={cn("size-4 animate-spin motion-reduce:animate-none", className)} />
    </span>
  );
}

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  loading = false,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /**
     * The action is running: the button is disabled and `aria-busy`, its label stays in the
     * layout (invisible) under a centred spinner, so the width never changes when the state
     * flips. No-op for `asChild` links — Slot needs its single child, so there is no spinner.
     */
    loading?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";
  const hydrated = useHydrated();
  const { disabled, ...rest } = props;
  const isLoading = loading && !asChild;

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      aria-busy={isLoading || undefined}
      className={cn(
        buttonVariants({ variant, size, className }),
        // A loading button keeps full opacity so the spinner reads clearly.
        isLoading && "disabled:opacity-100",
      )}
      disabled={asChild ? disabled : (disabled ?? !hydrated) || isLoading}
      {...rest}
    >
      {asChild ? (
        children
      ) : (
        <>
          <span data-slot="button-label" className={cn("contents", isLoading && "invisible")}>
            {children}
          </span>
          {isLoading ? <ButtonSpinner /> : null}
        </>
      )}
    </Comp>
  );
}

export { Button, buttonVariants };
