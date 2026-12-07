import type { EmailMessage } from "./mailer";
import {
  button,
  callout,
  eyebrow,
  fallbackLink,
  finePrint,
  highlight,
  paragraph,
  preheader,
  quote,
  rows,
  steps,
  title,
  type Row,
} from "./email-ui";

/*
 * Transactional emails. `html` is the inside of the card: brandEmail() (./brand) puts it in
 * the shell from ./email-ui (the company's logo and name, the footer) before it is sent.
 */

const longDate = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(date);

function message(
  to: string,
  subject: string,
  html: string[],
  text: (string | false | null | undefined)[],
): EmailMessage {
  return {
    to,
    subject,
    html: html.filter(Boolean).join("\n"),
    text: text.filter((l): l is string => typeof l === "string").join("\n"),
  };
}

/** Plain-text version of label/value rows. */
const textRows = (items: Row[]) => items.map((r) => `${r.label}: ${r.value}`);

/** Sign-in email for better-auth's magic link plugin. Keep the expiry in sync with the plugin. */
export function magicLinkEmail(input: {
  to: string;
  url: string;
  expiresInMinutes: number;
  /** The company running this instance, once the owner has named it. */
  brandName?: string;
}): EmailMessage {
  const brandName = input.brandName?.trim();
  const expiry = `It works once and expires in ${input.expiresInMinutes} minutes.`;
  return message(
    input.to,
    brandName ? `Sign in to ${brandName}` : "Your sign-in link",
    [
      preheader(`Your sign-in link. ${expiry}`),
      eyebrow("Sign in"),
      title(brandName ? `Sign in to ${brandName}.` : "Your sign-in link."),
      paragraph(`Tap the button to sign in. ${expiry}`),
      button("Sign in", input.url),
      fallbackLink(input.url),
      finePrint(
        "Didn’t ask for this? You can ignore this email — nobody can sign in without the link.",
      ),
    ],
    [
      brandName ? `Sign in to ${brandName}` : "Your sign-in link",
      "",
      `Use the link below to sign in. ${expiry}`,
      "",
      input.url,
      "",
      "If you did not request this, you can ignore this email.",
    ],
  );
}

/** To the owner and admins: someone applied through the join page. */
export function partnerAppliedEmail(input: {
  to: string;
  partnerName: string;
  programName: string;
  url: string;
}): EmailMessage {
  return message(
    input.to,
    `New partner application: ${input.partnerName}`,
    [
      preheader(`${input.partnerName} applied to ${input.programName}.`),
      eyebrow("New application", "sun"),
      title(`${input.partnerName} wants to join.`),
      paragraph(
        `${input.partnerName} applied to ${input.programName}. Approve them and they get their referral link right away.`,
      ),
      button("Review application", input.url),
    ],
    [
      `${input.partnerName} applied to ${input.programName}.`,
      "",
      `Review application: ${input.url}`,
    ],
  );
}

/** To the owner and admins: new applications arrived from the network. */
export function networkApplicationsEmail(input: {
  to: string;
  count: number;
  url: string;
}): EmailMessage {
  const n = input.count === 1 ? "application" : "applications";
  return message(
    input.to,
    `${input.count} new partner ${n} from the network`,
    [
      preheader(`${input.count} new partner ${n} from the network.`),
      eyebrow("From the network", "sun"),
      title(`${input.count} new ${n}.`),
      paragraph("Partners found your listed programs and applied."),
      callout("They share their email only after you approve and they agree.", "info"),
      button(input.count === 1 ? "Review application" : "Review applications", input.url),
    ],
    [
      `${input.count} new partner ${n} from the network.`,
      "Partners applied to your listed programs. They share their email only after you approve and they agree.",
      "",
      `Review applications: ${input.url}`,
    ],
  );
}

/** To a partner whose membership was approved. */
export function partnerApprovedEmail(input: {
  to: string;
  name: string;
  programName: string;
  url: string;
  referralLink?: string | null;
  shortLink?: string | null;
  promotionCode?: string | null;
}): EmailMessage {
  const details: Row[] = [
    ...(input.referralLink
      ? [
          {
            label: "Your referral link",
            value: input.referralLink,
            kind: "link" as const,
            href: input.referralLink,
          },
        ]
      : []),
    ...(input.shortLink
      ? [
          {
            label: "Short link",
            value: input.shortLink,
            kind: "link" as const,
            href: input.shortLink,
          },
        ]
      : []),
    ...(input.promotionCode
      ? [{ label: "Code for your audience", value: input.promotionCode, kind: "code" as const }]
      : []),
  ];
  return message(
    input.to,
    `Welcome to ${input.programName}`,
    [
      preheader(`You're in. ${input.programName} approved your partner account.`),
      eyebrow("You’re in", "success"),
      title(`Welcome to ${input.programName}.`),
      paragraph(
        `Hi ${input.name}, ${input.programName} approved your partner account. Here’s what to share:`,
      ),
      rows(details),
      paragraph("Sign in with this email to see your clicks, commissions and payouts.", {
        muted: true,
        size: 15,
      }),
      button("Open your partner portal", input.url),
    ],
    [
      `Hi ${input.name}, you're in: ${input.programName} approved your partner account.`,
      ...textRows(details),
      "Sign in with this email to see your clicks, commissions and payouts.",
      "",
      `Open your partner portal: ${input.url}`,
    ],
  );
}

