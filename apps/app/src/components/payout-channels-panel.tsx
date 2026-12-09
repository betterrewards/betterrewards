import { useTranslations } from "use-intl";
import { Card } from "~/components/kit";
import { PayPalChannelCard } from "~/components/payout-channels/paypal-card";
import { WiseChannelCard } from "~/components/payout-channels/wise-card";
import type { PayoutProvidersPublicView } from "~/server/payout-providers/registry";

export function PayoutChannelsPanel({
  providers,
  isOwner,
}: {
  providers: PayoutProvidersPublicView;
  isOwner: boolean;
}) {
  const t = useTranslations("payouts");
  const tp = useTranslations("portal");

  return (
    <div className="grid gap-4">
      <Card title={t("channelsOverviewTitle")}>
        <p className="text-sm text-muted-foreground">{t("channelsOverviewHint")}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-foreground">{t("partnerVisibleMethods")}:</span>
          {providers.availableMethods.map((method) => (
            <span
              key={method}
              className="rounded-full border bg-muted/40 px-2.5 py-0.5 font-medium"
            >
              {tp(`methods.${method}`)}
            </span>
          ))}
        </div>
        {!isOwner ? (
          <p className="mt-3 text-xs text-muted-foreground">{t("channelsOwnerOnly")}</p>
        ) : null}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <PayPalChannelCard config={providers.paypal} isOwner={isOwner} />
        <WiseChannelCard config={providers.wise} isOwner={isOwner} />
      </div>
    </div>
  );
}
