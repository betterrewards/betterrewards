import type { SendMailOptions } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { Env } from "../env";
import type { EmailBinding } from "../runtime";

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Replaces EMAIL_FROM's display name, so emails come from the company (see brandEmail). */
  senderName?: string;
  /** Where answers go, when not to EMAIL_FROM. */
  replyTo?: string;
  /** The recipient's language; the shell's footer follows it. English when unset. */
  locale?: "en" | "zh";
  /**
   * Where a POST stops this kind of email, for emails nobody has to get: mail apps then show
   * their own "Unsubscribe" (RFC 8058).
   */
  unsubscribeUrl?: string;
};

export type Mailer = {
  send(message: EmailMessage): Promise<void>;
};

type SmtpEnv = Pick<Env, "SMTP_HOST" | "SMTP_PORT" | "SMTP_SECURE" | "SMTP_USER" | "SMTP_PASSWORD">;

export function smtpTransportOptions(env: SmtpEnv): SMTPTransport.Options {
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth:
      env.SMTP_USER && env.SMTP_PASSWORD
        ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
        : undefined,
  };
}

/** One-click unsubscribing is https only; Cloudflare refuses the headers with anything else. */
const headers = ({ unsubscribeUrl }: EmailMessage) =>
  unsubscribeUrl?.startsWith("https://")
    ? {
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      }
    : {};

/** What a transport sends: the message without the shell-only fields (sender name, locale). */
const content = (message: EmailMessage) => ({
  to: message.to,
  subject: message.subject,
  text: message.text,
  html: message.html,
  ...(message.replyTo ? { replyTo: message.replyTo } : {}),
  ...headers(message),
});

/** The part of a nodemailer Transporter the mailer uses; tests pass a fake. */
export type MailTransport = {
  sendMail(mail: SendMailOptions): Promise<unknown>;
};

export function createMailer(transport: MailTransport, from: string): Mailer {
  return {
    async send(message) {
      await transport.sendMail({ from: senderFor(from, message.senderName), ...content(message) });
    },
  };
}

export function createSmtpMailer(env: SmtpEnv & Pick<Env, "EMAIL_FROM">): Mailer {
  // Loaded on first send: nodemailer is Node-only and unused on Cloudflare.
  let transport: Promise<MailTransport> | undefined;
  return {
    async send(message) {
      transport ??= import("nodemailer").then(({ createTransport }) =>
        createTransport(smtpTransportOptions(env)),
      );
      await (
        await transport
      ).sendMail({
        from: senderFor(env.EMAIL_FROM, message.senderName),
        ...content(message),
      });
    },
  };
}

const RESEND_ENDPOINT = "https://api.resend.com/emails";

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export function createResendMailer(
  apiKey: string,
  from: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Mailer {
  return {
    async send(message) {
      const response = await fetchImpl(RESEND_ENDPOINT, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: senderFor(from, message.senderName),
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
          ...(message.replyTo ? { reply_to: message.replyTo } : {}),
          ...headers(message),
        }),
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        throw new Error(`Resend rejected the email (${response.status}): ${detail}`);
      }
    },
  };
}

/** "Rewards <rewards@example.com>" → { name, email }; a bare address stays a string. */
export function parseSender(from: string): string | { email: string; name: string } {
  const match = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from);
  if (!match?.[2]) return from.trim();
  const name = match[1]?.trim() ?? "";
  return name ? { email: match[2], name } : match[2];
}

/**
 * EMAIL_FROM's address under the given display name (the company's, once the owner has named
 * it); EMAIL_FROM unchanged without one.
 */
export function senderFor(from: string, name: string | undefined): string {
  const clean = name?.replace(/["\\<>\r\n]/g, "").trim();
  if (!clean) return from;
  const sender = parseSender(from);
  return `"${clean}" <${typeof sender === "string" ? sender : sender.email}>`;
}

/** Cloudflare Email Service through the Worker's `send_email` binding. */
export function createCloudflareMailer(binding: EmailBinding, from: string): Mailer {
  return {
    async send(message) {
      await binding.send({
        ...content(message),
        from: parseSender(senderFor(from, message.senderName)),
      });
    },
  };
}

type MailEnv = SmtpEnv & Pick<Env, "EMAIL_TRANSPORT" | "EMAIL_FROM" | "RESEND_API_KEY">;

/** The mailer EMAIL_TRANSPORT asks for. The email binding only exists on Cloudflare. */
export function createMailerFromEnv(env: MailEnv, options: { email?: EmailBinding } = {}): Mailer {
  switch (env.EMAIL_TRANSPORT) {
    case "resend":
      if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is required for Resend");
      return createResendMailer(env.RESEND_API_KEY, env.EMAIL_FROM);
    case "cloudflare":
      if (!options.email) {
        throw new Error(
          'EMAIL_TRANSPORT=cloudflare needs the "send_email" binding named EMAIL (Cloudflare only)',
        );
      }
      return createCloudflareMailer(options.email, env.EMAIL_FROM);
    default:
      return createSmtpMailer(env);
  }
}
