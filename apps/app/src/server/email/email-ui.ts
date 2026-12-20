export const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * Email building blocks in the app's look: cream paper, cobalt ink, one bold headline, one sun.
 * Every block returns table-based HTML with inline styles so it survives Gmail,
 * Outlook and Apple Mail. Pass plain strings: blocks escape everything themselves.
 */

export const C = {
  page: "#FCEBD2",
  card: "#FFF5E6",
  line: "#EBD3AF",
  lineStrong: "#D9BF98",
  ink: "#17183B",
  muted: "#4A4B6A",
  cobalt: "#1C2BB5",
  cream: "#FCEBD2",
  lilac: "#E4E0EE",
  sun: "#F0663A",
  peach: "#F7B07A",
  warnSoft: "#FDEBD3",
  warnText: "#8A3B12",
  dangerSoft: "#FBE4E1",
  dangerLine: "#F3B8B1",
  danger: "#B42318",
  successSoft: "#E3F3E6",
  success: "#1E8E3E",
  successText: "#1E6B33",
} as const;

export const FONT = {
  display:
    "'Instrument Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  sans: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  mono: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
} as const;

export type Tone = "default" | "sun" | "success" | "danger";

const e = escapeHtml;
const DOT: Record<Tone, string> = {
  default: C.cobalt,
  sun: C.sun,
  success: C.success,
  danger: C.danger,
};

/** Inbox preview text. The shell moves it to the top of <body>. */
export function preheader(text: string): string {
  return `<div data-preheader style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.card};opacity:0">${e(text)}${"&#847;&zwnj;&nbsp;".repeat(40)}</div>`;
}

/** Small uppercase label above the headline, with a coloured dot. */
export function eyebrow(text: string, tone: Tone = "default"): string {
  return `<p style="margin:0 0 14px;font-family:${FONT.sans};font-size:11px;line-height:16px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:${C.muted}"><span style="display:inline-block;width:7px;height:7px;border-radius:7px;background:${DOT[tone]};vertical-align:1px;margin-right:8px"></span>${e(text)}</p>`;
}

/** The display headline. Headlines end with a period. */
export function title(text: string, accent: string = C.cobalt): string {
  return `<h1 class="br-title" style="margin:0 0 16px;font-family:${FONT.display};font-weight:600;font-size:34px;line-height:38px;letter-spacing:-0.03em;color:${accent}">${e(text)}</h1>`;
}

export function paragraph(text: string, opts: { muted?: boolean; size?: number } = {}): string {
  const size = opts.size ?? 16;
  return `<p style="margin:0 0 14px;font-family:${FONT.sans};font-size:${size}px;line-height:${Math.round(size * 1.6)}px;color:${opts.muted ? C.muted : C.ink}">${e(text)}</p>`;
}

/**
 * The one feature panel per email: a big number on cobalt halftone with the sun.
 * Gradients are progressive enhancement — clients that strip them show solid cobalt.
 */
export function highlight(opts: {
  label: string;
  value: string;
  note?: string;
  accent?: string;
}): string {
  const bg = opts.accent ?? C.cobalt;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 22px;border-collapse:separate">
<tr><td bgcolor="${bg}" style="background-color:${bg};background-image:radial-gradient(rgba(252,235,210,0.16) 1.2px, transparent 1.6px);background-size:9px 9px;border-radius:16px;padding:22px 24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="top" style="font-family:${FONT.sans}">
<p style="margin:0 0 8px;font-size:11px;line-height:16px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;color:${C.lilac}">${e(opts.label)}</p>
<p class="br-figure" style="margin:0;font-family:${FONT.display};font-weight:600;font-size:46px;line-height:48px;letter-spacing:-0.03em;font-variant-numeric:tabular-nums;color:${C.cream}">${e(opts.value)}</p>
${opts.note ? `<p style="margin:10px 0 0;font-size:14px;line-height:20px;color:${C.lilac}">${e(opts.note)}</p>` : ""}
</td>
<td width="64" valign="top" align="right" aria-hidden="true"><div style="width:52px;height:52px;border-radius:52px;background-color:${C.sun};background-image:radial-gradient(#FFD9A8 2px, transparent 2.5px);background-size:9px 9px;line-height:52px;font-size:0">&nbsp;</div></td>
</tr></table>
</td></tr></table>`;
}

export type Row = {
  label: string;
  value: string;
  kind?: "text" | "mono" | "code" | "link";
  href?: string;
};

/** Label / value list with an ink rule on top, like the dashboard detail lists. */
export function rows(items: Row[]): string {
  if (!items.length) return "";
  const cells = items
    .map((r, i) => {
      const last = i === items.length - 1;
      const border = last ? "" : `border-bottom:1px solid ${C.line};`;
      if (r.kind === "link" && r.href) {
        return `<tr>
<td colspan="2" style="padding:13px 0;${border}font-family:${FONT.sans}">
<p style="margin:0 0 6px;font-size:13px;line-height:18px;color:${C.muted}">${e(r.label)}</p>
<p style="margin:0;padding:10px 12px;background:${C.page};border-radius:10px;line-height:20px"><a href="${e(r.href)}" style="font-family:${FONT.mono};font-size:13px;color:${C.cobalt};text-decoration:underline;overflow-wrap:anywhere">${e(r.value)}</a></p>
</td>
</tr>`;
      }
      let value: string;
      if (r.kind === "code") {
        value = `<span style="display:inline-block;padding:5px 10px;border:1.5px dashed ${C.ink};border-radius:8px;font-family:${FONT.mono};font-size:14px;font-weight:500;letter-spacing:0.08em;color:${C.ink}">${e(r.value)}</span>`;
      } else if (r.kind === "mono") {
        value = `<span style="font-family:${FONT.mono};font-size:13px;color:${C.ink};overflow-wrap:anywhere">${e(r.value)}</span>`;
      } else {
        value = `<span style="font-family:${FONT.sans};font-size:15px;font-weight:600;color:${C.ink}">${e(r.value)}</span>`;
      }
      return `<tr>
<td class="br-row-label" valign="middle" style="padding:13px 12px 13px 0;${border}font-family:${FONT.sans};font-size:13px;line-height:18px;color:${C.muted};white-space:nowrap">${e(r.label)}</td>
<td class="br-row-value" valign="middle" align="right" style="padding:13px 0;${border}line-height:20px">${value}</td>
</tr>`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 22px;border-top:1.5px solid ${C.ink}">${cells}</table>`;
}

