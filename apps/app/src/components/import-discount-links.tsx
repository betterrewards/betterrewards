import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "~/components/ui/button";
import { DISCOUNT_LINKS_PER_REQUEST } from "~/lib/import-format";
import { linkDiscountCodesFn } from "~/server/fns/admin";
import type { DiscountLinkResult } from "~/server/services/discount-links";
import type { DiscountCodeLink } from "~/server/services/import";

type Progress = {
  programId: string;
  total: number;
  done: DiscountLinkResult[];
  waiting: DiscountCodeLink[];
  running: boolean;
};

/**
 * Links the discount codes an import brought, a portion at a time so that no request waits on
 * hundreds of calls to the payment provider. If one fails (or the page is closed) the rest wait:
 * `resume` goes on, and so does importing the same file again.
 */
export function useDiscountLinks() {
  const [progress, setProgress] = useState<Progress | null>(null);

  const run = async (start: Progress) => {
    let current: Progress = { ...start, running: start.waiting.length > 0 };
    setProgress(current);
    while (current.waiting.length > 0) {
      const links = current.waiting.slice(0, DISCOUNT_LINKS_PER_REQUEST);
      try {
        const results = await linkDiscountCodesFn({
          data: { programId: current.programId, links },
        });
        const waiting = current.waiting.slice(links.length);
        current = {
          ...current,
          done: [...current.done, ...results],
          waiting,
          running: waiting.length > 0,
        };
        setProgress(current);
      } catch {
        setProgress({ ...current, running: false });
        return;
      }
    }
  };

  return {
    progress,
    start: (programId: string, links: DiscountCodeLink[]) =>
      run({ programId, total: links.length, done: [], waiting: links, running: true }),
    resume: () => (progress && !progress.running ? run(progress) : Promise.resolve()),
  };
}

export function DiscountLinks(props: { progress: Progress; onResume: () => void }) {
  const t = useTranslations("partners");
  const { progress } = props;
  if (progress.total === 0) return null;
  const linked = progress.done.filter((result) => result.status === "linked").length;
  const failed = progress.done.filter((result) => result.status !== "linked");
  const stopped = !progress.running && progress.waiting.length > 0;

  const reason = (status: DiscountLinkResult["status"]) => {
    switch (status) {
      case "not_found":
        return t("importDiscountNotFound");
      case "unsupported":
        return t("importDiscountUnsupported");
      default:
        return t("importDiscountTaken");
    }
  };

  return (
    <div className="grid gap-2 text-sm">
      <p role="status">
        {progress.running
          ? t("importDiscountsRunning", { done: progress.done.length, count: progress.total })
          : t("importDiscountsLinked", { linked, count: progress.total })}
      </p>
      {stopped ? (
        <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2">
          <p>{t("importDiscountsStopped", { count: progress.waiting.length })}</p>
          <div>
            <Button type="button" size="sm" variant="outline" onClick={props.onResume}>
              {t("importDiscountsResume")}
            </Button>
          </div>
        </div>
      ) : null}
      {failed.length > 0 ? (
        <>
          <ul className="grid max-h-64 gap-1 overflow-auto">
            {failed.map((result) => (
              <li key={result.code}>
                <span className="font-mono font-medium">{result.code}</span>{" "}
                <span className="text-muted-foreground">{reason(result.status)}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t("importDiscountsFailedHint")}</p>
        </>
      ) : null}
    </div>
  );
}
