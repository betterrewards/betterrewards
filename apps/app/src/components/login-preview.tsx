import { Check, TrendingUp } from "lucide-react";
import { useTranslations } from "use-intl";

// Daily commission for the sample sparkline, oldest first.
const SERIES = [8, 14, 11, 19, 16, 24, 21, 30, 26, 34, 29, 41, 37, 46];

function sparkline(width: number, height: number) {
  const max = Math.max(...SERIES);
  const step = width / (SERIES.length - 1);
  const points = SERIES.map(
    (value, index) => [index * step, height - (value / max) * (height - 6) - 3] as const,
  );
  const line = points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`);
  return {
    line: line.join(" "),
    area: `${line.join(" ")} L${width} ${height} L0 ${height} Z`,
    last: points.at(-1) ?? ([width, 0] as const),
  };
}

/**
 * A still of the partner portal for the sign-in panel: what a partner gets once in. The figures are
 * a fixed sample, drawn with the theme tokens so it follows the instance's own colours.
 */
export function LoginPreview() {
  const t = useTranslations("login.preview");
  const chart = sparkline(300, 84);

  return (
    <div aria-hidden className="relative mx-auto h-[318px] w-full max-w-[480px] select-none">
      <div className="absolute top-8 left-0 w-[78%] rounded-xl border bg-card p-5 shadow-sm">
        <span className="text-xs font-medium text-muted-foreground">{t("earned")}</span>
        <div className="mt-2 flex items-center gap-2.5">
          <span className="font-display text-[34px] leading-none tracking-[-0.02em] text-foreground tabular-nums">
            $526.80
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-chart-3/15 px-2 py-0.5 text-xs font-medium text-chart-3 tabular-nums">
            <TrendingUp className="size-3" />
            +34.7%
          </span>
        </div>
        <svg viewBox="0 0 300 84" className="mt-4 h-[84px] w-full text-primary">
          <defs>
            <linearGradient id="login-preview-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity="0.18" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={chart.area} fill="url(#login-preview-fill)" />
          <path
            d={chart.line}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx={chart.last[0] - 1} cy={chart.last[1]} r="4" className="fill-sun" />
        </svg>
      </div>

      <div className="absolute right-0 bottom-0 w-[58%] rounded-xl border bg-card p-4 shadow-md">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">{t("nextPayout")}</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-chart-3/15 px-2 py-0.5 text-xs font-medium text-chart-3">
            <Check className="size-3" />
            {t("ready")}
          </span>
        </div>
        <div className="mt-1.5 font-display text-2xl leading-none text-foreground tabular-nums">
          $391.20
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full w-[78%] rounded-full bg-primary" />
        </div>
        <div className="mt-1.5 text-xs text-muted-foreground">{t("payoutDate")}</div>
      </div>

      <div className="absolute top-0 right-2 flex items-center gap-2.5 rounded-xl border bg-card py-2 pr-3.5 pl-2 shadow-md">
        <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-sun font-display text-sm text-sun-foreground">
          M
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="text-xs font-medium text-foreground">{t("newSale")}</span>
          <span className="text-xs text-muted-foreground">{t("newSaleDetail")}</span>
        </span>
        <span className="ml-1 text-sm font-semibold text-chart-3 tabular-nums">+$24.00</span>
      </div>
    </div>
  );
}