/** Coloured note: info (cream), warn (peach), danger (soft red), success (soft green). */
export function callout(
  text: string,
  tone: "info" | "warn" | "danger" | "success" = "info",
  link?: { label: string; url: string },
): string {
  const s = {
    info: { bg: C.page, line: C.line, fg: C.ink },
    warn: { bg: C.warnSoft, line: C.peach, fg: C.warnText },
    danger: { bg: C.dangerSoft, line: C.dangerLine, fg: C.danger },
    success: { bg: C.successSoft, line: C.successSoft, fg: C.successText },
  }[tone];
  const a = link
    ? ` <a href="${e(link.url)}" style="color:${s.fg};font-weight:700;text-decoration:underline">${e(link.label)}</a>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 22px;border-collapse:separate">
<tr><td bgcolor="${s.bg}" style="background:${s.bg};border:1px solid ${s.line};border-radius:14px;padding:14px 16px;font-family:${FONT.sans};font-size:14px;line-height:21px;color:${s.fg}">${e(text)}${a}</td></tr></table>`;
}

/** A quoted note from a person (e.g. a brand's reason). */
export function quote(text: string, by?: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 22px">
<tr><td style="border-left:3px solid ${C.sun};padding:4px 0 4px 16px">
<p style="margin:0;font-family:${FONT.display};font-weight:500;font-size:19px;line-height:26px;color:${C.ink}">“${e(text)}”</p>
${by ? `<p style="margin:6px 0 0;font-family:${FONT.sans};font-size:13px;line-height:18px;color:${C.muted}">${e(by)}</p>` : ""}
</td></tr></table>`;
}

/** Numbered steps with circled numbers; the last one is the sun. */
export function steps(items: string[]): string {
  const tr = items
    .map((t, i) => {
      const last = i === items.length - 1;
      const dot = last
        ? `background:${C.sun};color:${C.ink};border:1.5px solid ${C.sun}`
        : `background:${C.card};color:${C.ink};border:1.5px solid ${C.ink}`;
      return `<tr>
<td width="40" valign="top" style="padding:0 0 12px"><div style="width:27px;height:27px;border-radius:27px;${dot};font-family:${FONT.mono};font-size:12px;line-height:27px;text-align:center">${i + 1}</div></td>
<td valign="top" style="padding:4px 0 12px;font-family:${FONT.sans};font-size:15px;line-height:21px;color:${C.ink}">${e(t)}</td>
</tr>`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 14px">${tr}</table>`;
}

/** Bulletproof pill button. */
export function button(label: string, url: string, accent: string = C.cobalt): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:10px 0 6px;border-collapse:separate">
<tr><td bgcolor="${accent}" style="background:${accent};border-radius:999px;mso-padding-alt:15px 28px">
<a href="${e(url)}" target="_blank" class="br-btn" style="display:inline-block;padding:15px 28px;border-radius:999px;font-family:${FONT.sans};font-size:14px;line-height:18px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${C.cream};text-decoration:none">${e(label)}&nbsp;&rarr;</a>
</td></tr></table>`;
}

/** "Button not working?" plain link, for sign-in emails. */
export function fallbackLink(
  url: string,
  label = "Button not working? Paste this link into your browser:",
): string {
  return `<p style="margin:18px 0 6px;font-family:${FONT.sans};font-size:13px;line-height:18px;color:${C.muted}">${e(label)}</p>
