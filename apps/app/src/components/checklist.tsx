import { Check } from "lucide-react";
import { useTranslations } from "use-intl";
import { en } from "~/i18n/messages";
import { Card } from "~/components/kit";
import { DOCS } from "~/lib/docs";
import { cn } from "~/lib/utils";

type Step = { key: string; done: boolean; href: string };
type AdminStepKey = Exclude<keyof typeof en.checklist.admin, "title">;
type PortalStepKey = Exclude<keyof typeof en.checklist.portal, "title">;
const isAdminStepKey = (key: string): key is AdminStepKey => Object.hasOwn(en.checklist.admin, key);
const isPortalStepKey = (key: string): key is PortalStepKey =>
  Object.hasOwn(en.checklist.portal, key);

/** Getting-started steps. Disappears once every step is done. */
export function SetupChecklist({ steps, scope }: { steps: Step[]; scope: "admin" | "portal" }) {
  const t = useTranslations(`checklist.${scope}`);
  const tc = useTranslations("checklist");
  const done = steps.filter((step) => step.done).length;
  if (done === steps.length) return null;
  const next = steps.find((step) => !step.done)?.key;
  return (
    <Card
      title={t("title")}
      className="mb-4"
      actions={
        <span className="flex items-center gap-3 text-xs text-muted-foreground">
          <a
            href={scope === "admin" ? DOCS.productGuide : DOCS.partnerGuide}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4"
          >
            {tc("guide")}
          </a>
          {tc("progress", { done, total: steps.length })}
        </span>
      }
    >
      <ol className={cn("grid gap-2", steps.length === 3 ? "md:grid-cols-3" : "md:grid-cols-2")}>
        {steps.map((step, index) => (
          <li key={step.key}>
            <a
              href={step.href}
              className={cn(
                "flex items-start gap-3 rounded-lg border p-3 text-sm outline-none hover:border-primary/40 focus-visible:ring-[3px] focus-visible:ring-ring/50",
                step.key === next && "border-primary/50 bg-secondary/40",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex size-5 flex-none items-center justify-center rounded-full border text-xs",
                  step.done && "border-primary bg-primary text-primary-foreground",
                )}
              >
                {step.done ? <Check className="size-3" aria-hidden /> : index + 1}
              </span>
              <span>
                <span className={cn("block font-medium", step.done && "text-muted-foreground")}>
                  {scope === "admin"
                    ? isAdminStepKey(step.key)
                      ? t(`${step.key}.label`)
                      : step.key
                    : isPortalStepKey(step.key)
                      ? t(`${step.key}.label`)
                      : step.key}
                </span>
                {!step.done ? (
                  <span className="block text-xs text-muted-foreground">
                    {scope === "admin"
                      ? isAdminStepKey(step.key)
                        ? t(`${step.key}.hint`)
                        : null
                      : isPortalStepKey(step.key)
                        ? t(`${step.key}.hint`)
                        : null}
                  </span>
                ) : null}
              </span>
            </a>
          </li>
        ))}
      </ol>
    </Card>
  );
}
