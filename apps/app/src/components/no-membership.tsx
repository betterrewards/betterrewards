import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { Card, Empty } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { getOpenProgramsFn } from "~/server/fns/portal";

type OpenProgram = Awaited<ReturnType<typeof getOpenProgramsFn>>[number];

/** An account that is in no program yet: shows what it can apply to instead of a dead end. */
export function NoMembership() {
  const t = useTranslations("portal");
  const [programs, setPrograms] = useState<OpenProgram[] | null>(null);
  useEffect(() => {
    let stale = false;
    void getOpenProgramsFn()
      .then((rows) => {
        if (!stale) setPrograms(rows);
      })
      .catch(() => {
        if (!stale) setPrograms([]);
      });
    return () => {
      stale = true;
    };
  }, []);
  return (
    <Card title={t("noProfileTitle")}>
      <p className="mb-4 text-sm text-muted-foreground">{t("noProfile")}</p>
      {programs === null ? null : programs.length === 0 ? (
        <Empty>{t("noOpenPrograms")}</Empty>
      ) : (
        <ul className="grid gap-3">
          {programs.map((program) => (
            <li
              key={program.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"
            >
              <span className="min-w-0">
                <span className="block font-medium">{program.name}</span>
                {program.description ? (
                  <span className="mt-1 block text-sm text-muted-foreground">
                    {program.description}
                  </span>
                ) : null}
              </span>
              <Button asChild size="sm" variant="outline">
                <Link to="/join/$slug" params={{ slug: program.slug }}>
                  {t("seeProgram")}
                </Link>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
