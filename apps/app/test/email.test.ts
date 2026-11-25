import type { SendMailOptions } from "nodemailer";
import { describe, expect, it } from "vitest";
import {
  createCloudflareMailer,
  createMailer,
  createMailerFromEnv,
  createResendMailer,
  type MailTransport,
  parseSender,
  smtpTransportOptions,
} from "~/server/email/mailer";
import type { EmailBinding } from "~/server/runtime";
import { magicLinkEmail } from "~/server/email/templates";

describe("smtpTransportOptions", () => {
  it("omits auth when no credentials are configured", () => {
    const options = smtpTransportOptions({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: 587,
      SMTP_SECURE: false,
      SMTP_USER: undefined,
      SMTP_PASSWORD: undefined,
    });
    expect(options).toEqual({
      host: "smtp.example.com",
      port: 587,
      secure: false,
      auth: undefined,
    });
  });

  it("passes credentials through", () => {
    const options = smtpTransportOptions({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: 465,
      SMTP_SECURE: true,
      SMTP_USER: "mailer",
      SMTP_PASSWORD: "secret",
    });
    expect(options.auth).toEqual({ user: "mailer", pass: "secret" });
    expect(options.secure).toBe(true);
  });
});

describe("createMailer", () => {
  it("sends the magic link email from the configured sender", async () => {
    const sent: SendMailOptions[] = [];
    const transport: MailTransport = {
      sendMail: async (mail) => {
        sent.push(mail);
        return {};
      },
    };

    const mailer = createMailer(transport, "Rewards <rewards@example.com>");
    await mailer.send(
      magicLinkEmail({
        to: "partner@example.com",
        url: "https://rewards.example.com/api/auth/magic-link/verify?token=abc&x=<y>",
        expiresInMinutes: 5,
      }),
    );

    expect(sent).toHaveLength(1);
    const [mail] = sent;
    expect(mail?.from).toBe("Rewards <rewards@example.com>");
    expect(mail?.to).toBe("partner@example.com");
    expect(mail?.subject).toBe("Your sign-in link");
    expect(mail?.text).toContain("expires in 5 minutes");
    expect(mail?.html).toContain("x=&lt;y&gt;");
    expect(mail?.html).not.toContain("<y>");
  });
});

const message = { to: "pat@example.com", subject: "Hi", text: "Hello", html: "<p>Hello</p>" };

const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

const refused: typeof fetch = async () =>
  new Response('{"message":"domain not verified"}', { status: 403 });

describe("Resend and Cloudflare mailers", () => {
  it("posts to Resend's API with the key and sender", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: urlOf(input), init });
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
    };
    await createResendMailer("re_key", "Rewards <rewards@example.com>", fetchImpl).send(message);
    expect(calls[0]?.url).toBe("https://api.resend.com/emails");
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer re_key");
    const body = calls[0]?.init?.body;
    expect(JSON.parse(typeof body === "string" ? body : "{}")).toEqual({
      from: "Rewards <rewards@example.com>",
      to: ["pat@example.com"],
      subject: "Hi",
      html: "<p>Hello</p>",
      text: "Hello",
    });
  });

  it("fails loudly when Resend refuses, so the job is retried", async () => {
    await expect(
      createResendMailer("re_key", "rewards@example.com", refused).send(message),
    ).rejects.toThrow(/403.*domain not verified/);
  });

  it("sends through the Cloudflare binding with a structured sender", async () => {
    const sent: unknown[] = [];
    const binding: EmailBinding = { send: async (mail) => void sent.push(mail) };
    await createCloudflareMailer(binding, "Rewards <rewards@example.com>").send(message);
    expect(sent).toEqual([{ ...message, from: { email: "rewards@example.com", name: "Rewards" } }]);
    expect(parseSender("rewards@example.com")).toBe("rewards@example.com");
    expect(parseSender('"Acme Rewards" <r@acme.io>')).toEqual({
      email: "r@acme.io",
      name: "Acme Rewards",
    });
  });

  it("picks the mailer from EMAIL_TRANSPORT", () => {
    const env = {
      EMAIL_FROM: "rewards@example.com",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: 587,
      SMTP_SECURE: false,
      SMTP_USER: undefined,
      SMTP_PASSWORD: undefined,
      RESEND_API_KEY: undefined,
    };
    expect(() => createMailerFromEnv({ ...env, EMAIL_TRANSPORT: "smtp" })).not.toThrow();
    expect(() => createMailerFromEnv({ ...env, EMAIL_TRANSPORT: "resend" })).toThrow(
      /RESEND_API_KEY/,
    );
    expect(() => createMailerFromEnv({ ...env, EMAIL_TRANSPORT: "cloudflare" })).toThrow(
      /send_email/,
    );
  });
});
