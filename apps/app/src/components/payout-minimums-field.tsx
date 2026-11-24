import { formatMinorUnits, parseMajorUnits } from "@betterrewards/core";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { nativeSelectClass } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

const COMMON_CURRENCIES = ["usd", "eur", "gbp", "cad", "aud", "jpy", "cny", "chf", "sek", "inr"];

type Row = { currency: string; amount: string };

function toRecord(rows: Row[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const row of rows) {
    const minor = parseMajorUnits(row.amount.trim(), row.currency);
    if (minor !== null && minor >= 0) result[row.currency] = minor;
  }
  return result;
}

/** Minimum payout per currency, edited as currency + amount rows (stored in minor units). */
export function PayoutMinimumsField(props: {
  id?: string;
  value: Record<string, number>;
  onChange: (value: Record<string, number>) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("settings");
  const [rows, setRows] = useState<Row[]>(() =>
    Object.entries(props.value).map(([currency, amount]) => ({
      currency,
      amount: formatMinorUnits(amount, currency),
    })),
  );

  const update = (next: Row[]) => {
    setRows(next);
    props.onChange(toRecord(next));
  };
  const used = new Set(rows.map((row) => row.currency));
  const nextCurrency = COMMON_CURRENCIES.find((currency) => !used.has(currency));

  return (
    <div id={props.id} className="grid gap-2">
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("payoutMinimumsNone")}</p>
      ) : null}
      {rows.map((row, index) => (
        <div key={row.currency} className="grid grid-cols-[100px_1fr_auto] gap-2">
          <select
            aria-label={t("currency")}
            className={nativeSelectClass}
            disabled={props.disabled}
            value={row.currency}
            onChange={(event) =>
              update(
                rows.map((item, i) =>
                  i === index ? { ...item, currency: event.target.value } : item,
                ),
              )
            }
          >
            {[...new Set([row.currency, ...COMMON_CURRENCIES])]
              .filter((currency) => currency === row.currency || !used.has(currency))
              .map((currency) => (
                <option key={currency} value={currency}>
                  {currency.toUpperCase()}
                </option>
              ))}
          </select>
          <Input
            aria-label={t("amount")}
            inputMode="decimal"
            pattern="[0-9]+(\.[0-9]+)?"
            disabled={props.disabled}
            value={row.amount}
            onChange={(event) =>
              update(
                rows.map((item, i) =>
                  i === index ? { ...item, amount: event.target.value } : item,
                ),
              )
            }
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.disabled}
            aria-label={t("remove")}
            onClick={() => update(rows.filter((_, i) => i !== index))}
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      ))}
      {nextCurrency ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={props.disabled}
            onClick={() => update([...rows, { currency: nextCurrency, amount: "100" }])}
          >
            <Plus className="size-3.5" aria-hidden />
            {t("addCurrency")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
