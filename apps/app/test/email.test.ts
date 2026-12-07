import type { SendMailOptions } from "nodemailer";
import { describe, expect, it } from "vitest";
import {
  createCloudflareMailer,
  createMailer,
  createMailerFromEnv,
  createResendMailer,
  type MailTransport,
  parseSender,
  senderFor,
  smtpTransportOptions,
} from "~/server/email/mailer";
import { brandEmail } from "~/server/email/brand";
import type { EmailBinding } from "~/server/runtime";
import { magicLinkEmail, partnerApprovedEmail } from "~/server/email/templates";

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
    expect(parseSender('"Acme Rewards" <r@acme.example.com>')).toEqual({
      email: "r@acme.example.com",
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

describe("branded emails", () => {
  const podwise = {
    name: "Podwise",
    logoUrl: "https://podwise.example.com/logo.png",
    websiteUrl: "https://podwise.example.com",
  };

  it("says what runs the program until the owner names the company", () => {
    const unbranded = brandEmail(message, { name: " ", logoUrl: null, websiteUrl: null });
    expect(unbranded.senderName).toBeUndefined();
    expect(unbranded.text).toBe(message.text);
    expect(unbranded.html).toContain("<p>Hello</p>");
    expect(unbranded.html).toContain("powered by");
  });

  it("wraps the email in the company's logo and name and sends it under that name", async () => {
    const branded = brandEmail(
      magicLinkEmail({
        to: "partner@example.com",
        url: "https://rewards.podwise.example.com/api/auth/magic-link/verify?token=abc",
        expiresInMinutes: 5,
        brandName: "Podwise",
      }),
      podwise,
    );
    expect(branded.subject).toBe("Sign in to Podwise");
    expect(branded.html).toContain('<img src="https://podwise.example.com/logo.png"');
    expect(branded.html).toContain(">Podwise</a></td>");
    expect(branded.html).toContain("Sign in to Podwise.</h1>");
    expect(branded.html).toContain(`<a href="https://podwise.example.com"`);
    expect(branded.text).toMatch(/^Sign in to Podwise\n/);
    expect(branded.text).toMatch(/--\nPodwise\nhttps:\/\/podwise\.example\.com$/);
    expect(branded.html).toContain("Partner program powered by");

    const sent: SendMailOptions[] = [];
    const transport: MailTransport = { sendMail: async (mail) => void sent.push(mail) };
    await createMailer(transport, "Rewards <onboarding@resend.dev>").send(branded);
    expect(sent[0]?.from).toBe('"Podwise" <onboarding@resend.dev>');
    expect(sent[0]).not.toHaveProperty("senderName");
  });

  it("escapes the company's name and skips a logo that is not https", () => {
    const branded = brandEmail(message, {
      name: "A <b>&</b> Co",
      logoUrl: "http://example.com/logo.png",
      websiteUrl: null,
    });
    expect(branded.html).toContain("A &lt;b&gt;&amp;&lt;/b&gt; Co");
    expect(branded.html).not.toContain("<img");
  });

  it("puts the company's name on EMAIL_FROM's address, whatever the transport", async () => {
    expect(senderFor("rewards@podwise.example.com", "Podwise")).toBe(
      '"Podwise" <rewards@podwise.example.com>',
    );
    expect(senderFor("Rewards <rewards@podwise.example.com>", 'Pod"wise\r\n')).toBe(
      '"Podwise" <rewards@podwise.example.com>',
    );
    expect(senderFor("Rewards <rewards@podwise.example.com>", undefined)).toBe(
      "Rewards <rewards@podwise.example.com>",
    );

    const sent: unknown[] = [];
    const binding: EmailBinding = { send: async (mail) => void sent.push(mail) };
    await createCloudflareMailer(binding, "rewards@podwise.example.com").send({
      ...message,
      senderName: "Podwise",
    });
    expect(sent).toEqual([
      { ...message, from: { email: "rewards@podwise.example.com", name: "Podwise" } },
    ]);

    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      bodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
      return new Response("{}", { status: 200 });
    };
    await createResendMailer("re_key", "rewards@podwise.example.com", fetchImpl).send({
      ...message,
      senderName: "Podwise",
    });
    expect(bodies[0]).toMatchObject({ from: '"Podwise" <rewards@podwise.example.com>' });
    expect(bodies[0]).not.toHaveProperty("senderName");
  });

  it("renders approval email links full-width without mid-word breaks and includes shortLink", () => {
    const mail = partnerApprovedEmail({
      to: "pat@example.com",
      name: "Pat",
      programName: "Acme Pro",
      url: "https://rewards.acme.example.com/portal?program=prg_1",
      referralLink: "https://acme.example.com/?via=visualstudio",
      shortLink: "https://go.acme.example.com/r/visualstudio",
      promotionCode: "VISUAL20",
    });
    expect(mail.html).toContain('colspan="2"');
    expect(mail.html).toContain("overflow-wrap:anywhere");
    expect(mail.html).not.toContain("word-break:break-all");
    expect(mail.html).toContain("https://go.acme.example.com/r/visualstudio");
    expect(mail.text).toContain("Short link: https://go.acme.example.com/r/visualstudio");
    expect(mail.text).toContain("Code for your audience: VISUAL20");
  });
});