<p style="margin:0 0 6px;padding:10px 12px;background:${C.page};border-radius:10px;font-family:${FONT.mono};font-size:12px;line-height:18px;color:${C.ink};word-break:break-all">${e(url)}</p>`;
}

/** Small print under a hairline, at the bottom of the card. */
export function finePrint(text: string): string {
  return `<p style="margin:24px 0 0;padding-top:18px;border-top:1px solid ${C.line};font-family:${FONT.sans};font-size:13px;line-height:19px;color:${C.muted}">${e(text)}</p>`;
}

// ───────────────────────────── Shell ─────────────────────────────

export type EmailBrand = {
  /** The company running this instance, e.g. "Podwise". */
  name?: string | null;
  /** Square logo, at least 80×80, PNG or JPG (SVG is blocked by most clients). */
  logoUrl?: string | null;
  /** e.g. "https://podwise.ai": the name at the top links there. */
  website?: string | null;
  /** Optional brand colour for the button and feature panel. Defaults to cobalt. */
  color?: string | null;
  /** Show "Partner program powered by betterrewards.network" in the footer. Default true. */
  poweredBy?: boolean;
};

/**
 * The full email document around a template's `html`. Use it where the current
 * logo + footer shell is built (the code that wraps EmailMessage.html before sending).
 */
export function renderEmailShell(opts: {
  brand: EmailBrand;
  html: string;
  subject?: string;
  /** The recipient's language: the footer and `<html lang>` follow it. */
  locale?: "en" | "zh";
}): string {
  const zh = opts.locale === "zh";
  const name = opts.brand.name?.trim() || "";
  const site = opts.brand.website?.trim() || "";
  const poweredBy = opts.brand.poweredBy !== false;

  // Hoist the preheader to the very top of <body> so inboxes show it as preview text.
  const m = opts.html.match(/<div data-preheader[\s\S]*?<\/div>/);
  const pre = m ? m[0] : "";
  const body = m ? opts.html.replace(pre, "") : opts.html;

  const mark = opts.brand.logoUrl
    ? `<img src="${e(opts.brand.logoUrl)}" width="40" height="40" alt="" style="display:block;width:40px;height:40px;border-radius:12px;border:0">`
    : name
      ? `<div style="width:40px;height:40px;border-radius:12px;background:${C.sun};font-family:${FONT.display};font-weight:600;font-size:22px;line-height:40px;text-align:center;color:${C.ink}">${e((Array.from(name)[0] ?? "").toUpperCase())}</div>`
      : "";

  const footer = [
    poweredBy
      ? `<p style="margin:0;font-family:${FONT.sans};font-size:14px;line-height:22px;color:${C.muted}">${zh ? "推广计划由 " : "Partner program powered by "}<a href="https://betterrewards.network" style="font-family:${FONT.display};font-weight:600;font-size:18px;color:${C.ink};text-decoration:underline;text-decoration-color:${C.lineStrong};text-underline-offset:3px">betterrewards.network</a>${zh ? " 提供支持" : ""}</p>`
      : "",
  ].join("");

  return `<!DOCTYPE html>
<html lang="${zh ? "zh-CN" : "en"}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${e(opts.subject ?? name)}</title>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@500;600&family=Inter:wght@400;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  body { margin:0; padding:0; -webkit-text-size-adjust:100%; }
  a { color:${C.cobalt}; }
  @media (max-width: 520px) {
    .br-wrap { padding:20px 12px 28px !important; }
    .br-card { padding:28px 22px 26px !important; }
    .br-title { font-size:29px !important; line-height:33px !important; }
    .br-figure { font-size:38px !important; line-height:42px !important; }
    .br-row-label, .br-row-value { display:block !important; width:100% !important; text-align:left !important; border-bottom:0 !important; }
    .br-row-label { padding:12px 0 2px !important; }
    .br-row-value { padding:0 0 12px !important; border-bottom:1px solid ${C.line} !important; }
    .br-btn { display:block !important; text-align:center !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${C.page}">
${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background:${C.page}">
<tr><td align="center" class="br-wrap" style="padding:36px 16px 40px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
${
  mark || name
    ? `<tr><td style="padding:0 4px 18px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${mark ? `<td width="52" valign="middle">${mark}</td>` : ""}<td valign="middle" style="font-family:${FONT.display};font-size:32px;line-height:36px;font-weight:600;letter-spacing:-0.03em;color:${C.ink}">${site ? `<a href="${e(site)}" style="color:${C.ink};text-decoration:none">${e(name)}</a>` : e(name)}</td></tr></table></td></tr>`
    : ""
}
<tr><td class="br-card" bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.line};border-radius:22px;padding:36px 36px 32px">
${body}
</td></tr>
<tr><td style="padding:22px 4px 0">${footer}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
