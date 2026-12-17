import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { Card, CopyField, Empty, PageHeader } from "~/components/kit";
import { useBrand } from "~/components/brand";
import { LinkBuilder, ShareKit } from "~/components/link-builder";
import { NoMembership } from "~/components/no-membership";
import { ProgramSwitcher } from "~/components/portal";
import { getPortal } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/links")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: deps }).catch(() => null),
  component: PortalLinks,
});

/** The referral link, short link and discount code, ready to copy. */
function PortalLinks() {
  const t = useTranslations("portal");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const brand = useBrand();

  if (!data) return <NoMembership />;
  return (
    <>
      <PageHeader
        title={t("linksTitle")}
        description={data.program.name}
        actions={<ProgramSwitcher data={data} to="/portal/links" />}
      />
      {!data.overview ? (
        <Card>
          <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
        </Card>
      ) : (
        <>
          {data.links ? (
            <div className="mb-4">
              <ShareKit
                product={brand.name || data.program.name}
                link={data.links.short ?? data.links.via}
                code={data.overview.codes[0] ?? null}
                discountPercent={data.program.discountBps ? data.program.discountBps / 100 : null}
              />
            </div>
          ) : null}
          <Card title={t("yourLink")}>
            <div className="grid gap-2">
              {data.links ? (
                <CopyField value={data.links.via} label={t("copyReferralLink")} />
              ) : (
                <Empty>{tc("none")}</Empty>
              )}
              {data.links?.short ? (
                <>
                  <div className="text-xs text-muted-foreground">{t("shortLink")}</div>
                  <CopyField value={data.links.short} label={t("copyShortLink")} />
                </>
              ) : null}
              {data.overview.promotionCodes
                .filter((promo) => promo.active)
                .map((promo) => (
                  <div key={promo.code}>
                    <div className="text-xs text-muted-foreground">{t("promotionCode")}</div>
                    <CopyField value={promo.code} label={t("copyPromoCode")} />
                  </div>
                ))}
            </div>
          </Card>
          {data.links ? <LinkBuilder baseLink={data.links.via} /> : null}
          {"promoNotes" in data.program && data.program.promoNotes ? (
            <Card title={t("materials")} className="mt-4">
              <p className="text-sm break-words whitespace-pre-wrap">{data.program.promoNotes}</p>
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}
