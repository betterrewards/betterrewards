export const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * Email building blocks in the console's look: a white card, ink text and one ink button.
 * Colour only says what happened to the money (paid, pending, reversed), always next to words.
 * Every block returns table-based HTML with inline styles so it survives Gmail,
 * Outlook and Apple Mail. Pass plain strings: blocks escape everything themselves.
 */

const C = {
  page: "#FAFAFA",
  card: "#FFFFFF",
  soft: "#F4F4F5",
  line: "#E4E4E7",
  ink: "#0A0A0B",
  muted: "#6B6B73",
} as const;

/** The consoles' status colours: text, dot and soft background. */
const STATUS = {
  success: { text: "#0F6B3E", dot: "#159A5B", soft: "#E7F5ED" },
  pending: { text: "#7A4B00", dot: "#C98200", soft: "#FCF2DC" },
  danger: { text: "#B3261E", dot: "#D9382E", soft: "#FCEBE9" },
} as const;

const FONT = {
  display:
    "'Instrument Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  sans: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  mono: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
} as const;

/** "default" is plain news; the others say good, waiting for someone, or bad. */
export type Tone = "default" | keyof typeof STATUS;

const e = escapeHtml;

/** Inbox preview text. The shell moves it to the top of <body>. */
export function preheader(text: string): string {
  return `<div data-preheader style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.page};opacity:0">${e(text)}${"&#847;&zwnj;&nbsp;".repeat(40)}</div>`;
}

/** What this email is about, above the headline; a status gets its colour and a dot. */
export function eyebrow(text: string, tone: Tone = "default"): string {
  const status = tone === "default" ? null : STATUS[tone];
  const dot = status
    ? `<span style="display:inline-block;width:6px;height:6px;border-radius:6px;background:${status.dot};vertical-align:2px;margin-right:7px"></span>`
    : "";
  return `<p style="margin:0 0 8px;font-family:${FONT.sans};font-size:14px;line-height:20px;font-weight:500;color:${status?.text ?? C.muted}">${dot}${e(text)}</p>`;
}

/** The headline. English headlines end with a period; Chinese ones have none. */
export function title(text: string): string {
  return `<h1 class="br-title" style="margin:0 0 12px;font-family:${FONT.display};font-weight:600;font-size:24px;line-height:32px;letter-spacing:-0.02em;color:${C.ink}">${e(text)}</h1>`;
}

export function paragraph(text: string, opts: { muted?: boolean } = {}): string {
  const size = opts.muted
    ? `font-size:14px;line-height:22px;color:${C.muted}`
    : `font-size:16px;line-height:26px;color:${C.ink}`;
  return `<p style="margin:0 0 16px;font-family:${FONT.sans};${size}">${e(text)}</p>`;
}

/** The one feature panel per email: an amount, what it is, and where it came from. */
export function highlight(opts: { label: string; value: string; note?: string }): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 20px;border-collapse:separate">
<tr><td bgcolor="${C.page}" style="background:${C.page};border:1px solid ${C.line};border-radius:12px;padding:18px 20px;font-family:${FONT.sans}">
<p style="margin:0 0 4px;font-size:14px;line-height:20px;color:${C.muted}">${e(opts.label)}</p>
<p class="br-figure" style="margin:0;font-family:${FONT.display};font-weight:600;font-size:36px;line-height:42px;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;color:${C.ink}">${e(opts.value)}</p>
${opts.note ? `<p style="margin:4px 0 0;font-size:14px;line-height:20px;color:${C.muted}">${e(opts.note)}</p>` : ""}
</td></tr></table>`;
}

export type Row = {
  label: string;
  value: string;
  kind?: "text" | "mono" | "code" | "link";
  href?: string;
  /** A line under the value: how to use it. Not for links. */
  hint?: string;
};

/** Label / value list, like the console's detail lists. */
export function rows(items: Row[]): string {
  if (!items.length) return "";
  const cells = items
    .map((r) => {
      const border = `border-bottom:1px solid ${C.line};`;
      if (r.kind === "link" && r.href) {
        return `<tr>
