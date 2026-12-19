import { escapeHtml, renderEmailShell } from "./email-ui";
import type { EmailMessage } from "./mailer";

export { escapeHtml };

/** What emails show of the company running this instance (its brand settings). */
export type EmailBrand = {
  name: string;
  logoUrl: string | null;
  websiteUrl: string | null;
  /** False hides the "Powered by" line (POWERED_BY=false). */
  poweredBy?: boolean;
};

/**
 * Puts a template's card into the full email: the company's logo and name on top, its website
 * in the footer, and sent under the company's name, so partners see the company, not the
 * software. The footer also says what runs the program.
 */
export function brandEmail(message: EmailMessage, brand: EmailBrand): EmailMessage {
  const name = brand.name.trim();
  // Mail clients block plain-http images, and the logo is the owner's https URL anyway.
  const logoUrl = brand.logoUrl?.startsWith("https://") ? brand.logoUrl : null;
  const website = /^https?:\/\//.test(brand.websiteUrl ?? "") ? brand.websiteUrl : null;
  const html = renderEmailShell({
    brand: { name, logoUrl, website, poweredBy: brand.poweredBy !== false },
    html: message.html,
    subject: message.subject,
    locale: message.locale,
  });
  if (!name) return { ...message, html };
  return {
    ...message,
    html,
    senderName: name,
    text: [message.text, "", "--", name, ...(website ? [website] : [])].join("\n"),
  };
}
