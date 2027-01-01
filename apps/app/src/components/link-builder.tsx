import { Check, Copy, Download, ImageDown, Mail, Share2 } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { Card, CopyField, Field, useHydrated } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { partnerShareLink } from "~/lib/links";
import { qrModules, qrPath } from "~/lib/qr";

function downloadCanvas(canvas: HTMLCanvasElement, name: string) {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

/** A PNG of the QR code: what social apps and slide decks take (SVG they often do not). */
function downloadQrPng(value: string) {
  const { dark, size } = qrModules(value);
  const scale = 16;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#0a0a0b";
  for (const [x, y] of dark) ctx.fillRect(x * scale, y * scale, scale, scale);
  downloadCanvas(canvas, "referral-qr.png");
}

/** Wraps `text` into lines no wider than `width` (CJK breaks anywhere, others at spaces). */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  const tokens =
    text.match(/[\u3000-\u9fff\uff00-\uffef]|[^\s\u3000-\u9fff\uff00-\uffef]+\s*|\s+/g) ?? [];
  for (const token of tokens) {
    if (ctx.measureText(line + token).width > width && line) {
      lines.push(line.trimEnd());
      line = token.trimStart();
    } else {
      line += token;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

const posterFont = (weight: number, size: number) =>
  `${weight} ${size}px "Inter", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif`;

/** A 1080×1350 poster (the 4:5 feed format): product, offer, the partner's code and a QR code. */
function downloadPoster(input: {
  product: string;
  headline: string;
  code: string | null;
  codeLabel: string;
  link: string;
  scanLabel: string;
}) {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 1080, 1350);
  ctx.fillStyle = "#0a0a0b";
  ctx.font = posterFont(700, 88);
  ctx.fillText(input.product, 90, 190, 900);
  ctx.font = posterFont(400, 54);
  let y = 300;
  for (const line of wrapLines(ctx, input.headline, 900).slice(0, 3)) {
    ctx.fillText(line, 90, y);
    y += 72;
  }
  if (input.code) {
    ctx.font = posterFont(400, 36);
    ctx.fillStyle = "#6b6b73";
    ctx.fillText(input.codeLabel, 90, y + 60);
    ctx.fillStyle = "#f5f5f6";
    ctx.beginPath();
    ctx.roundRect(90, y + 90, 900, 150, 28);
    ctx.fill();
    ctx.fillStyle = "#0a0a0b";
    ctx.font = posterFont(700, 96);
    ctx.textAlign = "center";
    ctx.fillText(input.code.toUpperCase(), 540, y + 200, 840);
    ctx.textAlign = "left";
  }
  const { dark, size } = qrModules(input.link);
  const qrSize = 420;
  const scale = qrSize / size;
  const qrX = (1080 - qrSize) / 2;
  const qrY = 1350 - qrSize - 150;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(qrX - 20, qrY - 20, qrSize + 40, qrSize + 40, 24);
  ctx.fill();
  ctx.fillStyle = "#0a0a0b";
  for (const [x, yy] of dark) {
    ctx.fillRect(qrX + x * scale, qrY + yy * scale, Math.ceil(scale), Math.ceil(scale));
  }
  ctx.fillStyle = "#6b6b73";
  ctx.font = posterFont(400, 34);
  ctx.textAlign = "center";
  ctx.fillText(input.scanLabel, 540, 1350 - 70);
  downloadCanvas(canvas, `${input.code ?? "referral"}-poster.png`);
}

function CopyText({ value, label }: { value: string; label: string }) {
  const tc = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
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
      {copied ? tc("copied") : label}
    </Button>
  );
}

/**
 * Everything a creator posts with, on one card: the code (where buyers can enter it),
 * a caption to paste, a poster for image-first feeds and the phone's own share sheet (WeChat,
 * Xiaohongshu and the rest live there, not behind web share links).
 */
export function ShareKit(props: {
  product: string;
  link: string;
  code: string | null;
  /** The audience discount in percent, when the program can actually give one. */
  discountPercent: number | null;
  /** Where buyers can pay: in an app they can type the code. */
  platforms: readonly ("web" | "ios" | "android")[];
}) {
  const t = useTranslations("links");
  const inApp = props.platforms.some((platform) => platform !== "web");
  const onWeb = props.platforms.includes("web");
  // On the web only a discount code can be entered (at checkout). A code nobody can enter is not
  // put into captions and posters: those sales would be credited to no one.
  const spokenCode = props.discountPercent || inApp ? props.code : null;
  const [tone, setTone] = useState<"neutral" | "trying" | "using">("neutral");
  const headline =
    props.discountPercent && spokenCode
      ? t("posterHeadlineDiscount", { product: props.product, percent: props.discountPercent })
      : t("posterHeadline", { product: props.product });
  const captionLine = () => {
    const vars = { product: props.product, code: spokenCode?.toUpperCase() ?? "" };
    if (props.discountPercent && spokenCode) {
      const args = { ...vars, percent: props.discountPercent };
      return tone === "neutral"
        ? t("captionNeutralDiscount", args)
        : tone === "trying"
          ? t("captionTryingDiscount", args)
          : t("captionDiscount", args);
    }
    if (spokenCode) {
      return tone === "neutral"
        ? t("captionNeutralCode", vars)
        : tone === "trying"
          ? t("captionTryingCode", vars)
          : t("captionCode", vars);
    }
    return tone === "neutral"
      ? t("captionNeutralPlain", vars)
      : tone === "trying"
        ? t("captionTryingPlain", vars)
        : t("captionPlain", vars);
  };
  const caption = [captionLine(), props.link].join("\n");
  // navigator.share only exists on the client; rendering the button during SSR would
  // mismatch on phones that have it, so it appears only after hydration.
  const hydrated = useHydrated();
  const canShare =
    hydrated && typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <Card title={t("kitTitle")}>
      <p className="mb-4 text-sm text-muted-foreground">{t("kitHint")}</p>
      <div className="grid grid-cols-1 gap-4">
        {props.code ? (
          <div>
            <div className="mb-1 text-xs text-muted-foreground">{t("yourCode")}</div>
            <div className="flex flex-wrap items-center gap-3">
              <code className="rounded-lg border bg-muted px-3 py-1.5 font-mono text-base">
                {props.code.toUpperCase()}
              </code>
              <CopyText value={props.code.toUpperCase()} label={t("copyCode")} />
            </div>
            <p className="mt-1 mb-0 text-xs text-muted-foreground">
              {t(
                inApp && onWeb
                  ? props.discountPercent
                    ? "yourCodeHintBoth"
                    : "yourCodeHintAppWeb"
                  : inApp
                    ? "yourCodeHintApp"
                    : props.discountPercent
                      ? "yourCodeHint"
                      : "yourCodeHintLink",
              )}
            </p>
          </div>
        ) : null}
        {inApp ? (
          <div>
            <div className="mb-1 text-xs text-muted-foreground">{t("countsOn")}</div>
            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {props.platforms.map((platform) => (
                <li
                  key={platform}
                  className="rounded-sm border bg-secondary px-2 py-0.5 text-xs font-medium"
                >
                  {t(`platformNames.${platform}`)}
                </li>
              ))}
            </ul>
            <p className="mt-1 mb-0 text-xs text-muted-foreground">{t("appTip")}</p>
          </div>
        ) : null}
        <div>
          <div className="mb-1 text-xs text-muted-foreground">{t("caption")}</div>
          <div className="mb-2 flex flex-wrap gap-1.5" role="tablist" aria-label={t("caption")}>
            {(
              [
                ["neutral", t("captionToneNeutral")],
                ["trying", t("captionToneTrying")],
                ["using", t("captionToneUsing")],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                role="tab"
                aria-selected={tone === key}
                size="xs"
                variant={tone === key ? "secondary" : "outline"}
                onClick={() => setTone(key)}
              >
                {label}
              </Button>
            ))}
          </div>
          <pre
            data-testid="share-caption"
            className="m-0 rounded-lg border bg-muted p-3 text-sm whitespace-pre-wrap break-words"
          >
            {caption}
          </pre>
          <div className="mt-2 flex flex-wrap gap-2">
            <CopyText value={caption} label={t("copyCaption")} />
            {canShare ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void navigator.share({ text: caption }).catch(() => {})}
              >
                <Share2 className="size-3.5" aria-hidden />
                {t("shareSheet")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                downloadPoster({
                  product: props.product,
                  headline,
                  code: spokenCode,
                  codeLabel: t("posterCodeLabel"),
                  link: props.link,
                  scanLabel: t("posterScan"),
                })
              }
            >
              <ImageDown className="size-3.5" aria-hidden />
              {t("downloadPoster")}
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}

function QrCode({
  value,
  label,
  downloadLabel,
}: {
  value: string;
  label: string;
  downloadLabel: string;
}) {
  const { path, size } = useMemo(() => qrPath(value), [value]);

  function downloadSvg() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="512" height="512"><rect width="100%" height="100%" fill="#ffffff"/><path d="${path}" fill="#0a0a0b"/></svg>`;
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "referral-qr.svg";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <svg
        role="img"
        aria-label={label}
        data-testid="link-qr"
        viewBox={`0 0 ${size} ${size}`}
        className="size-40 rounded-md border bg-white"
      >
        <path d={path} fill="#111" />
      </svg>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => downloadQrPng(value)}>
          <Download className="size-3.5" aria-hidden />
          {downloadLabel}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={downloadSvg}>
          SVG
        </Button>
      </div>
    </div>
  );
}

/**
 * The partner's one link card: the link to share (their short link when there is one), and
 * anything passed as children (codes). Most partners copy it as it is, so pointing it at another
 * page or tagging it with a channel is folded away.
 */
export function LinkBuilder(props: {
  via: string;
  short?: string | null;
  /** The phones the short link takes to the app. */
  shortLinkApps?: readonly ("ios" | "android")[];
  children?: ReactNode;
}) {
  const { children, short = null, shortLinkApps: apps = [] } = props;
  const t = useTranslations("links");
  const [page, setPage] = useState("");
  const [channel, setChannel] = useState("");
  const links = { via: props.via, short };
  const custom = partnerShareLink(links, page, channel);
  const error = "error" in custom ? custom.error : null;
  // While a setting cannot be used, the card keeps the plain link: it works as it is.
  const result = "error" in custom ? { url: short ?? props.via, short: short !== null } : custom;
  return (
    <Card title={t("builder")} className="mt-4">
      <p className="mb-4 text-sm text-muted-foreground">{t("builderHint")}</p>
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="grid min-w-0 flex-1 basis-64 gap-3">
          <div className="min-w-0">
            <div className="mb-1 text-xs text-muted-foreground">{t("yourLink")}</div>
            <div data-testid="built-link" className="min-w-0">
              <CopyField value={result.url} label={t("copyBuiltLink")} />
            </div>
            {short && !result.short ? (
              <p className="mt-1 mb-0 text-xs text-muted-foreground">{t("fullLinkHint")}</p>
            ) : result.short && apps.length > 0 ? (
              <p className="mt-1 mb-0 text-xs text-muted-foreground">
                {t("shortLinkApps", { phones: apps.length > 1 ? "both" : (apps[0] ?? "") })}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild type="button" variant="outline" size="sm">
              <a
                href={`https://x.com/intent/tweet?url=${encodeURIComponent(result.url)}`}
                target="_blank"
                rel="noreferrer noopener"
              >
                <Share2 className="size-3.5" aria-hidden />
                {t("shareX")}
              </a>
            </Button>
            <Button asChild type="button" variant="outline" size="sm">
              <a
                href={`mailto:?subject=${encodeURIComponent(t("shareSubject"))}&body=${encodeURIComponent(result.url)}`}
              >
                <Mail className="size-3.5" aria-hidden />
                {t("shareEmail")}
              </a>
            </Button>
          </div>
          <details>
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
              {t("customize")}
            </summary>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <Field
                label={t("page")}
                hint={t("pageHint")}
                error={error === "page" ? t("pageError") : null}
                htmlFor="link-page"
              >
                <Input
                  id="link-page"
                  placeholder="/pricing"
                  value={page}
                  onChange={(event) => setPage(event.target.value)}
                />
              </Field>
              <Field
                label={t("channel")}
                hint={t("channelHint")}
                error={error === "channel" ? t("channelError") : null}
                htmlFor="link-channel"
              >
                <Input
                  id="link-channel"
                  placeholder="youtube"
                  maxLength={40}
                  value={channel}
                  onChange={(event) => setChannel(event.target.value)}
                />
              </Field>
            </div>
          </details>
        </div>
        <QrCode value={result.url} label={t("qr")} downloadLabel={t("downloadQr")} />
      </div>
      {children ? (
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-3 border-t pt-4">{children}</div>
      ) : null}
    </Card>
  );
}