/** To someone whose application to a program was not approved. */
export function partnerRejectedEmail(input: {
  to: string;
  name: string;
  programName: string;
  reason?: string | null;
}): EmailMessage {
  return message(
    input.to,
    `Your application to ${input.programName}`,
    [
      preheader(`An update on your application to ${input.programName}.`),
      eyebrow("Application update"),
      title("Not this time."),
      paragraph(
        `Hi ${input.name}, ${input.programName} decided not to add you as a partner for now.`,
      ),
      input.reason ? quote(input.reason, `A note from ${input.programName}`) : "",
    ],
    [
      `Hi ${input.name}, ${input.programName} decided not to add you as a partner for now.`,
      input.reason ? `Their note: ${input.reason}` : null,
    ],
  );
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
  const hi = `Hi${input.name ? ` ${input.name}` : ""}`;
  return message(
    input.to,
    `${from} invited you to its partner program`,
    [
      preheader(`Earn commission on the customers you refer to ${from}.`),
      eyebrow("Invitation", "sun"),
      title(`${from} invited you.`),
      paragraph(
        `${hi}, ${from} would like you to join the ${input.programName} partner program and earn commission on the customers you refer.`,
      ),
      button("See the program", input.url),
      finePrint(
        "You got this email because they added your address. If it isn’t for you, you can ignore it.",
      ),
    ],
    [
      `${hi}, ${from} would like you to join the ${input.programName} partner program and earn commission on the customers you refer.`,
      "See the terms and apply here. You got this email because they added your address.",
      "",
      `See the program: ${input.url}`,
    ],
  );
}

/** A new customer paid through the partner. */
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
      ? "Now"
      : input.payable === "soon"
        ? "Shortly"
        : longDate(input.payable.on);
  const payableText =
    input.payable === "now"
      ? "It is already payable."
      : input.payable === "soon"
        ? "It becomes payable shortly."
        : `It becomes payable on ${longDate(input.payable.on)}, after the program's hold period.`;
  const details: Row[] = [
    {
      label: typeof input.payable === "object" ? "Payable after the hold" : "Payable",
      value: payable,
    },
    ...(input.paidOn ? [{ label: "Expected payout", value: longDate(input.paidOn) }] : []),
  ];
  const methodUrl = input.payoutMethodUrl ?? input.url;
  return message(
    input.to,
    `You earned ${input.amount} from ${input.programName}`,
    [
      preheader(`A customer you referred to ${input.programName} just paid.`),
      eyebrow("Commission earned", "success"),
      highlight({
        label: "You earned",
        value: input.amount,
        note: `from a new ${input.programName} customer`,
      }),
      paragraph(`Hi ${input.name}, a new customer you referred to ${input.programName} just paid.`),
      rows(details),
      input.needsPayoutMethod
        ? callout(`Tell ${input.programName} how to pay you before then.`, "warn", {
            label: "Add a payout method",
            url: methodUrl,
          })
        : "",
      button("See your commissions", input.url),
    ],
    [
      `Hi ${input.name}, a new customer you referred to ${input.programName} just paid. You earned ${input.amount}.`,
      payableText,
      input.paidOn ? `It is expected in the payout on ${longDate(input.paidOn)}.` : null,
      input.needsPayoutMethod
        ? `Tell ${input.programName} how to pay you before then: ${methodUrl}`
        : null,
      "",
      `See your commissions: ${input.url}`,
    ],
  );
}

export function commissionsApprovedEmail(input: {
  to: string;
  name: string;
  programName: string;
  count: number;
  balance: string;
  url: string;
}): EmailMessage {
  const what = input.count === 1 ? "A commission" : `${input.count} commissions`;
  return message(
    input.to,
    `Commissions approved: ${input.balance} payable`,
    [
      preheader(`${what} from ${input.programName} passed the hold period.`),
      eyebrow("Now payable", "success"),
      highlight({
        label: "Payable balance",
        value: input.balance,
        note: `${what} cleared the hold`,
      }),
      paragraph(
        `Hi ${input.name}, ${what.toLowerCase()} from ${input.programName} passed the hold period, so your payable balance is now ${input.balance}.`,
      ),
      button("See when you get paid", input.url),
    ],
    [
      `Hi ${input.name}, ${what.toLowerCase()} from ${input.programName} passed the hold period. Your payable balance is now ${input.balance}.`,
      "",
      `See when you get paid: ${input.url}`,
    ],
  );
}

