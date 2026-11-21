import { createTransport, type SendMailOptions } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { Env } from "../env";

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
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

/** The part of a nodemailer Transporter the mailer uses; tests pass a fake. */
export type MailTransport = {
  sendMail(mail: SendMailOptions): Promise<unknown>;
};

export function createMailer(transport: MailTransport, from: string): Mailer {
  return {
    async send(message) {
      await transport.sendMail({ from, ...message });
    },
  };
}

export function createSmtpMailer(env: SmtpEnv & Pick<Env, "EMAIL_FROM">): Mailer {
  return createMailer(createTransport(smtpTransportOptions(env)), env.EMAIL_FROM);
}