<td colspan="2" style="padding:12px 0;${border}font-family:${FONT.sans}">
<p style="margin:0 0 6px;font-size:14px;line-height:20px;color:${C.muted}">${e(r.label)}</p>
<p style="margin:0;padding:10px 12px;background:${C.soft};border-radius:10px;line-height:20px"><a href="${e(r.href)}" style="font-family:${FONT.mono};font-size:13px;color:${C.ink};text-decoration:underline;overflow-wrap:anywhere">${e(r.value)}</a></p>
</td>
</tr>`;
      }
      let value: string;
      if (r.kind === "code") {
        value = `<span style="display:inline-block;padding:4px 10px;background:${C.soft};border:1px solid ${C.line};border-radius:6px;font-family:${FONT.mono};font-size:14px;font-weight:500;color:${C.ink}">${e(r.value)}</span>`;
      } else if (r.kind === "mono") {
        value = `<span style="font-family:${FONT.mono};font-size:13px;color:${C.ink};overflow-wrap:anywhere">${e(r.value)}</span>`;
      } else {
        value = `<span style="font-family:${FONT.sans};font-size:14px;font-weight:600;color:${C.ink}">${e(r.value)}</span>`;
      }
      const hint = r.hint
        ? `<tr><td colspan="2" style="padding:0 0 12px;${border}font-family:${FONT.sans};font-size:13px;line-height:20px;color:${C.muted}">${e(r.hint)}</td></tr>`
        : "";
      const line = r.hint ? "" : border;
      return `<tr>
<td class="br-row-label" valign="middle" style="padding:12px 12px 12px 0;${line}font-family:${FONT.sans};font-size:14px;line-height:20px;color:${C.muted};white-space:nowrap">${e(r.label)}</td>
<td class="br-row-value" valign="middle" align="right" style="padding:12px 0;${line}line-height:20px">${value}</td>
</tr>${hint}`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;border-top:1px solid ${C.line}">${cells}</table>`;
}

/** A note that stands out: waiting for someone, or a failure. */
export function callout(
  text: string,
  tone: Exclude<Tone, "default">,
  link?: { label: string; url: string },
): string {
  const { soft, text: color } = STATUS[tone];
  const a = link
    ? ` <a href="${e(link.url)}" style="color:${color};font-weight:600;text-decoration:underline">${e(link.label)}</a>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;border-collapse:separate">
<tr><td bgcolor="${soft}" style="background:${soft};border-radius:10px;padding:12px 14px;font-family:${FONT.sans};font-size:14px;line-height:22px;color:${color}">${e(text)}${a}</td></tr></table>`;
}

/** A quoted note from a person (e.g. a brand's reason). */
export function quote(text: string, by?: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px">
<tr><td style="border-left:2px solid ${C.ink};padding:2px 0 2px 16px">
<p style="margin:0;font-family:${FONT.sans};font-size:16px;line-height:26px;color:${C.ink}">“${e(text)}”</p>
${by ? `<p style="margin:4px 0 0;font-family:${FONT.sans};font-size:14px;line-height:20px;color:${C.muted}">${e(by)}</p>` : ""}
</td></tr></table>`;
}

/** Numbered steps. */
export function steps(items: string[]): string {
  const tr = items
    .map(
      (t, i) => `<tr>
<td width="36" valign="top" style="padding:0 0 12px"><div style="width:24px;height:24px;border-radius:6px;background:${C.soft};color:${C.ink};font-family:${FONT.sans};font-size:12px;font-weight:600;line-height:24px;text-align:center">${i + 1}</div></td>
<td valign="top" style="padding:1px 0 12px;font-family:${FONT.sans};font-size:14px;line-height:22px;color:${C.ink}">${e(t)}</td>
</tr>`,
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 8px">${tr}</table>`;
}

/** Bulletproof button. */
export function button(label: string, url: string): string {
  return `<table role="presentation" class="br-btn-wrap" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 4px;border-collapse:separate">
<tr><td bgcolor="${C.ink}" style="background:${C.ink};border-radius:10px;mso-padding-alt:12px 20px">
<a href="${e(url)}" target="_blank" class="br-btn" style="display:inline-block;padding:12px 20px;border-radius:10px;font-family:${FONT.sans};font-size:14px;line-height:20px;font-weight:600;color:#FFFFFF;text-decoration:none">${e(label)}</a>
</td></tr></table>`;
}

/** "Button not working?" plain link, for sign-in emails. */
export function fallbackLink(
  url: string,
  label = "Button not working? Paste this link into your browser:",
): string {
  return `<p style="margin:20px 0 8px;font-family:${FONT.sans};font-size:14px;line-height:20px;color:${C.muted}">${e(label)}</p>
<p style="margin:0 0 4px;padding:10px 12px;background:${C.soft};border-radius:10px;font-family:${FONT.mono};font-size:12px;line-height:18px;color:${C.ink};word-break:break-all">${e(url)}</p>`;
}

