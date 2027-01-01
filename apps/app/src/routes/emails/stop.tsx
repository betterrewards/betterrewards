import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { BrandMark } from "~/components/brand";
import { useAction } from "~/components/kit";
import { PublicFooter } from "~/components/powered-by";
import { Button } from "~/components/ui/button";
import { getContext } from "~/server/context";
import { readStopLinkFn, stopStartEmailsFn } from "~/server/fns/emails";
import { stopStartEmails } from "~/server/services/start-emails";

// Where the start emails link to. Opening it changes nothing (mail scanners open every link); the
// button does, and so does the POST mail apps send for their own "Unsubscribe" (RFC 8058).
export const Route = createFileRoute("/emails/stop")({
  validateSearch: z.object({
    p: z.string().max(64).catch(""),
    t: z.string().max(128).catch(""),
  }),
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { searchParams } = new URL(request.url);
        const { db, env } = getContext();
        const stopped = await stopStartEmails(db, [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET], {
          p: searchParams.get("p") ?? "",
          t: searchParams.get("t") ?? "",
        });
        return new Response(null, { status: stopped ? 200 : 404 });
      },
    },
  },
  head: () => ({ meta: [{ name: "robots", content: "noindex" }] }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => readStopLinkFn({ data: deps }),
  component: StopEmailsPage,
});

function StopEmailsPage() {
  const t = useTranslations("stopEmails");
  const link = Route.useLoaderData();
  const search = Route.useSearch();
  const { run, pending } = useAction();
  const [done, setDone] = useState(link?.stopped ?? false);
  const state = !link ? "invalid" : done ? "done" : "ask";
  return (
    <main className="force-light flex min-h-screen flex-col bg-background text-foreground">
      <div className="px-6 pt-5 sm:px-8 lg:px-10">
        <BrandMark />
      </div>
      <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center gap-6 px-6 py-8">
        <div className="grid gap-2" aria-live="polite">
          <h1 className="m-0 type-page">{t(`${state}.title`)}</h1>
          <p className="m-0 text-sm text-muted-foreground">{t(`${state}.text`)}</p>
        </div>
        {state === "ask" ? (
          <Button
            className="justify-self-start"
            loading={pending}
            onClick={() =>
              void run(async () => {
                const { stopped } = await stopStartEmailsFn({ data: search });
                setDone(stopped);
              })
            }
          >
            {t("ask.button")}
          </Button>
        ) : null}
      </div>
      <PublicFooter className="px-6 pt-2 pb-6 sm:px-8 lg:px-10" />
    </main>
  );
}