export function payoutFailedEmail(input: {
  to: string;
  name: string;
  amount: string;
  programName: string;
  error: string | null;
  url: string;
}): EmailMessage {
  return message(
    input.to,
    `Your payout of ${input.amount} did not go through`,
    [
      preheader(`The money stays in your balance. Please check your payout method.`),
      eyebrow("Payout failed", "danger"),
      title("Your payout didn’t go through."),
      paragraph(
        `Hi ${input.name}, ${input.programName} could not complete your payout of ${input.amount}. The money stays in your balance.`,
      ),
      input.error ? callout(`Reason: ${input.error}`, "danger") : "",
      paragraph("Check your payout method and you’ll be included in the next payout.", {
        muted: true,
        size: 15,
      }),
      button("Check your payout method", input.url),
    ],
    [
      `Hi ${input.name}, ${input.programName} could not complete your payout of ${input.amount}. The money stays in your balance.`,
      input.error ? `Reason: ${input.error}` : null,
      "Please check your payout method.",
      "",
      `Check your payout method: ${input.url}`,
    ],
  );
}

export function payoutMethodNeededEmail(input: {
  to: string;
  name: string;
  programName: string;
  amount: string;
  url: string;
}): EmailMessage {
  return message(
    input.to,
    `Add a payout method to receive ${input.amount}`,
    [
      preheader(`${input.programName} is ready to pay you ${input.amount}.`),
      eyebrow("Action needed", "sun"),
      highlight({
        label: "Ready to pay you",
        value: input.amount,
        note: `from ${input.programName}`,
      }),
      paragraph(
        `Hi ${input.name}, ${input.programName} is ready to pay you, but has no payout method for you yet. Add one and you’re included in the next payout.`,
      ),
      button("Add a payout method", input.url),
    ],
    [
      `Hi ${input.name}, ${input.programName} is ready to pay you ${input.amount}, but has no payout method for you yet. Add one and you are included in the next payout.`,
      "",
      `Add a payout method: ${input.url}`,
    ],
  );
}

/** To the owner and admins when the scheduled batch is ready. */
export function payoutBatchReadyEmail(input: {
  to: string;
  payouts: number;
  url: string;
}): EmailMessage {
  const who = `${input.payouts} ${input.payouts === 1 ? "partner" : "partners"}`;
  return message(
    input.to,
    `Payout batch ready: ${who}`,
    [
      preheader(`Your scheduled payout batch is ready for ${who}.`),
      eyebrow("Payouts"),
      title(`Batch ready: ${who}.`),
      paragraph("Your scheduled payout batch is ready. Three steps:"),
      steps([
        "Download the CSV.",
        "Pay each partner.",
        "Mark them paid — partners get a confirmation email.",
      ]),
      button("Open payouts", input.url),
    ],
    [
      `Payout batch ready: ${who}.`,
      "Your scheduled payout batch is ready. Download the CSV, pay each partner, then mark them paid.",
      "",
      `Open payouts: ${input.url}`,
    ],
  );
}

/** To an approved partner when their program is archived or reaches its end date. */
export function programEndedEmail(input: {
  to: string;
  name: string;
  programName: string;
  url: string;
}): EmailMessage {
  return message(
    input.to,
    `${input.programName} has ended`,
    [
      preheader(`Your links and discount codes no longer work. What you earned is still paid.`),
      eyebrow("Program ended"),
      title(`${input.programName} has ended.`),
      paragraph(`Hi ${input.name}, the ${input.programName} partner program has ended.`),
      callout("Your links and discount codes no longer work. Please stop sharing them.", "warn"),
      paragraph(
        "Customers you already referred keep earning you commission under the program’s terms, and what you have earned is still paid.",
        {
          muted: true,
          size: 15,
        },
      ),
      button("Open your partner portal", input.url),
    ],
    [
      `Hi ${input.name}, the ${input.programName} partner program has ended, so your links and discount codes no longer work. Please stop sharing them.`,
      "Customers you already referred keep earning you commission under the program's terms, and what you have earned is still paid.",
      "",
      `Open your partner portal: ${input.url}`,
    ],
  );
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
  return message(
    input.to,
    `Payout sent: ${input.amount}`,
    [
      preheader(`${input.programName} marked your payout of ${input.amount} as paid.`),
      eyebrow("Payout sent", "success"),
      highlight({ label: "Paid to you", value: input.amount, note: `by ${input.programName}` }),
      paragraph(`Hi ${input.name}, your payout for ${input.programName} was marked as paid.`),
      input.reference ? rows([{ label: "Reference", value: input.reference, kind: "mono" }]) : "",
      button("See your payouts", input.url),
    ],
    [
      `Hi ${input.name}, your payout of ${input.amount} for ${input.programName} was marked as paid.`,
      input.reference ? `Reference: ${input.reference}` : null,
      "",
      `See your payouts: ${input.url}`,
    ],
  );
}
