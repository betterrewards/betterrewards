import { useState } from "react";
import { useTranslations } from "use-intl";
import { Card, Field, nativeSelectClass, useAction } from "~/components/kit";
import { PayoutMinimumsField } from "~/components/payout-minimums-field";
import { Button } from "~/components/ui/button";
import { updateSettingsFn } from "~/server/fns/admin";

/** Payouts, "Payout rules": when a batch is prepared, and from what balance someone is in it. */
export function PayoutRulesCard(props: {
  rules: { payoutDay: number | null; payoutMinimums: Record<string, number> };
  isOwner: boolean;
}) {
  const t = useTranslations("settings");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [payoutDay, setPayoutDay] = useState(String(props.rules.payoutDay ?? ""));
  const [payoutMinimums, setPayoutMinimums] = useState(props.rules.payoutMinimums);
  return (
    <Card className="max-w-2xl">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = { payoutDay: payoutDay ? Number(payoutDay) : null, payoutMinimums };
          void run(() => updateSettingsFn({ data }), tc("saved"));
        }}
      >
        <p className="text-sm text-muted-foreground">
          {t(props.isOwner ? "payoutRulesHint" : "ownerOnly")}
        </p>
        <Field label={t("payoutDay")} hint={t("payoutDayHint")} htmlFor="payout-day">
          <select
            id="payout-day"
            className={nativeSelectClass}
            disabled={!props.isOwner}
            value={payoutDay}
            onChange={(event) => setPayoutDay(event.target.value)}
          >
            <option value="">{t("payoutDayManual")}</option>
            {Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
              <option key={day} value={day}>
                {t("payoutDayOption", { day })}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("payoutMinimums")} hint={t("payoutMinimumsHint")}>
          <PayoutMinimumsField
            value={payoutMinimums}
            onChange={setPayoutMinimums}
            disabled={!props.isOwner}
          />
        </Field>
        <div className="flex justify-end">
          <Button type="submit" loading={pending} disabled={!props.isOwner}>
            {tc("save")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
