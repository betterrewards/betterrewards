import type { EmailMessage } from "./mailer";

/** What emails show of the company running this instance (its brand settings). */
export type EmailBrand = { name: string; logoUrl: string | null; websiteUrl: string | null };

export const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/**
 * Puts the company's logo and name around a message and sends it under the company's name, so
 * partners see the company, not the software. Unchanged until the owner has named the company.
 */
export function brandEmail(message: EmailMessage, brand: EmailBrand): EmailMessage {
  const name = brand.name.trim();
  if (!name) return message;
  // Mail clients block plain-http images, and the logo is the owner's https URL anyway.
  const logo = brand.logoUrl?.startsWith("https://") ? brand.logoUrl : null;
  const website = /^https?:\/\//.test(brand.websiteUrl ?? "") ? brand.websiteUrl : null;
  const mark = [
    logo
      ? `<img src="${escapeHtml(logo)}" alt="" width="32" height="32" style="width:32px;height:32px;border-radius:6px;vertical-align:middle;margin-right:10px">`
      : "",
    `<span style="vertical-align:middle;font-size:17px;font-weight:600;color:#111">${escapeHtml(name)}</span>`,
  ].join("");
  const header = website
    ? `<a href="${escapeHtml(website)}" style="text-decoration:none">${mark}</a>`
    : mark;
  const footer = website
    ? `${escapeHtml(name)} · <a href="${escapeHtml(website)}" style="color:#666">${escapeHtml(hostOf(website))}</a>`
    : escapeHtml(name);
  return {
    ...message,
    senderName: name,
    text: [message.text, "", "--", name, ...(website ? [website] : [])].join("\n"),
    html: [
      `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#111;max-width:560px">`,
      `<p style="margin:0 0 24px">${header}</p>`,
      message.html,
      `<p style="margin:32px 0 0;padding-top:16px;border-top:1px solid #eee;color:#666;font-size:12px">${footer}</p>`,
      `</div>`,
    ].join("\n"),
  };
}
