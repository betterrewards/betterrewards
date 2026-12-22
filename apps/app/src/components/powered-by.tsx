import { useTranslations } from "use-intl";
import { BetterRewardsIcon, BetterRewardsWordmark } from "~/components/better-rewards-logo";
import { useHostingEnv } from "~/components/brand";
import { cn } from "~/lib/utils";

const BETTERREWARDS_NETWORK_URL = "https://betterrewards.network";

/**
 * Self-hosted instance attribution badge above the account in the desktop sidebar.
 * Links back to betterrewards.network.
 */
export function PoweredByBetterRewards({ className }: { className?: string }) {
  const t = useTranslations("common");
  const { poweredBy } = useHostingEnv();
  if (!poweredBy) return null;
  return (
    <a
      href={BETTERREWARDS_NETWORK_URL}
      target="_blank"
      rel="noopener"
      aria-label="Powered by betterrewards.network"
      className={cn(
        "flex items-center gap-2.5 rounded-xl border border-sidebar-border bg-card px-3 py-2.5 text-card-foreground transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
        className,
      )}
    >
      <BetterRewardsIcon className="size-6 flex-none" />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-xs leading-none font-medium text-muted-foreground">
          {t("poweredByBadge")}
        </span>
        <BetterRewardsWordmark className="h-3 w-auto max-w-full text-brand-ink" />
      </span>
    </a>
  );
}

/**
 * Low-profile attribution footer for public-facing pages (directory, join, sign-in).
 * Uses real brand anchor text and `rel="noopener"` (preserving Referer and crawl equity).
 */
export function PoweredByFooter({ className }: { className?: string }) {
  const t = useTranslations("common");
  const { poweredBy } = useHostingEnv();
  if (!poweredBy) return null;
  return (
    <footer
      className={cn(
        "flex items-center justify-center gap-2 text-xs text-muted-foreground",
        className,
      )}
    >
      <BetterRewardsIcon className="size-4 flex-none" />
      <span>
        {t.rich("poweredBy", {
          link: (chunks) => (
            <a
              href={BETTERREWARDS_NETWORK_URL}
              target="_blank"
              rel="noopener"
              className="font-medium text-foreground underline decoration-input underline-offset-4 transition-colors hover:text-primary hover:decoration-primary"
            >
              {chunks}
            </a>
          ),
        })}
      </span>
    </footer>
  );
}
