import { escapeHtml } from "./brand";
import type { EmailMessage } from "./mailer";

/** Sign-in email for better-auth's magic link plugin. Keep the expiry in sync with the plugin. */
export function magicLinkEmail(input: {
  to: string;
  url: string;
  expiresInMinutes: number;
  /** The company running this instance, once the owner has named it. */
  brandName?: string;
}): EmailMessage {
  const url = escapeHtml(input.url);
  const brandName = input.brandName?.trim();
  return {
    to: input.to,
    subject: brandName ? `Sign in to ${brandName}` : "Your sign-in link",
    text: [
      brandName
        ? `Use the link below to sign in to ${brandName}.`
        : "Use the link below to sign in.",
      `It works once and expires in ${input.expiresInMinutes} minutes.`,
      "",
      input.url,
      "",
      "If you did not request this, you can ignore this email.",
    ].join("\n"),
    html: [
      `<p>Use the button below to sign in${brandName ? ` to ${escapeHtml(brandName)}` : ""}. It works once and expires in ${input.expiresInMinutes} minutes.</p>`,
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
  referralLink?: string | null;
  promotionCode?: string | null;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Welcome to ${input.programName}`,
    lines: [
      `Hi ${input.name}, you're in: ${input.programName} approved your partner account.`,
      ...(input.referralLink ? [`Your referral link: ${input.referralLink}`] : []),
      ...(input.promotionCode ? [`Discount code for your audience: ${input.promotionCode}`] : []),
      "Sign in with this email to see your clicks, commissions and payouts.",
    ],
    link: { label: "Open your partner portal", url: input.url },
  });
}

/** To someone whose application to a program was not approved. */
export function partnerRejectedEmail(input: {
  to: string;
  name: string;
  programName: string;
  reason?: string | null;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Your application to ${input.programName}`,
    lines: [
      `Hi ${input.name}, ${input.programName} decided not to add you as a partner for now.`,
      ...(input.reason ? [`Their note: ${input.reason}`] : []),
    ],
  });
}

/** An invitation from the owner to apply. */
export function partnerInvitedEmail(input: {
  to: string;
  name: string | null;
  businessName: string;
  programName: string;
  url: string;
}): EmailMessage {
  const from = input.businessName || input.programName;
  return simpleEmail({
    to: input.to,
    subject: `${from} invited you to its partner program`,
    lines: [
      `Hi${input.name ? ` ${input.name}` : ""}, ${from} would like you to join the ${input.programName} partner program and earn commission on the customers you refer.`,
      "See the terms and apply here. You got this email because they added your address.",
    ],
    link: { label: "See the program", url: input.url },
  });
}

/** A new customer paid through the partner. */
const longDate = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(date);

export function commissionEarnedEmail(input: {
  to: string;
  name: string;
  programName: string;
  amount: string;
  /** "now", "soon" (no hold, approved at the next sweep), or the day the hold ends. */
  payable: "now" | "soon" | { on: Date };
  /** The payout it lands in, when the owner pays on a fixed day. */
  paidOn?: Date | null;
  /** The partner has not said how to be paid yet. */
  needsPayoutMethod?: boolean;
  url: string;
  payoutMethodUrl?: string;
}): EmailMessage {
  const payable =
    input.payable === "now"
      ? "It is already payable."
      : input.payable === "soon"
        ? "It becomes payable shortly."
        : `It becomes payable on ${new Intl.DateTimeFormat("en-US", {
            dateStyle: "long",
            timeZone: "UTC",
          }).format(input.payable.on)}, after the program's hold period.`;
  return simpleEmail({
    to: input.to,
    subject: `You earned ${input.amount} from ${input.programName}`,
    lines: [
      `Hi ${input.name}, a new customer you referred to ${input.programName} just paid. You earned ${input.amount}.`,
      payable,
      ...(input.paidOn ? [`It is expected in the payout on ${longDate(input.paidOn)}.`] : []),
      ...(input.needsPayoutMethod
        ? [
            `Tell ${input.programName} how to pay you before then: ${input.payoutMethodUrl ?? input.url}`,
          ]
        : []),
    ],
    link: { label: "See your commissions", url: input.url },
  });
}

export function commissionsApprovedEmail(input: {
  to: string;
  name: string;
  programName: string;
  count: number;
  balance: string;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Commissions approved: ${input.balance} payable`,
    lines: [
      `Hi ${input.name}, ${input.count === 1 ? "a commission" : `${input.count} commissions`} from ${input.programName} passed the hold period. Your payable balance is now ${input.balance}.`,
    ],
    link: { label: "See when you get paid", url: input.url },
  });
}

export function payoutFailedEmail(input: {
  to: string;
  name: string;
  amount: string;
  programName: string;
  error: string | null;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Your payout of ${input.amount} did not go through`,
    lines: [
      `Hi ${input.name}, ${input.programName} could not complete your payout of ${input.amount}. The money stays in your balance.`,
      ...(input.error ? [`Reason: ${input.error}`] : []),
      "Please check your payout method.",
    ],
    link: { label: "Check your payout method", url: input.url },
  });
}

export function payoutMethodNeededEmail(input: {
  to: string;
  name: string;
  programName: string;
  amount: string;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Add a payout method to receive ${input.amount}`,
    lines: [
      `Hi ${input.name}, ${input.programName} is ready to pay you ${input.amount}, but has no payout method for you yet. Add one and you are included in the next payout.`,
    ],
    link: { label: "Add a payout method", url: input.url },
  });
}

/** To the owner and admins when the scheduled batch is ready. */
export function payoutBatchReadyEmail(input: {
  to: string;
  payouts: number;
  url: string;
}): EmailMessage {
  return simpleEmail({
    to: input.to,
    subject: `Payout batch ready: ${input.payouts} ${input.payouts === 1 ? "partner" : "partners"}`,
    lines: [
      "Your scheduled payout batch is ready. Download the CSV, pay each partner, then mark them paid.",
    ],
    link: { label: "Open payouts", url: input.url },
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