/** Text to copy, its line breaks kept, under a label. */
export function copyText(label: string, text: string): string {
  return `<p style="margin:0 0 6px;font-family:${FONT.sans};font-size:14px;line-height:20px;color:${C.muted}">${e(label)}</p>
<p style="margin:0 0 20px;padding:12px 14px;background:${C.soft};border-radius:10px;font-family:${FONT.sans};font-size:14px;line-height:22px;color:${C.ink};overflow-wrap:anywhere">${e(text).replaceAll("\n", "<br>")}</p>`;
}

/** Small print under a hairline, at the bottom of the card. */
export function finePrint(text: string, link?: { label: string; url: string }): string {
  const a = link
    ? ` <a href="${e(link.url)}" style="color:${C.muted};text-decoration:underline">${e(link.label)}</a>`
    : "";
  return `<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid ${C.line};font-family:${FONT.sans};font-size:12px;line-height:18px;color:${C.muted}">${e(text)}${a}</p>`;
}

// ───────────────────────────── Shell ─────────────────────────────

export type EmailBrand = {
  /** The company running this instance, e.g. "Podwise". */
  name?: string | null;
  /** Square logo, at least 80×80, PNG or JPG (SVG is blocked by most clients). */
  logoUrl?: string | null;
  /** e.g. "https://podwise.ai": the name at the top links there. */
  website?: string | null;
  /** The email has a reply-to someone reads: the footer says so. */
  canReply?: boolean;
  /** Show "Partner program powered by betterrewards.network" in the footer. Default true. */
  poweredBy?: boolean;
};

export const replyInvitation = (locale?: "en" | "zh") =>
  locale === "zh" ? "有问题？直接回复这封邮件即可。" : "Questions? Just reply to this email.";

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
    ? `<img src="${e(opts.brand.logoUrl)}" width="32" height="32" alt="" style="display:block;width:32px;height:32px;border-radius:8px;border:0">`
    : name
      ? `<div style="width:32px;height:32px;border-radius:8px;background:${C.ink};font-family:${FONT.display};font-weight:600;font-size:16px;line-height:32px;text-align:center;color:#FFFFFF">${e((Array.from(name)[0] ?? "").toUpperCase())}</div>`
      : "";

  const question = opts.brand.canReply
    ? `<p style="margin:0${poweredBy ? " 0 6px" : ""};font-family:${FONT.sans};font-size:12px;line-height:18px;color:${C.muted}">${e(replyInvitation(opts.locale))}</p>`
    : "";
  const powered = poweredBy
    ? `<p style="margin:0;font-family:${FONT.sans};font-size:12px;line-height:18px;color:${C.muted}">${zh ? "推广计划由 " : "Partner program powered by "}<a href="https://betterrewards.network" style="font-weight:500;color:${C.ink};text-decoration:underline;text-underline-offset:3px">betterrewards.network</a>${zh ? " 提供支持" : ""}</p>`
    : "";
  const footer = question + powered;

  return `<!DOCTYPE html>
<html lang="${zh ? "zh-CN" : "en"}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${e(opts.subject ?? name)}</title>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@600&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  body { margin:0; padding:0; -webkit-text-size-adjust:100%; }
  a { color:${C.ink}; }${zh ? "\n  .br-title { letter-spacing:0 !important; }" : ""}
  @media (max-width: 520px) {
    .br-wrap { padding:20px 12px 28px !important; }
    .br-card { padding:24px 20px !important; }
    .br-title { font-size:22px !important; line-height:29px !important; }
    .br-figure { font-size:32px !important; line-height:38px !important; }
    .br-row-label, .br-row-value { display:block !important; width:100% !important; text-align:left !important; }
    .br-row-label { padding:12px 0 2px !important; border-bottom:0 !important; }
    .br-row-value { padding:0 0 12px !important; }
    .br-btn-wrap { width:100% !important; }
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
  name
    ? `<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="42" valign="middle">${mark}</td><td valign="middle" style="font-family:${FONT.display};font-size:18px;line-height:24px;font-weight:600;letter-spacing:-0.01em;color:${C.ink}">${site ? `<a href="${e(site)}" style="color:${C.ink};text-decoration:none">${e(name)}</a>` : e(name)}</td></tr></table></td></tr>`
    : mark
      ? `<tr><td style="padding:0 4px 16px">${mark}</td></tr>`
      : ""
}
<tr><td class="br-card" bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:32px">
${body}
</td></tr>
${footer ? `<tr><td style="padding:20px 4px 0">${footer}</td></tr>` : ""}
</table>
</td></tr>
</table>
</body>
</html>`;
}
