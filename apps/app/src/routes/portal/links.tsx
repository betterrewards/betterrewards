import { createFileRoute } from "@tanstack/react-router";
import { Check, Copy, Download } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { Card, CopyField, Empty, PageHeader } from "~/components/kit";
import { useBrand } from "~/components/brand";
import { LinkBuilder, ShareKit } from "~/components/link-builder";
import { NoMembership } from "~/components/no-membership";
import { ProgramSwitcher } from "~/components/portal";
import { Button } from "~/components/ui/button";
import { buildPartnerMaterialLink } from "~/lib/links";
import { fillMaterialText, materialTextNeedsLink } from "~/lib/materials";
import { getPortal } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/links")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: { ...deps, materials: true } }).catch(() => null),
  component: PortalLinks,
});

type PortalData = Awaited<ReturnType<typeof getPortal>>;
type PortalMaterial = PortalData["materials"][number];

function CopyTextButton(props: { value: string; label: string }) {
  const tc = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        void navigator.clipboard.writeText(props.value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? (
        <Check className="size-3.5" aria-hidden />
      ) : (
        <Copy className="size-3.5" aria-hidden />
      )}
      {copied ? tc("copied") : props.label}
    </Button>
  );
}

/** One material as this partner gets it: their link/code filled in, their via stamped on. */
function MaterialItem(props: {
  material: PortalMaterial;
  partnerLink: string | null;
  code: string | null;
}) {
  const t = useTranslations("materials");
  const { material } = props;
  if (material.kind === "text" && material.body !== null) {
    const filled = fillMaterialText(material.body, { link: props.partnerLink, code: props.code });
    // A text that needs this partner's link but has none (a closed program) is shown
    // but never offered for copying with its placeholder still in it.
    const copyable =
      (!materialTextNeedsLink(material.body) || props.partnerLink !== null) &&
      (!material.body.includes("{code}") || props.code !== null);
    return (
      <div>
        <h3 className="mb-1 text-sm font-medium break-words">{material.title}</h3>
        <p className="rounded-lg border bg-muted p-3 text-sm break-words whitespace-pre-wrap">
          {filled}
        </p>
        {copyable ? (
          <div className="mt-2">
            <CopyTextButton value={filled} label={t("copyText")} />
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">{t("linkUnavailable")}</p>
        )}
      </div>
    );
  }
  if (material.kind === "link" && material.url !== null) {
    if (!props.code) return null;
    const partnerUrl = buildPartnerMaterialLink(material.url, props.code);
    if (!partnerUrl) return null;
    return (
      <div className="min-w-0">
        <div className="mb-1 text-sm font-medium break-words">{material.title}</div>
        <CopyField value={partnerUrl} />
      </div>
    );
  }
  if (material.kind === "image") {
    return (
      <div>
        <h3 className="mb-1 text-sm font-medium break-words">{material.title}</h3>
        <div className="aspect-[4/3] w-full max-w-md overflow-hidden rounded-lg border bg-muted">
          <img
            src={`/api/materials/${material.id}`}
            alt={material.title}
            loading="lazy"
            className="size-full object-contain"
          />
        </div>
        <div className="mt-2">
          <Button asChild type="button" variant="outline" size="sm">
            <a href={`/api/materials/${material.id}?download=1`}>
              <Download className="size-3.5" aria-hidden />
              {t("downloadImage")}
            </a>
          </Button>
        </div>
      </div>
    );
  }
  return null;
}

/** The referral link, short link and discount code, ready to copy. */
function PortalLinks() {
  const t = useTranslations("portal");
  const tp = useTranslations("programs");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const brand = useBrand();

  if (!data) return <NoMembership />;
  // Normally the discount code is the referral code itself, which the first card shows. An owner
  // can also give a partner a code they already had at the payment provider.
  const shownCode = data.overview?.codes[0]?.toLowerCase();
  const activePromos =
    data.overview?.promotionCodes.filter(
      (promo) => promo.active && promo.code.toLowerCase() !== shownCode,
    ) ?? [];
  // The partner's own link, the share kit's choice: short link first, else the via link.
  const partnerLink = data.links ? (data.links.short ?? data.links.via) : null;
  // A closed program's links and codes no longer work: nothing with them in it is offered.
  const code = data.links ? (data.overview?.codes[0] ?? null) : null;
  const materials = data.materials.filter((material) => material.kind !== "link" || code !== null);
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
            <div>
              <ShareKit
                product={brand.name || data.program.name}
                link={data.links.short ?? data.links.via}
                code={data.overview.codes[0] ?? null}
                discountPercent={data.program.discountBps ? data.program.discountBps / 100 : null}
                platforms={data.platforms}
              />
            </div>
          ) : null}
          {/* One link card: the link to share (adjustable), then the codes. */}
          {data.links ? (
            <LinkBuilder
              via={data.links.via}
              short={data.links.short}
              shortLinkApps={data.links.shortApps}
            >
              {activePromos.length > 0
                ? activePromos.map((promo) => (
                    <div key={promo.code}>
                      <div className="mb-1 text-xs text-muted-foreground">{t("promotionCode")}</div>
                      <CopyField value={promo.code} label={t("copyPromoCode")} />
                    </div>
                  ))
                : null}
            </LinkBuilder>
          ) : (
            <Card>
              <Empty>{tc("none")}</Empty>
            </Card>
          )}
          {"promoNotes" in data.program && data.program.promoNotes ? (
            <Card title={tp("promoNotes")} className="mt-4">
              <p className="text-sm break-words whitespace-pre-wrap">{data.program.promoNotes}</p>
            </Card>
          ) : null}
          {materials.length > 0 ? (
            <Card title={t("materials")} className="mt-4">
              <div className="grid grid-cols-1 gap-4">
                {materials.map((material) => (
                  <MaterialItem
                    key={material.id}
                    material={material}
                    partnerLink={partnerLink}
                    code={code}
                  />
                ))}
              </div>
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}
