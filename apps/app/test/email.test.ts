import type { SendMailOptions } from "nodemailer";
import { describe, expect, it } from "vitest";
import { createMailer, type MailTransport, smtpTransportOptions } from "~/server/email/mailer";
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
