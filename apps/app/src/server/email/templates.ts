import type { EmailMessage } from "./mailer";

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Sign-in email for better-auth's magic link plugin. Keep the expiry in sync with the plugin. */
export function magicLinkEmail(input: {
  to: string;
  url: string;
  expiresInMinutes: number;
}): EmailMessage {
  const url = escapeHtml(input.url);
  return {
    to: input.to,
    subject: "Your sign-in link",
    text: [
      "Use the link below to sign in.",
      `It works once and expires in ${input.expiresInMinutes} minutes.`,
      "",
      input.url,
      "",
      "If you did not request this, you can ignore this email.",
    ].join("\n"),
    html: [
      `<p>Use the button below to sign in. It works once and expires in ${input.expiresInMinutes} minutes.</p>`,
      `<p><a href="${url}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;border-radius:6px;text-decoration:none">Sign in</a></p>`,
      `<p style="color:#666;font-size:13px">Or paste this URL into your browser:<br>${url}</p>`,
      `<p style="color:#666;font-size:13px">If you did not request this, you can ignore this email.</p>`,
    ].join("\n"),
  };
}
