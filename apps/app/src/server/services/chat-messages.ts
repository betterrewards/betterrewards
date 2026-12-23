import { currencyExponent, formatMinorUnits } from "@betterrewards/core";
import type { Locale } from "../../i18n/messages";

/**
 * Slack and Discord renderings of a chat event: a pure function of the event payload, the names
 * looked up at send time (never stored in the delivery), the owner's language and the app URL.
 * Names are escaping- and length-safe: a partner called `@everyone` or `<@U123>` shows as text.
 */

export type ChatKind = "slack" | "discord";

export type ChatMessageInput = {
  kind: ChatKind;
  eventType: string;
  data: Record<string, unknown>;
  partnerName: string | null;
  programName: string | null;
  locale: Locale;
  appUrl: string | null;
};

const MESSAGE_LIMITS: Record<ChatKind, number> = { slack: 4000, discord: 2000 };
const NAME_MAX_LENGTH = 80;

const escapeSlack = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Discord Markdown, plus a zero-width break after `@` so mentions stay text even if a client
 * ignored `allowed_mentions`. */
const escapeDiscord = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/([`*_{}[\]()#+\-.!|<>~])/g, "\\$1")
    .replace(/@/g, "@\u200b");

const escapeName = (kind: ChatKind, name: string) => {
  // By code point, so an emoji is never cut in half.
  const characters = Array.from(name.replace(/\s+/g, " ").trim());
  const cut =
    characters.length > NAME_MAX_LENGTH
      ? `${characters.slice(0, NAME_MAX_LENGTH).join("")}…`
      : characters.join("");
  return kind === "slack" ? escapeSlack(cut) : escapeDiscord(cut);
};

function formatMoney(amount: number, currency: string, locale: Locale): string {
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return `${formatMinorUnits(amount, code)} ${code}`;
  const exponent = currencyExponent(code);
  return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US", {
    style: "currency",
    currency: code,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(amount / 10 ** exponent);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

const asString = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function asMoney(value: unknown, locale: Locale): string | null {
  const money = asRecord(value);
  const amount = asNumber(money.amount);
  const currency = asString(money.currency);
  return amount === null || !currency ? null : formatMoney(amount, currency, locale);
}

function adminLink(appUrl: string | null, path: string): string | null {
  if (!appUrl) return null;
  try {
    return new URL(path, appUrl).toString();
  } catch {
    return null;
  }
}

/** The message text for one chat event, within the platform's length limit. */
export function renderChatMessage(input: ChatMessageInput): string {
  const { locale } = input;
  const partner =
    input.partnerName?.trim() && escapeName(input.kind, input.partnerName)
      ? escapeName(input.kind, input.partnerName)
      : locale === "zh"
        ? "一位推广者"
        : "a partner";
  const program =
    input.programName?.trim() && escapeName(input.kind, input.programName)
      ? escapeName(input.kind, input.programName)
      : locale === "zh"
        ? "某个推广计划"
        : "a program";
  const data = input.data;
  const link = (path: string) => adminLink(input.appUrl, path);
  const lines: string[] = [];

  switch (input.eventType) {
    case "commission.created": {
      const commission = asMoney(data.commission, locale) ?? "—";
      const revenue = asMoney(data.revenue, locale);
      lines.push(
        locale === "zh"
          ? revenue
            ? `${program} 有一笔新佣金：${partner} 获得 ${commission}（付款 ${revenue}）。`
            : `${program} 有一笔新佣金：${partner} 获得 ${commission}。`
          : revenue
            ? `New commission in ${program}: ${partner} earned ${commission} on a ${revenue} sale.`
            : `New commission in ${program}: ${partner} earned ${commission}.`,
      );
      if (data.first_sale === true) {
        lines.push(locale === "zh" ? "这名客户的首笔付款。" : "First sale for this customer.");
      }
      if (data.test === true) {
        lines.push(
          locale === "zh" ? "这是测试付款，不是真实成交。" : "A test payment, not a real sale.",
        );
      }
      const url = link("/admin/commissions");
      if (url) lines.push(locale === "zh" ? `查看：${url}` : `View: ${url}`);
      break;
    }
    case "commission.reversed": {
      const commission = asMoney(data.commission, locale) ?? "—";
      const reason =
        data.reason === "dispute"
          ? locale === "zh"
            ? "争议"
            : "dispute"
          : locale === "zh"
            ? "退款"
            : "refund";
      const scope =
        data.full === true
          ? locale === "zh"
            ? "全额"
            : "full amount"
          : locale === "zh"
            ? "部分"
            : "partial";
      lines.push(
        locale === "zh"
          ? `${program} 的佣金被冲回：${partner} 的 ${commission}（${reason}，${scope}）。`
          : `Commission reversed in ${program}: ${commission} for ${partner} (${reason}, ${scope}).`,
      );
      const url = link("/admin/commissions");
      if (url) lines.push(locale === "zh" ? `查看：${url}` : `View: ${url}`);
      break;
    }
    case "partner.applied": {
      lines.push(
        locale === "zh"
          ? `新的推广者申请（${program}）：${partner} 提交了申请。`
          : `New partner application in ${program}: ${partner} applied.`,
      );
      const partnerId = asString(data.partner_id);
      const url = partnerId ? link(`/admin/partners/${partnerId}`) : null;
      if (url) lines.push(locale === "zh" ? `查看：${url}` : `View: ${url}`);
      break;
    }
    case "partner.flagged": {
      // Ids and a plain phrase only: the evidence lives on the risk page, and the wording must
      // never sound like a verdict (a family can share payout details; a program may allow ads).
      const phrases: Record<string, { en: string; zh: string }> = {
        shared_payout: {
          en: "two accounts use the same payout details",
          zh: "两个账号使用了相同的收款信息",
        },
        disposable_email: {
          en: "the email address uses a one-time mailbox domain",
          zh: "该邮箱使用了一次性邮箱域名",
        },
        paid_search: {
          en: "clicks carried advertising parameters",
          zh: "有些点击带有广告参数",
        },
        self_referral: {
          en: "a purchase was made with the partner's own email, so it earned no commission",
          zh: "有人用推广者本人的邮箱购买，没有计佣金",
        },
      };
      const phrase =
        phrases[asString(data.kind) ?? ""]?.[locale] ??
        (locale === "zh" ? "有情况需要你看一下" : "something needs a look");
      lines.push(
        locale === "zh"
          ? `风险提示（${program}）：${partner}，${phrase}。这只是提示，请确认后再决定。`
          : `Risk hint in ${program}: ${partner} — ${phrase}. This is only a hint, so please check before deciding.`,
      );
      const url = link("/admin/partners/risk");
      if (url) lines.push(locale === "zh" ? `查看：${url}` : `View: ${url}`);
      break;
    }
    case "partner.flagged_summary": {
      // One message when a sweep finds many hints at once, instead of one per hint.
      const count = asNumber(data.count);
      lines.push(
        count === null
          ? locale === "zh"
            ? "有多条新的风险提示需要查看。"
            : "Several new risk hints need a look."
          : locale === "zh"
            ? `有 ${count} 条新的风险提示需要查看。`
            : `${count} new risk hints need a look.`,
      );
      lines.push(
        locale === "zh"
          ? "这只是提示，请打开页面确认后再决定。"
          : "These are only hints. Open the page to check them before deciding.",
      );
      const url = link("/admin/partners/risk");
      if (url) lines.push(locale === "zh" ? `查看：${url}` : `View: ${url}`);
      break;
    }
    case "payout.confirmed": {
      const amount = (() => {
        const value = asNumber(data.amount);
        const currency = asString(data.currency);
        return value === null || !currency ? "—" : formatMoney(value, currency, locale);
      })();
      lines.push(
        locale === "zh"
          ? `打款已确认：已向 ${partner} 支付 ${amount}。`
          : `Payout confirmed: ${amount} to ${partner}.`,
      );
      const url = link("/admin/payouts");
      if (url) lines.push(locale === "zh" ? `查看：${url}` : `View: ${url}`);
      break;
    }
    default:
      lines.push(locale === "zh" ? "有一条新通知。" : "A new notification arrived.");
  }

  const text = lines.join("\n");
  const limit = MESSAGE_LIMITS[input.kind];
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** The POST body for a chat webhook. Discord gets `allowed_mentions: { parse: [] }` too. */
export function chatRequestBody(
  kind: ChatKind,
  text: string,
): { text: string } | { content: string; allowed_mentions: { parse: never[] } } {
  return kind === "slack" ? { text } : { content: text, allowed_mentions: { parse: [] } };
}
