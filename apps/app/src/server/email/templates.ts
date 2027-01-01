import type { Locale } from "../../i18n/messages";
import type { PromotionPlace } from "../services/start-emails";
import type { EmailMessage } from "./mailer";
import {
  button,
  callout,
  copyText,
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
  items.flatMap((r) => [
    `${r.label}${locale === "zh" ? "：" : ": "}${r.value}`,
    ...(r.hint ? [r.hint] : []),
  ]);

/** Where people enter a partner's code, and what it does there. */
function codeHint(
  input: { atCheckout: boolean; discountPercent: number | null; inApp: boolean },
  zh: boolean,
): string {
  const off = input.discountPercent;
  if (!input.atCheckout) {
    return zh
      ? "粉丝在 App 里输入，成交就算你的，不需要点链接。"
      : "People enter it in the app and the sale counts for you, no link needed.";
  }
  if (zh) {
    const discount = off ? `可享 ${off}% 折扣` : "可享折扣";
    return input.inApp
      ? `粉丝在网站结账时输入${discount}，在 App 里也能输入，成交都算你的，不需要点链接。`
      : `粉丝结账时输入${discount}，成交就算你的，不需要点链接。`;
  }
  const discount = off ? `${off}% off` : "a discount";
  return input.inApp
    ? `People enter it at checkout on the website for ${discount}, or in the app. Either way the sale counts for you, no link needed.`
    : `People enter it at checkout for ${discount} and the sale counts for you, no link needed.`;
}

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
        title(brandName ? `登录 ${brandName}` : "你的登录链接"),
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
        eyebrow("新申请", "pending"),
        title(`${input.partnerName} 想加入`),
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
      eyebrow("New application", "pending"),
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

/** What a partner shares: their link and codes, as `startingKit` reads them. */
export type StartingKit = {
  referralLink?: string | null;
  shortLink?: string | null;
  /** The code people enter at checkout for the discount. */
  promotionCode?: string | null;
  /** The program's discount, for `promotionCode`. */
  discountPercent?: number | null;
  /** The partner's own code, to type into the app; null when nothing is sold in an app. */
  referralCode?: string | null;
};

const linkRow = (link: string | null | undefined, zh: boolean): Row[] =>
  link ? [{ label: zh ? "你的推广链接" : "Your link", value: link, kind: "link", href: link }] : [];

/** The partner's link and codes, each with how it is used. */
function kitRows(input: StartingKit, zh: boolean): Row[] {
  const link = input.shortLink ?? input.referralLink;
  // Normally one code does both. An owner can also give a partner a code they already had at the
  // payment provider: then each is listed with its own use.
  const { promotionCode = null, referralCode = null } = input;
  const oneCode =
    promotionCode !== null && promotionCode.toLowerCase() === referralCode?.toLowerCase();
  const code = (
    value: string,
    use: { atCheckout: boolean; inApp: boolean },
    label: string,
  ): Row => ({
    label,
    value,
    kind: "code",
    hint: codeHint({ ...use, discountPercent: input.discountPercent ?? null }, zh),
  });
  const ownCode = zh ? "你的推荐码" : "Your referral code";
  return [
    ...linkRow(link, zh),
    ...(promotionCode
      ? [
          code(
            promotionCode,
            { atCheckout: true, inApp: oneCode },
            oneCode || !referralCode ? ownCode : zh ? "你的折扣码" : "Your discount code",
          ),
        ]
      : []),
    ...(referralCode && !oneCode
      ? [code(referralCode, { atCheckout: false, inApp: true }, ownCode)]
      : []),
  ];
}

/**
 * The quickest start there is, for any product and any partner: no new content, only a link that
 * then counts for them.
 */
const swapStep = (product: string, zh: boolean) =>
  zh
    ? `如果你已经在文章、视频简介或个人主页里提到过 ${product}，把那里的链接换成你的。`
    : `if you already mention ${product} somewhere (a page, a video description, your bio), replace that link with yours.`;

/** To a partner whose membership was approved. */
export function partnerApprovedEmail(
  input: StartingKit & {
    to: string;
    name: string;
    programName: string;
    /** What is promoted, e.g. "Podwise". */
    productName: string;
    url: string;
    /** The program's terms in a few words, e.g. "20% · 12 months". */
    terms?: string | null;
    locale?: Locale;
  },
): EmailMessage {
  const locale = input.locale ?? "en";
  const zh = locale === "zh";
  const firstStep = swapStep(input.productName, zh);
  const details: Row[] = [
    ...(input.terms ? [{ label: zh ? "佣金" : "Commission", value: input.terms }] : []),
    ...kitRows(input, zh),
  ];
  if (zh) {
    return message(
      locale,
      input.to,
      `欢迎加入 ${input.programName}`,
      [
        preheader(`你已通过审核，${input.programName} 批准了你的推广者账号。`),
        eyebrow("审核通过", "success"),
        title(`欢迎加入 ${input.programName}`),
        paragraph(
          `${input.name}，你好！${input.programName} 已通过你的申请。下面这些可以直接分享：`,
        ),
        rows(details),
        paragraph(`第一步：${firstStep}`),
        paragraph(
          "第一位客户付款后，你会收到邮件。用这个邮箱登录，可以随时查看点击、佣金和打款。",
          {
            muted: true,
          },
        ),
        button("打开推广者门户", input.url),
      ],
      [
        `${input.name}，你好！${input.programName} 已通过你的申请。`,
        ...textRows(details, locale),
        "",
        `第一步：${firstStep}`,
        "",
        "第一位客户付款后，你会收到邮件。用这个邮箱登录，可以随时查看点击、佣金和打款。",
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
      paragraph(`Start here: ${firstStep}`),
      paragraph(
        "You get an email when your first customer pays. Sign in with this email to see your clicks, commissions and payouts.",
        { muted: true },
      ),
      button("Open your partner portal", input.url),
    ],
    [
      `Hi ${input.name}, you're in: ${input.programName} approved your partner account.`,
      ...textRows(details, locale),
      "",
      `Start here: ${firstStep}`,
      "",
      "You get an email when your first customer pays. Sign in with this email to see your clicks, commissions and payouts.",
      "",
      `Open your partner portal: ${input.url}`,
    ],
  );
}

// ───────────────────────────── Start emails ─────────────────────────────

const PLATFORM_NAMES: Partial<Record<PromotionPlace["channel"], Record<Locale, string>>> = {
  youtube: { en: "YouTube", zh: "YouTube" },
  bilibili: { en: "Bilibili", zh: "B 站" },
  x: { en: "X", zh: "X" },
  linkedin: { en: "LinkedIn", zh: "LinkedIn" },
  weibo: { en: "Weibo", zh: "微博" },
  zhihu: { en: "Zhihu", zh: "知乎" },
  tiktok: { en: "TikTok", zh: "TikTok" },
  instagram: { en: "Instagram", zh: "Instagram" },
  xiaohongshu: { en: "Xiaohongshu", zh: "小红书" },
  douyin: { en: "Douyin", zh: "抖音" },
  wechat_channels: { en: "WeChat Channels", zh: "视频号" },
};

type Tip = (input: { where: string; product: string; code: string | null }) => string;

/** Where the link goes in one of the partner's own places. */
const PLACE_TIPS: Record<Locale, Record<PromotionPlace["kind"], Tip>> = {
  en: {
    page: ({ where, product }) =>
      `On ${where}: add ${product} where readers already look for a recommendation, like a review, a “best of” list or a resources page.`,
    newsletter: ({ product }) =>
      `In your newsletter: one line about ${product} with your link, in an issue where it fits the topic.`,
    video: ({ where }) =>
      `On ${where}: put your link in the first line of the description and in a pinned comment. Videos you already published count too.`,
    bio: ({ where }) =>
      `On ${where}: put your link in your bio. Links in captions can’t be tapped.`,
    post: ({ where, product }) =>
      `On ${where}: describe ${product} the way you would to a friend, add your link, and pin the post.`,
    podcast: ({ code }) =>
      code
        ? `On your podcast: put your link in the show notes and say your code, ${code}, in the episode.`
        : "On your podcast: put your link in the show notes.",
    community: ({ product }) =>
      `In your community: when someone asks for what ${product} does, answer with your link and say that it’s a partner link.`,
    article: () => "In your WeChat articles: set your link as the “Read more” link.",
    code: ({ where, code }) =>
      `On ${where}: links in posts don’t open, so give people your code, ${code}.`,
  },
  zh: {
    page: ({ where, product }) =>
      `${where}：把 ${product} 放进读者本来就会找推荐的页面，比如测评、清单、资源页。`,
    newsletter: ({ product }) =>
      `在你的邮件通讯里：找一期话题相关的，用一句话介绍 ${product}，带上链接。`,
    video: ({ where }) => `${where}：把链接放在简介第一行和置顶评论里，以前发布的视频也可以补上。`,
    bio: ({ where }) => `${where}：把链接放进主页简介，正文里的链接点不开。`,
    post: ({ where, product }) => `${where}：像跟朋友推荐一样介绍 ${product}，带上链接，然后置顶。`,
    podcast: ({ code }) =>
      code
        ? `在你的播客里：把链接放进节目简介，节目里念出你的推荐码 ${code}。`
        : "在你的播客里：把链接放进节目简介。",
    community: ({ product }) =>
      `在你的社群里：有人问到 ${product} 能解决的问题时，回答时带上链接，并说明这是你的推广链接。`,
    article: () => "在公众号里：把你的链接设为文章的“阅读原文”。",
    code: ({ where, code }) => `${where}：内容里的链接点不开，直接给粉丝你的推荐码 ${code}。`,
  },
};

/** A few days after the welcome, while the link brings nobody: how to start, and why. */
export function partnerStartEmail(
  input: StartingKit & {
    to: string;
    name: string;
    programName: string;
    productName: string;
    url: string;
    /** What one customer can earn them; null when it cannot be said. */
    earnings: { label: string; value: string; note: string } | null;
    /** Shown where there are no `earnings`, e.g. "20% · 12 months". */
    terms: string;
    places: readonly PromotionPlace[];
    /** Text to post as it is, their link in it. */
    copy: string | null;
    /** When they are paid, as a sentence. */
    payout: string | null;
    hasMaterials: boolean;
    stopUrl: string;
    locale: Locale;
  },
): EmailMessage {
  const { locale, productName: product } = input;
  const zh = locale === "zh";
  const code = input.promotionCode ?? input.referralCode ?? null;
  const details: Row[] = [
    ...(input.earnings ? [] : [{ label: zh ? "佣金" : "Commission", value: input.terms }]),
    ...kitRows(input, zh),
  ];
  const tips = input.places.map(({ kind, host, channel }) =>
    PLACE_TIPS[locale][kind]({
      where: host ?? PLATFORM_NAMES[channel]?.[locale] ?? "",
      product,
      code,
    }),
  );
  const words = zh
    ? {
        subject: `提到过 ${product} 吗？把链接换成你的`,
        pre: "你的推广链接还没有带来访客，最快的开始方式只要一分钟。",
        intro: `${input.name}，你好！你的推广链接还没有带来访客。最快的开始方式：找到你已经提到 ${product} 的地方，把那里的链接换成你的。`,
        tips: "还没有提到过？可以从这里开始：",
        tip: "还没有提到过？",
        copy: "可以直接用的文案，也可以按你的语气改：",
        pay: `${input.payout ?? ""}记得说明这是推广链接。`,
        button: input.hasMaterials ? "查看链接和素材" : "查看我的链接",
        why: `你加入了 ${input.programName}，而链接还没有带来访客，所以收到这封邮件。这类邮件最多两封。`,
        stop: "不再接收",
      }
    : {
        subject: `Already mention ${product}? Swap in your link`,
        pre: "Your link isn’t bringing visitors yet. The quickest start takes a minute.",
        intro: `Hi ${input.name}, your link isn’t bringing visitors yet. The quickest start takes a minute: find a place where you already mention ${product}, and replace that link with yours.`,
        tips: "Haven’t mentioned it yet? Start here:",
        tip: "Haven’t mentioned it yet? ",
        copy: "Text you can use as it is, or put in your own words:",
        pay: `${input.payout ? `${input.payout} ` : ""}Tell people that it’s a partner link.`,
        button: input.hasMaterials ? "Open your links and materials" : "Open your links",
        why: `You get this because you joined ${input.programName} and your link has few or no visits yet. There are at most two of these emails.`,
        stop: "Stop them",
      };
  return {
    ...message(
      locale,
      input.to,
      words.subject,
      [
        preheader(words.pre),
        title(`${words.subject}${zh ? "" : "."}`),
        paragraph(words.intro),
        rows(details),
        input.earnings ? highlight(input.earnings) : "",
        // One tip reads as a sentence, several as a list.
        tips.length > 1
          ? paragraph(words.tips) + steps(tips)
          : tips.length === 1
            ? paragraph(`${words.tip}${tips.join("")}`)
            : "",
        input.copy ? copyText(words.copy, input.copy) : "",
        paragraph(words.pay, { muted: true }),
        button(words.button, input.url),
        finePrint(words.why, { label: words.stop, url: input.stopUrl }),
      ],
      [
        words.intro,
        "",
        ...textRows(details, locale),
        ...(input.earnings
          ? [
              `${input.earnings.label}${zh ? "：" : ": "}${input.earnings.value}`,
              input.earnings.note,
            ]
          : []),
        ...(tips.length > 0 ? ["", words.tips, ...tips.map((tip) => `- ${tip}`)] : []),
        ...(input.copy ? ["", words.copy, "", input.copy] : []),
        "",
        words.pay,
        "",
        `${words.button}${zh ? "：" : ": "}${input.url}`,
        "",
        words.why,
        `${words.stop}${zh ? "：" : ": "}${input.stopUrl}`,
      ],
    ),
    unsubscribeUrl: input.stopUrl,
  };
}

/** The second and last one: asks what is in the way, and makes answering it one keystroke. */
export function partnerCheckInEmail(input: {
  to: string;
  name: string;
  programName: string;
  productName: string;
  link: string | null;
  stopUrl: string;
  locale: Locale;
}): EmailMessage {
  const { locale, productName: product } = input;
  const zh = locale === "zh";
  const words = zh
    ? {
        subject: `推广 ${product}，还差什么？`,
        pre: "回复一个数字就行。",
        intro: `${input.name}，你好！你的推广链接还没有带来访客。是哪一种情况？回复一个数字就行：`,
        reasons: [
          `我自己还没用过 ${product}。`,
          "我需要一些东西：截图、Logo，或者一个问题的答案。",
          "跟我现在做的内容不太合适。",
        ],
        reader: `你的回复会直接发给 ${product}。`,
        ready: "准备好了？这是你的链接：",
        why: `你加入了 ${input.programName}，而链接还没有带来访客，所以收到这封邮件。这是最后一封。`,
      }
    : {
        subject: `What’s missing before you share ${product}?`,
        pre: "Just reply with a number.",
        intro: `Hi ${input.name}, your link isn’t bringing visitors yet. Which one is it? Just reply with the number:`,
        reasons: [
          `I haven’t tried ${product} myself yet.`,
          "I need something first: screenshots, a logo, or an answer to a question.",
          "It doesn’t fit what I publish right now.",
        ],
        reader: `Your reply goes straight to ${product}.`,
        ready: "Ready to go? Here is your link again:",
        why: `You get this because you joined ${input.programName} and your link has few or no visits yet. This is the last one.`,
      };
  return {
    ...message(
      locale,
      input.to,
      words.subject,
      [
        preheader(words.pre),
        title(words.subject),
        paragraph(words.intro),
        steps(words.reasons),
        paragraph(words.reader),
        input.link ? copyText(words.ready, input.link) : "",
        finePrint(words.why),
      ],
      [
        words.intro,
        "",
        ...words.reasons.map((reason, i) => `${i + 1}. ${reason}`),
        "",
        words.reader,
        ...(input.link ? ["", words.ready, input.link] : []),
        "",
        words.why,
      ],
    ),
    unsubscribeUrl: input.stopUrl,
  };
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
        title("这次没有通过"),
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
        eyebrow("邀请"),
        title(`${from} 邀请你`),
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
      eyebrow("Invitation"),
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

/** Said in the email about a commission whose payment was a test. */
const TEST_PAYMENT = {
  en: "This came from a test payment, not a real sale.",
  zh: "这笔佣金来自测试付款，不是真实成交。",
};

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
  /** The payment was made in the provider's test mode. */
  test?: boolean;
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
      `${input.test ? "【测试】" : ""}你从 ${input.programName} 赚到了 ${input.amount}`,
      [
        preheader(`你推荐给 ${input.programName} 的客户刚刚付款了。`),
        eyebrow("新佣金", "success"),
        highlight({
          label: "你赚到了",
          value: input.amount,
          note: `来自 ${input.programName} 的新客户`,
        }),
        paragraph(`${input.name}，你好！你推荐给 ${input.programName} 的一位新客户刚刚付款了。`),
        input.test ? callout(TEST_PAYMENT.zh, "pending") : "",
        rows(details),
        input.belowMinimum
          ? paragraph(`可结算余额达到 ${input.belowMinimum} 后会在下一次打款中付给你。`, {
              muted: true,
            })
          : "",
        input.needsPayoutMethod
          ? callout(`请在打款前告诉 ${input.programName} 怎么给你打款。`, "pending", {
              label: "填写收款方式",
              url: methodUrl,
            })
          : "",
        button("查看佣金", input.url),
      ],
      [
        `${input.name}，你好！你推荐给 ${input.programName} 的一位新客户刚刚付款了，你赚到了 ${input.amount}。`,
        input.test ? TEST_PAYMENT.zh : null,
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
    `${input.test ? "[Test] " : ""}You earned ${input.amount} from ${input.programName}`,
    [
      preheader(`A customer you referred to ${input.programName} just paid.`),
      eyebrow("Commission earned", "success"),
      highlight({
        label: "You earned",
        value: input.amount,
        note: `from a new ${input.programName} customer`,
      }),
      paragraph(`Hi ${input.name}, a new customer you referred to ${input.programName} just paid.`),
      input.test ? callout(TEST_PAYMENT.en, "pending") : "",
      rows(details),
      input.belowMinimum
        ? paragraph(
            `You are paid in the next payout once your payable balance reaches ${input.belowMinimum}.`,
            { muted: true },
          )
        : "",
      input.needsPayoutMethod
        ? callout(`Tell ${input.programName} how to pay you before then.`, "pending", {
            label: "Add a payout method",
            url: methodUrl,
          })
        : "",
      button("See your commissions", input.url),
    ],
    [
      `Hi ${input.name}, a new customer you referred to ${input.programName} just paid. You earned ${input.amount}.`,
      input.test ? TEST_PAYMENT.en : null,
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
        title("这次打款没有成功"),
        paragraph(
          `${input.name}，你好。${input.programName} 给你的 ${input.amount} 打款没有完成，钱仍在你的余额里。`,
        ),
        input.error ? callout(`原因：${input.error}`, "danger") : "",
        paragraph("检查一下收款方式，下次打款会再给你。", { muted: true }),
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
        eyebrow("需要你操作", "pending"),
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
      eyebrow("Action needed", "pending"),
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

/** The code that confirms it is them before money or keys are touched. */
export function confirmCodeEmail(input: {
  to: string;
  code: string;
  expiresInMinutes: number;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  if (locale === "zh") {
    const lead = `在打开的页面里输入这个验证码，${input.expiresInMinutes} 分钟内有效。`;
    const warning =
      "不是你本人操作？说明有人正在使用你登录过的浏览器。不要把验证码告诉任何人，并退出登录。";
    return message(
      locale,
      input.to,
      `验证码：${input.code}`,
      [
        preheader(lead),
        title("确认是你本人"),
        highlight({ label: "验证码", value: input.code }),
        paragraph(lead),
        finePrint(warning),
      ],
      [`验证码：${input.code}`, "", lead, "", warning],
    );
  }
  const lead = `Enter this code on the page you have open. It expires in ${input.expiresInMinutes} minutes.`;
  const warning =
    "Wasn’t you? Someone is using a browser you are signed in on. Give this code to nobody, and sign out there.";
  return message(
    locale,
    input.to,
    `Your code: ${input.code}`,
    [
      preheader(lead),
      title("Confirm it is you."),
      highlight({ label: "Your code", value: input.code }),
      paragraph(lead),
      finePrint(warning),
    ],
    [`Your code: ${input.code}`, "", lead, "", warning],
  );
}

/** To the partner, whenever their money goes somewhere new: the change may not be theirs. */
export function payeeChangedEmail(input: {
  to: string;
  name: string;
  businessName: string;
  url: string;
  locale?: Locale;
}): EmailMessage {
  const locale = input.locale ?? "en";
  const company = input.businessName.trim();
  if (locale === "zh") {
    const hello = input.name ? `${input.name}，你好！` : "你好！";
    const from = company ? `${company} 之后的打款` : "之后的打款";
    const warning = "不是你改的？马上把收款方式改回来，并告诉我们。";
    return message(
      locale,
      input.to,
      "你的收款方式已更新",
      [
        preheader(`${from}会付到新的收款方式。`),
        title("你的收款方式已更新"),
        paragraph(`${hello}${from}会付到你刚保存的收款方式。`),
        callout(warning, "danger"),
        button("查看收款方式", input.url),
      ],
      [`${hello}${from}会付到你刚保存的收款方式。`, "", warning, "", `查看收款方式：${input.url}`],
    );
  }
  const hello = input.name ? `Hi ${input.name}, your` : "Your";
  const from = company ? `payouts from ${company}` : "payouts";
  const warning = "Wasn’t you? Change the payout method back right away, and let us know.";
  return message(
    locale,
    input.to,
    "Your payout method was updated",
    [
      preheader(`Your next ${from} go to the new payout method.`),
      title("Your payout method was updated."),
      paragraph(`${hello} next ${from} go to the payout method that was just saved.`),
      callout(warning, "danger"),
      button("Check your payout method", input.url),
    ],
    [
      `${hello} next ${from} go to the payout method that was just saved.`,
      "",
      warning,
      "",
      `Check your payout method: ${input.url}`,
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
        title(`批次已就绪：${who}`),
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
        title(`${input.programName} 已结束`),
        paragraph(`${input.name}，你好。${input.programName} 推广计划已经结束。`),
        callout("你的链接和优惠码已经失效，请停止分享。", "pending"),
        paragraph("已经推荐来的客户仍按计划条款给你计佣，已赚到的佣金照常支付。", {
          muted: true,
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
      callout("Your links and discount codes no longer work. Please stop sharing them.", "pending"),
      paragraph(
        "Customers you already referred keep earning you commission under the program’s terms, and what you have earned is still paid.",
        {
          muted: true,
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
