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

function simpleEmail(input: {
  to: string;
  subject: string;
  lines: string[];
  link?: { label: string; url: string };
}): EmailMessage {
  const text = [
    ...input.lines,
    ...(input.link ? ["", `${input.link.label}: ${input.link.url}`] : []),
  ];
  const html = [
    ...input.lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    ...(input.link
      ? [
          `<p><a href="${escapeHtml(input.link.url)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(input.link.label)}</a></p>`,
        ]
      : []),
  ];
  return { to: input.to, subject: input.subject, text: text.join("\n"), html: html.join("\n") };
}

/** To the owner and admins: someone applied through the join page. */
export function partnerAppliedEmail(input: {
  to: string;
  partnerName: string;
  programName: string;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `New partner application: ${input.partnerName}`,
    lines: [`${input.partnerName} applied to ${input.programName}.`],
    link: { label: "Review application", url: input.url },
  });
}

/** To the owner and admins: new applications arrived from the network. */
export function networkApplicationsEmail(input: {
  to: string;
  count: number;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `${input.count} new partner ${input.count === 1 ? "application" : "applications"} from the network`,
    lines: [
      "Partners applied to your listed programs. They share their email only after you approve and they agree.",
    ],
    link: { label: "Review applications", url: input.url },
  });
}

/** To a partner whose membership was approved. */
export function partnerApprovedEmail(input: {
  to: string;
  name: string;
  programName: string;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Welcome to ${input.programName}`,
    lines: [
      `Hi ${input.name}, you're in: ${input.programName} approved your partner account.`,
      "Sign in with this email to get your referral link and see your commissions.",
    ],
    link: { label: "Open your partner portal", url: input.url },
  });
}

/** To someone whose application to a program was not approved. */
export function partnerRejectedEmail(input: {
  to: string;
  name: string;
  programName: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Your application to ${input.programName}`,
    lines: [`Hi ${input.name}, ${input.programName} decided not to add you as a partner for now.`],
  });
}

/** To an approved partner when their program is archived or reaches its end date. */
export function programEndedEmail(input: {
  to: string;
  name: string;
  programName: string;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `${input.programName} has ended`,
    lines: [
      `Hi ${input.name}, the ${input.programName} partner program has ended, so your links and discount codes no longer work. Please stop sharing them.`,
      "Customers you already referred keep earning you commission under the program's terms, and what you have earned is still paid.",
    ],
    link: { label: "Open your partner portal", url: input.url },
  });
}

/** To a partner whose payout was marked paid. */
export function payoutPaidEmail(input: {
  to: string;
  name: string;
  amount: string;
  programName: string;
  reference: string | null;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Payout sent: ${input.amount}`,
    lines: [
      `Hi ${input.name}, your payout of ${input.amount} for ${input.programName} was marked as paid.`,
      ...(input.reference ? [`Reference: ${input.reference}`] : []),
    ],
    link: { label: "See your payouts", url: input.url },
  });
}
