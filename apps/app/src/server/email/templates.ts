import type { Locale } from "../../i18n/messages";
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
 * Transactional emails, in the recipient's language (English or Chinese). `html` is the inside
 * of the card: brandEmail() (./brand) puts it in the shell from ./email-ui (the company's logo
 * and name, the footer) before it is sent.
 */

const DATE_FORMATS: Record<Locale, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }),
  zh: new Intl.DateTimeFormat("zh-CN", { dateStyle: "long", timeZone: "UTC" }),
};

export const longDate = (date: Date, locale: Locale = "en") => DATE_FORMATS[locale].format(date);

function message(
  locale: Locale,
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
    locale,
  };
}

/** Plain-text version of label/value rows. */
const textRows = (items: Row[], locale: Locale) =>
  items.map((r) => `${r.label}${locale === "zh" ? "：" : ": "}${r.value}`);

/** Sign-in email for better-auth's magic link plugin. Keep the expiry in sync with the plugin. */
export function magicLinkEmail(input: {
  to: string;
  url: string;
  expiresInMinutes: number;
  /** The company running this instance, once the owner has named it. */
  brandName?: string;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  const brandName = input.brandName?.trim();
  if (locale === "zh") {
    const expiry = `链接只能使用一次，${input.expiresInMinutes} 分钟内有效。`;
    const subject = brandName ? `登录 ${brandName}` : "你的登录链接";
    return message(
      locale,
      input.to,
      subject,
      [
        preheader(`你的登录链接。${expiry}`),
        eyebrow("登录"),
        title(brandName ? `登录 ${brandName}。` : "你的登录链接。"),
        paragraph(`点击下面的按钮即可登录。${expiry}`),
        button("登录", input.url),
        fallbackLink(input.url, "按钮打不开？把这个链接复制到浏览器里打开："),
        finePrint("不是你本人操作？忽略这封邮件即可，没有这个链接谁也登录不了。"),
      ],
      [
        subject,
        "",
        `打开下面的链接即可登录。${expiry}`,
        "",
        input.url,
        "",
        "不是你本人操作？忽略这封邮件即可。",
      ],
    );
  }
  const expiry = `It works once and expires in ${input.expiresInMinutes} minutes.`;
  return message(
    locale,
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

/** To the owner and admins: someone applied through the join page and finished their profile. */
export function partnerAppliedEmail(input: {
  to: string;
  partnerName: string;
  programName: string;
  url: string;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    return message(
      locale,
      input.to,
      `新的推广者申请：${input.partnerName}`,
      [
        preheader(`${input.partnerName} 申请加入 ${input.programName}。`),
        eyebrow("新申请", "sun"),
        title(`${input.partnerName} 想加入。`),
        paragraph(
          `${input.partnerName} 申请加入 ${input.programName}，资料已填写完整。通过后对方会立刻拿到推广链接。`,
        ),
        button("审核申请", input.url),
      ],
      [`${input.partnerName} 申请加入 ${input.programName}。`, "", `审核申请：${input.url}`],
    );
  }
  return message(
    locale,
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
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    return message(
      locale,
      input.to,
      `来自网络目录的 ${input.count} 份新推广者申请`,
      [
        preheader(`来自网络目录的 ${input.count} 份新推广者申请。`),
        eyebrow("来自网络目录", "sun"),
        title(`${input.count} 份新申请。`),
        paragraph("推广者在目录里找到了你公开的推广计划并提交了申请。"),
        callout("你通过申请、对方同意后，才会共享邮箱。", "info"),
        button("审核申请", input.url),
      ],
      [
        `来自网络目录的 ${input.count} 份新推广者申请。你通过申请、对方同意后，才会共享邮箱。`,
        "",
        `审核申请：${input.url}`,
      ],
    );
  }
  const n = input.count === 1 ? "application" : "applications";
  return message(
    locale,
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
  /** The partner's own code, to type into the app when the program sells in an app. */
  referralCode?: string | null;
  /** The program's terms in a few words, e.g. "20% · 12 months". */
  terms?: string | null;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  const zh = locale === "zh";
  const details: Row[] = [
    ...(input.terms ? [{ label: zh ? "佣金" : "Commission", value: input.terms }] : []),
    ...(input.shortLink
      ? [
          {
            label: zh ? "推广链接（推荐用这个）" : "Your link (use this one)",
            value: input.shortLink,
            kind: "link" as const,
            href: input.shortLink,
          },
        ]
      : []),
    ...(input.referralLink
      ? [
          {
            label: input.shortLink
              ? zh
                ? "网页链接"
                : "Website link"
              : zh
                ? "你的推广链接"
                : "Your referral link",
            value: input.referralLink,
            kind: "link" as const,
            href: input.referralLink,
          },
        ]
      : []),
    ...(input.promotionCode
      ? [
          {
            label: zh ? "粉丝专属优惠码" : "Code for your audience",
            value: input.promotionCode,
            kind: "code" as const,
          },
        ]
      : input.referralCode
        ? [
            {
              label: zh ? "你的推荐码" : "Your referral code",
              value: input.referralCode,
              kind: "code" as const,
            },
          ]
        : []),
  ];
  if (zh) {
    return message(
      locale,
      input.to,
      `欢迎加入 ${input.programName}`,
      [
        preheader(`你已通过审核，${input.programName} 批准了你的推广者账号。`),
        eyebrow("审核通过", "success"),
        title(`欢迎加入 ${input.programName}。`),
        paragraph(
          `${input.name}，你好！${input.programName} 已通过你的申请。下面这些可以直接分享：`,
        ),
        rows(details),
        paragraph(
          "下一步：发一条带链接的内容，第一位粉丝付款后你会收到邮件。用这个邮箱登录即可随时查看点击、佣金和打款。",
          {
            muted: true,
            size: 15,
          },
        ),
        button("打开推广者门户", input.url),
      ],
      [
        `${input.name}，你好！${input.programName} 已通过你的申请。`,
        ...textRows(details, locale),
        "用这个邮箱登录即可查看点击、佣金和打款。",
        "",
        `打开推广者门户：${input.url}`,
      ],
    );
  }
  return message(
    locale,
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
      paragraph(
        "Next: post something with your link. You get an email when your first customer pays. Sign in with this email to see your clicks, commissions and payouts.",
        { muted: true, size: 15 },
      ),
      button("Open your partner portal", input.url),
    ],
    [
      `Hi ${input.name}, you're in: ${input.programName} approved your partner account.`,
      ...textRows(details, locale),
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
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    return message(
      locale,
      input.to,
      `你对 ${input.programName} 的申请结果`,
      [
        preheader(`${input.programName} 的申请有了结果。`),
        eyebrow("申请结果"),
        title("这次没有通过。"),
        paragraph(`${input.name}，你好。${input.programName} 暂时没有通过你的推广者申请。`),
        input.reason ? quote(input.reason, `${input.programName} 的说明`) : "",
      ],
      [
        `${input.name}，你好。${input.programName} 暂时没有通过你的推广者申请。`,
        input.reason ? `说明：${input.reason}` : null,
      ],
    );
  }
  return message(
    locale,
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
  /** The program's terms in a few words, e.g. "20% · 12 months". */
  terms?: string | null;
  /** What the audience gets, e.g. "10% off the first month". */
  discount?: string | null;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  const from = input.businessName || input.programName;
  const zh = locale === "zh";
  const details: Row[] = [
    ...(input.terms ? [{ label: zh ? "佣金" : "Commission", value: input.terms }] : []),
    ...(input.discount
      ? [{ label: zh ? "粉丝优惠" : "Your audience gets", value: input.discount }]
      : []),
  ];
  if (zh) {
    const hi = input.name ? `${input.name}，你好！` : "你好！";
    return message(
      locale,
      input.to,
      `${from} 邀请你加入推广计划`,
      [
        preheader(`把 ${from} 推荐给你的受众，按成交拿佣金。`),
        eyebrow("邀请", "sun"),
        title(`${from} 邀请你。`),
        paragraph(
          `${hi}${from} 邀请你加入「${input.programName}」推广计划，推荐来的客户付款后你就能拿佣金。`,
        ),
        details.length > 0 ? rows(details) : "",
        button("查看计划并申请", input.url),
        finePrint("你收到这封邮件，是因为对方添加了你的邮箱。如果与你无关，忽略即可。"),
      ],
      [
        `${hi}${from} 邀请你加入「${input.programName}」推广计划，推荐来的客户付款后你就能拿佣金。`,
        ...textRows(details, locale),
        "",
        `查看计划并申请：${input.url}`,
      ],
    );
  }
  const hi = `Hi${input.name ? ` ${input.name}` : ""}`;
  return message(
    locale,
    input.to,
    `${from} invited you to its partner program`,
    [
      preheader(`Earn commission on the customers you refer to ${from}.`),
      eyebrow("Invitation", "sun"),
      title(`${from} invited you.`),
      paragraph(
        `${hi}, ${from} would like you to join the ${input.programName} partner program and earn commission on the customers you refer.`,
      ),
      details.length > 0 ? rows(details) : "",
      button("See the program", input.url),
      finePrint(
        "You got this email because they added your address. If it isn’t for you, you can ignore it.",
      ),
    ],
    [
      `${hi}, ${from} would like you to join the ${input.programName} partner program and earn commission on the customers you refer.`,
      ...textRows(details, locale),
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
  /** The payout it lands in, when the owner pays on a fixed day and the minimum is reached. */
  paidOn?: Date | null;
  /** The minimum payout not reached yet, e.g. "$100.00": no payout date can be promised. */
  belowMinimum?: string | null;
  /** The partner has not said how to be paid yet. */
  needsPayoutMethod?: boolean;
  url: string;
  payoutMethodUrl?: string;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  const methodUrl = input.payoutMethodUrl ?? input.url;
  const paidOn = input.belowMinimum ? null : input.paidOn;
  if (locale === "zh") {
    const payable =
      input.payable === "now"
        ? "现在"
        : input.payable === "soon"
          ? "很快"
          : longDate(input.payable.on, locale);
    const details: Row[] = [
      {
        label: typeof input.payable === "object" ? "冻结期结束后可结算" : "可结算",
        value: payable,
      },
      ...(paidOn ? [{ label: "预计打款日", value: longDate(paidOn, locale) }] : []),
      ...(input.belowMinimum ? [{ label: "最低打款额", value: input.belowMinimum }] : []),
    ];
    return message(
      locale,
      input.to,
      `你从 ${input.programName} 赚到了 ${input.amount}`,
      [
        preheader(`你推荐给 ${input.programName} 的客户刚刚付款了。`),
        eyebrow("新佣金", "success"),
        highlight({
          label: "你赚到了",
          value: input.amount,
          note: `来自 ${input.programName} 的新客户`,
        }),
        paragraph(`${input.name}，你好！你推荐给 ${input.programName} 的一位新客户刚刚付款了。`),
        rows(details),
        input.belowMinimum
          ? paragraph(`可结算余额达到 ${input.belowMinimum} 后会在下一次打款中付给你。`, {
              muted: true,
              size: 15,
            })
          : "",
        input.needsPayoutMethod
          ? callout(`请在打款前告诉 ${input.programName} 怎么给你打款。`, "warn", {
              label: "填写收款方式",
              url: methodUrl,
            })
          : "",
        button("查看佣金", input.url),
      ],
      [
        `${input.name}，你好！你推荐给 ${input.programName} 的一位新客户刚刚付款了，你赚到了 ${input.amount}。`,
        ...textRows(details, locale),
        input.needsPayoutMethod ? `请在打款前填写收款方式：${methodUrl}` : null,
        "",
        `查看佣金：${input.url}`,
      ],
    );
  }
  const payable =
    input.payable === "now"
      ? "Now"
      : input.payable === "soon"
        ? "Shortly"
        : longDate(input.payable.on, locale);
  const payableText =
    input.payable === "now"
      ? "It is already payable."
      : input.payable === "soon"
        ? "It becomes payable shortly."
        : `It becomes payable on ${longDate(input.payable.on, locale)}, after the program's hold period.`;
  const details: Row[] = [
    {
      label: typeof input.payable === "object" ? "Payable after the hold" : "Payable",
      value: payable,
    },
    ...(paidOn ? [{ label: "Expected payout", value: longDate(paidOn, locale) }] : []),
    ...(input.belowMinimum ? [{ label: "Minimum payout", value: input.belowMinimum }] : []),
  ];
  return message(
    locale,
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
      input.belowMinimum
        ? paragraph(
            `You are paid in the next payout once your payable balance reaches ${input.belowMinimum}.`,
            { muted: true, size: 15 },
          )
        : "",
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
      paidOn ? `It is expected in the payout on ${longDate(paidOn, locale)}.` : null,
      input.belowMinimum
        ? `You are paid once your payable balance reaches ${input.belowMinimum}.`
        : null,
      input.needsPayoutMethod
        ? `Tell ${input.programName} how to pay you before then: ${methodUrl}`
        : null,
      "",
      `See your commissions: ${input.url}`,
    ],
  );
}

/** A referred customer was refunded or disputed: part or all of a commission was taken back. */
export function commissionReversedEmail(input: {
  to: string;
  name: string;
  programName: string;
  /** What was taken back, e.g. "$11.99". */
  amount: string;
  /** "refund" or "dispute". */
  reason: "refund" | "dispute";
  url: string;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    const why = input.reason === "dispute" ? "发起了拒付" : "申请了退款";
    return message(
      locale,
      input.to,
      `${input.programName}：一笔佣金因客户${input.reason === "dispute" ? "拒付" : "退款"}被扣回`,
      [
        preheader(`你推荐的一位客户${why}，对应的 ${input.amount} 佣金已扣回。`),
        eyebrow("佣金扣回", "danger"),
        highlight({ label: "扣回", value: `-${input.amount}`, note: `客户${why}` }),
        paragraph(
          `${input.name}，你好。你推荐给 ${input.programName} 的一位客户${why}，这笔付款对应的佣金已从你的余额中扣回。这是正常情况，冻结期就是为此设置的。`,
        ),
        button("查看佣金明细", input.url),
      ],
      [
        `${input.name}，你好。你推荐给 ${input.programName} 的一位客户${why}，对应的 ${input.amount} 佣金已扣回。`,
        "",
        `查看佣金明细：${input.url}`,
      ],
    );
  }
  const why = input.reason === "dispute" ? "disputed the payment" : "was refunded";
  return message(
    locale,
    input.to,
    `${input.programName}: a commission was reversed after a ${input.reason}`,
    [
      preheader(`A customer you referred ${why}, so ${input.amount} was taken back.`),
      eyebrow("Commission reversed", "danger"),
      highlight({ label: "Taken back", value: `-${input.amount}`, note: `the customer ${why}` }),
      paragraph(
        `Hi ${input.name}, a customer you referred to ${input.programName} ${why}, so the commission on that payment was taken back from your balance. This is what the hold period is for.`,
      ),
      button("See your commissions", input.url),
    ],
    [
      `Hi ${input.name}, a customer you referred to ${input.programName} ${why}, so ${input.amount} was taken back.`,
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
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    const what = input.count === 1 ? "1 笔佣金" : `${input.count} 笔佣金`;
    return message(
      locale,
      input.to,
      `佣金已确认：可结算 ${input.balance}`,
      [
        preheader(`${input.programName} 的 ${what}已过冻结期。`),
        eyebrow("可以结算了", "success"),
        highlight({ label: "可结算余额", value: input.balance, note: `${what}已过冻结期` }),
        paragraph(
          `${input.name}，你好！${input.programName} 的 ${what}已过冻结期，你现在的可结算余额是 ${input.balance}。`,
        ),
        button("查看什么时候打款", input.url),
      ],
      [
        `${input.name}，你好！${input.programName} 的 ${what}已过冻结期，可结算余额为 ${input.balance}。`,
        "",
        `查看什么时候打款：${input.url}`,
      ],
    );
  }
  const what = input.count === 1 ? "A commission" : `${input.count} commissions`;
  return message(
    locale,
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
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    return message(
      locale,
      input.to,
      `你的 ${input.amount} 打款没有成功`,
      [
        preheader("钱仍在你的余额里，请检查收款方式。"),
        eyebrow("打款失败", "danger"),
        title("这次打款没有成功。"),
        paragraph(
          `${input.name}，你好。${input.programName} 给你的 ${input.amount} 打款没有完成，钱仍在你的余额里。`,
        ),
        input.error ? callout(`原因：${input.error}`, "danger") : "",
        paragraph("检查一下收款方式，下次打款会再给你。", { muted: true, size: 15 }),
        button("检查收款方式", input.url),
      ],
      [
        `${input.name}，你好。${input.programName} 给你的 ${input.amount} 打款没有完成，钱仍在你的余额里。`,
        input.error ? `原因：${input.error}` : null,
        "请检查收款方式。",
        "",
        `检查收款方式：${input.url}`,
      ],
    );
  }
  return message(
    locale,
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
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    return message(
      locale,
      input.to,
      `填写收款方式，领取 ${input.amount}`,
      [
        preheader(`${input.programName} 准备给你打款 ${input.amount}。`),
        eyebrow("需要你操作", "sun"),
        highlight({ label: "待打款", value: input.amount, note: `来自 ${input.programName}` }),
        paragraph(
          `${input.name}，你好！${input.programName} 准备给你打款，但还不知道怎么付给你。填好收款方式，下次打款就会包含你。`,
        ),
        button("填写收款方式", input.url),
      ],
      [
        `${input.name}，你好！${input.programName} 准备给你打款 ${input.amount}，但你还没有填写收款方式。`,
        "",
        `填写收款方式：${input.url}`,
      ],
    );
  }
  return message(
    locale,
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
  /** Per-currency totals, already formatted for the recipient's locale. */
  totals?: string[];
  url: string;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    const who = `${input.payouts} 位推广者`;
    return message(
      locale,
      input.to,
      `打款批次已准备好：${who}`,
      [
        preheader(`本期打款批次已为 ${who}准备好。`),
        eyebrow("打款"),
        title(`批次已就绪：${who}。`),
        paragraph("本期打款批次已准备好，三步完成："),
        ...(input.totals?.length ? [paragraph(`本批次合计：${input.totals.join(" · ")}。`)] : []),
        steps([
          "打开打款页，按收款方式核对金额与账号。",
          "逐一给推广者转账。",
          "标记已付，推广者会收到确认邮件。",
        ]),
        button("打开打款页", input.url),
      ],
      [
        `打款批次已准备好：${who}。`,
        ...(input.totals?.length ? [`本批次合计：${input.totals.join(" · ")}。`] : []),
        "打开打款页，逐一转账后标记已付。",
        "",
        `打开打款页：${input.url}`,
      ],
    );
  }
  const who = `${input.payouts} ${input.payouts === 1 ? "partner" : "partners"}`;
  return message(
    locale,
    input.to,
    `Payout batch ready: ${who}`,
    [
      preheader(`Your scheduled payout batch is ready for ${who}.`),
      eyebrow("Payouts"),
      title(`Batch ready: ${who}.`),
      paragraph("Your scheduled payout batch is ready. Three steps:"),
      ...(input.totals?.length ? [paragraph(`Batch total: ${input.totals.join(" · ")}.`)] : []),
      steps([
        "Open Payouts and check each amount and account, grouped by payout method.",
        "Pay each partner.",
        "Mark them paid — partners get a confirmation email.",
      ]),
      button("Open payouts", input.url),
    ],
    [
      `Payout batch ready: ${who}.`,
      ...(input.totals?.length ? [`Batch total: ${input.totals.join(" · ")}.`] : []),
      "Your scheduled payout batch is ready. Pay each partner, then mark them paid.",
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
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    return message(
      locale,
      input.to,
      `${input.programName} 已结束`,
      [
        preheader("你的链接和优惠码已失效，已赚到的佣金照常支付。"),
        eyebrow("计划已结束"),
        title(`${input.programName} 已结束。`),
        paragraph(`${input.name}，你好。${input.programName} 推广计划已经结束。`),
        callout("你的链接和优惠码已经失效，请停止分享。", "warn"),
        paragraph("已经推荐来的客户仍按计划条款给你计佣，已赚到的佣金照常支付。", {
          muted: true,
          size: 15,
        }),
        button("打开推广者门户", input.url),
      ],
      [
        `${input.name}，你好。${input.programName} 推广计划已经结束，你的链接和优惠码已失效，请停止分享。`,
        "已经推荐来的客户仍按条款计佣，已赚到的佣金照常支付。",
        "",
        `打开推广者门户：${input.url}`,
      ],
    );
  }
  return message(
    locale,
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
  /** How it was paid, e.g. "Alipay (CNY) · 138****0000". */
  method?: string | null;
  url: string;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  const zh = locale === "zh";
  const details: Row[] = [
    ...(input.method ? [{ label: zh ? "收款方式" : "Paid to", value: input.method }] : []),
    ...(input.reference
      ? [{ label: zh ? "付款凭证号" : "Reference", value: input.reference, kind: "mono" as const }]
      : []),
  ];
  if (zh) {
    return message(
      locale,
      input.to,
      `已打款：${input.amount}`,
      [
        preheader(`${input.programName} 已把你的 ${input.amount} 打款标记为已付。`),
        eyebrow("已打款", "success"),
        highlight({ label: "已付给你", value: input.amount, note: `来自 ${input.programName}` }),
        paragraph(`${input.name}，你好！${input.programName} 已给你打款并标记为已付。`),
        details.length > 0 ? rows(details) : "",
        button("查看打款记录与结算单", input.url),
      ],
      [
        `${input.name}，你好！${input.programName} 给你的 ${input.amount} 打款已标记为已付。`,
        ...textRows(details, locale),
        "",
        `查看打款记录：${input.url}`,
      ],
    );
  }
  return message(
    locale,
    input.to,
    `Payout sent: ${input.amount}`,
    [
      preheader(`${input.programName} marked your payout of ${input.amount} as paid.`),
      eyebrow("Payout sent", "success"),
      highlight({ label: "Paid to you", value: input.amount, note: `by ${input.programName}` }),
      paragraph(`Hi ${input.name}, your payout for ${input.programName} was marked as paid.`),
      details.length > 0 ? rows(details) : "",
      button("See your payouts", input.url),
    ],
    [
      `Hi ${input.name}, your payout of ${input.amount} for ${input.programName} was marked as paid.`,
      ...textRows(details, locale),
      "",
      `See your payouts: ${input.url}`,
    ],
  );
}
