import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { formatMoney } from "~/lib/format";
import { applyFn, getJoinPage } from "~/server/fns/portal";

// Public program page: terms summary and the partner application (after signing in).
export const Route = createFileRoute("/join/$slug")({
  loader: ({ params }) => getJoinPage({ data: { slug: params.slug } }),
  component: JoinPage,
});

function JoinPage() {
  const t = useTranslations("join");
  const locale = useLocale();
  const { program, viewer, partnerStatus } = Route.useLoaderData();
  const { slug } = Route.useParams();
  const { run, pending } = useAction();
  const [name, setName] = useState(viewer?.name ?? "");
  const [note, setNote] = useState("");

  const rate =
    program.rateType === "percent"
      ? t("earn", { rate: `${(program.rateBps ?? 0) / 100}%` })
      : t("earnFlat", {
          amount: formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale),
        });
  const duration =
    program.durationKind === "first_payment"
      ? t("durationFirst")
      : program.durationKind === "fixed_months"
        ? t("durationMonths", { months: program.durationMonths ?? 0 })
        : t("durationLifetime");

  return (
    <main className="force-light flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-6">
        <h1 className="text-2xl">{t("title", { program: program.name })}</h1>
        <p className="mt-3 text-sm">
          {rate} {duration}
        </p>
        {program.description ? (
          <p className="mt-3 text-sm text-muted-foreground">{program.description}</p>
        ) : null}
        {program.discountBps ? (
          <p className="mt-1 text-sm text-muted-foreground">
            {t("discount", { percent: `${program.discountBps / 100}%` })}
          </p>
        ) : null}

        <div className="mt-6">
          {partnerStatus === "approved" || partnerStatus === "suspended" ? (
            <div className="grid gap-3">
              <p className="text-sm">{t("approved")}</p>
              <Button asChild>
                <Link to="/portal" search={{ program: program.id }}>
                  {t("openPortal")}
                </Link>
              </Button>
            </div>
          ) : partnerStatus ? (
            <p className="rounded-md border bg-muted p-3 text-sm">{t("applied")}</p>
          ) : !viewer ? (
            <div className="grid gap-3">
              <p className="text-sm text-muted-foreground">{t("signInFirst")}</p>
              <Button asChild>
                <Link to="/login" search={{ next: `/join/${slug}` }}>
                  {t("apply")}
                </Link>
              </Button>
            </div>
          ) : (
            <form
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => applyFn({ data: { programSlug: slug, name, note: note || null } }));
              }}
            >
              <Label htmlFor="name">{t("nameLabel")}</Label>
              <Input id="name" required value={name} onChange={(e) => setName(e.target.value)} />
              <Label htmlFor="note">{t("noteLabel")}</Label>
              <Textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button type="submit" disabled={pending}>
                {t("apply")}
              </Button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
