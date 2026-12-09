import { Check, Copy, Download, ImageDown, Mail, Share2 } from "lucide-react";
import qrcode from "qrcode-generator";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { Card, CopyField, Field } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

/** Builds a link to any page of the product, optionally tagged with the partner's channel. */
export function buildPartnerLink(
  base: string,
  page: string,
  channel: string,
): { url: string } | { error: "page" | "channel" } {
  const baseUrl = new URL(base);
  let target: URL;
  try {
    target = new URL(page.trim() || baseUrl.pathname + baseUrl.search, baseUrl);
  } catch {
    return { error: "page" };
  }
  if (target.origin !== baseUrl.origin) return { error: "page" };
  target.searchParams.set("via", baseUrl.searchParams.get("via") ?? "");
  const tag = channel.trim().toLowerCase();
  if (tag) {
    if (!/^[a-z0-9_-]{1,40}$/.test(tag)) return { error: "channel" };
    target.searchParams.set("br_ch", tag);
  }
  return { url: target.toString() };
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
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const count = qr.getModuleCount();
    let d = "";
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) d += `M${col + 2} ${row + 2}h1v1h-1z`;
      }
    }
    return { path: d, size: count + 4 };
  }, [value]);

  function downloadSvg() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="512" height="512"><rect width="100%" height="100%" fill="#ffffff"/><path d="${path}" fill="#111111"/></svg>`;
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

export function LinkBuilder({ baseLink }: { baseLink: string }) {
  const t = useTranslations("links");
  const [page, setPage] = useState("");
  const [channel, setChannel] = useState("");
  const result = buildPartnerLink(baseLink, page, channel);
  return (
    <Card title={t("builder")} className="mt-4">
      <p className="mb-4 text-sm text-muted-foreground">{t("builderHint")}</p>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("page")} hint={t("pageHint")} htmlFor="link-page">
          <Input
            id="link-page"
            placeholder="/pricing"
            value={page}
            onChange={(event) => setPage(event.target.value)}
          />
        </Field>
        <Field label={t("channel")} hint={t("channelHint")} htmlFor="link-channel">
          <Input
            id="link-channel"
            placeholder="youtube"
            maxLength={40}
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          />
        </Field>
      </div>
      {"url" in result ? (
        <div className="mt-4 flex flex-wrap items-start justify-between gap-6 border-t pt-4">
          <div className="grid min-w-0 flex-1 basis-64 gap-3">
            <div className="min-w-0">
              <div className="mb-1 text-xs text-muted-foreground">{t("yourLink")}</div>
              <div data-testid="built-link" className="min-w-0">
                <CopyField value={result.url} />
              </div>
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
          </div>
          <QrCode value={result.url} label={t("qr")} downloadLabel={t("downloadQr")} />
        </div>
      ) : (
        <p className="mt-4 text-sm text-destructive">
          {result.error === "page" ? t("pageError") : t("channelError")}
        </p>
      )}
    </Card>
  );
}
