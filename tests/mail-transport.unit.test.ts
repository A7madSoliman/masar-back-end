import net from "node:net";
import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { describe, expect, it, vi } from "vitest";
import { envSchema } from "../src/config/env.js";
import {
  buildCorporateInviteEmail,
  buildEmailVerificationOtpEmail,
  buildInquiryAutoReplyEmail,
  buildInquiryOpsNotificationEmail,
  buildPasswordResetOtpEmail,
} from "../src/services/mail/mail-templates.js";
import {
  computeSmtpTimeouts,
  createConsoleMailTransport,
  createNodemailerMailTransport,
  createSmtpMailTransport,
  redactMailError,
} from "../src/services/mail/mail-transport.js";
import {
  assertSafeEmailAddress,
  buildCorporateInviteUrl,
  escapeHtml,
  escapeHtmlMultiline,
  isValidEmailFrom,
  parseEmailFrom,
  resolveRequestLocale,
  sanitizeEmailHeader,
} from "../src/utils/email-sanitize.js";

const VALID_BASE_PROD_ENV = {
  NODE_ENV: "production",
  PORT: "4000",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/masar",
  FRONTEND_ORIGIN: "https://masar.example",
  JWT_SECRET: "prod-jwt-secret-high-entropy-value-9876543210",
  JWT_EXPIRES_IN: "7d",
  OTP_PEPPER: "prod-otp-pepper-high-entropy-value-9876543210",
};

describe("BE-007 Mail Sanitization, MIME Transport & Templates", () => {
  it("escapes HTML entities and sanitizes headers and addresses", () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;",
    );
    expect(escapeHtmlMultiline("Line 1\r\n<b>Line 2</b>\nLine 3")).toBe(
      "Line 1<br />&lt;b&gt;Line 2&lt;/b&gt;<br />Line 3",
    );
    expect(sanitizeEmailHeader("Hello\r\nBcc: evil@example.com\0!")).toBe(
      "Hello Bcc: evil@example.com !",
    );

    expect(assertSafeEmailAddress("  User@Example.COM ")).toBe(
      "user@example.com",
    );
    for (const badEmail of [
      "",
      "user@example.com\r\nBcc: evil@example.com",
      "user@example.com\0",
      "Alice <user@example.com>",
      "not-an-email",
    ]) {
      expect(() => assertSafeEmailAddress(badEmail)).toThrow();
    }

    expect(parseEmailFrom("MASAR Concierge <no-reply@masar.example>")).toEqual({
      name: "MASAR Concierge",
      address: "no-reply@masar.example",
    });
    expect(parseEmailFrom("no-reply@masar.example")).toEqual({
      address: "no-reply@masar.example",
    });
    expect(isValidEmailFrom("Bad\r\nSender <a@b.co>")).toBe(false);
    expect(isValidEmailFrom("not-a-sender")).toBe(false);
  });

  it("resolves Accept-Language with RFC-9110 q-values and defaults to ar", () => {
    expect(resolveRequestLocale(undefined)).toBe("ar");
    expect(resolveRequestLocale("de-DE,it;q=0.8")).toBe("ar");
    expect(resolveRequestLocale("fr-FR,fr;q=0.9,en;q=0.8")).toBe("fr");
    expect(resolveRequestLocale("en-US;q=0.5, ar-EG;q=0.9")).toBe("ar");
    expect(resolveRequestLocale("ar;q=0, en-GB;q=0.7")).toBe("en");
    expect(resolveRequestLocale("ar-EG", "fr")).toBe("fr");
  });

  it("builds corporate invite URLs aligned with /[locale]/dashboard/accept-invite?token=...", () => {
    const rawToken = "a".repeat(64);
    expect(
      buildCorporateInviteUrl("https://masar.example/", "ar", rawToken),
    ).toBe(
      `https://masar.example/ar/dashboard/accept-invite?token=${rawToken}`,
    );
    expect(
      buildCorporateInviteUrl("http://localhost:3000", "fr", "tok+1/2="),
    ).toBe(
      "http://localhost:3000/fr/dashboard/accept-invite?token=tok%2B1%2F2%3D",
    );
    expect(() =>
      buildCorporateInviteUrl("javascript:alert(1)", "en", rawToken),
    ).toThrow();
  });

  it("renders RTL Arabic and LTR EN/FR templates with escaping and zero reflection in auto-reply", () => {
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const verifyAr = buildEmailVerificationOtpEmail({
      code: "482910",
      expiresAt,
      locale: "ar",
    });
    expect(verifyAr.html).toContain('<html lang="ar" dir="rtl">');
    expect(verifyAr.html).toContain('dir="ltr"');
    expect(verifyAr.text).toContain("482910");

    const resetFr = buildPasswordResetOtpEmail({
      code: "910283",
      expiresAt,
      locale: "fr",
    });
    expect(resetFr.html).toContain('<html lang="fr" dir="ltr">');
    expect(resetFr.text).toContain("910283");

    const xssOrg = `<img src=x onerror="alert(1)"> & Co\r\nBcc: evil@example.com`;
    const inviteEn = buildCorporateInviteEmail({
      organizationName: xssOrg,
      role: "admin",
      inviteUrl:
        "https://masar.example/en/dashboard/accept-invite?token=abc123",
      expiresAt,
      isResend: true,
      locale: "en",
    });
    expect(inviteEn.subject).not.toMatch(/[\r\n]/);
    expect(inviteEn.html).not.toContain("<img src=x");
    expect(inviteEn.html).toContain(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Co",
    );
    expect(inviteEn.html).toContain(
      "https://masar.example/en/dashboard/accept-invite?token=abc123",
    );

    const opsEmail = buildInquiryOpsNotificationEmail({
      reference: "INQ-20261229-0001",
      topic: "corporate",
      fullName: `Nadia <script>alert(1)</script>`,
      email: "nadia@company.example",
      phone: "+201001234567",
      message: `Hello\n<b>Quote</b> & 'details'`,
      locale: "ar",
    });
    expect(opsEmail.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(opsEmail.html).toContain(
      "&lt;b&gt;Quote&lt;/b&gt; &amp; &#39;details&#39;",
    );
    expect(opsEmail.html).toContain("Hello<br />");

    const autoReplyAr = buildInquiryAutoReplyEmail({
      reference: "INQ-20261229-0001",
      topic: "corporate",
      locale: "ar",
    });
    expect(autoReplyAr.html).toContain('<html lang="ar" dir="rtl">');
    expect(autoReplyAr.html).toContain("INQ-20261229-0001");
    expect(autoReplyAr.html).toContain("الشركات");
    expect(autoReplyAr.text).toContain("INQ-20261229-0001");
  });

  it("emits valid RFC-5322 MIME multipart emails via streamTransport and neutralizes CRLF injection", async () => {
    const rawStreamTransporter = nodemailer.createTransport({
      streamTransport: true,
      buffer: true,
      newline: "unix",
    });

    const sendSpy = vi.spyOn(rawStreamTransporter, "sendMail");
    const transport = createNodemailerMailTransport(rawStreamTransporter, {
      from: "MASAR <no-reply@masar.example>",
      provider: "custom",
    });

    const opsTemplate = buildInquiryOpsNotificationEmail({
      reference: "INQ-20261229-0042",
      topic: "general",
      fullName: "Eve\r\nBcc: attacker@evil.example",
      email: "eve@customer.example",
      phone: "+201005551234",
      message: "Need airport transfer for 3 guests.",
      locale: "ar",
    });

    const result = await transport.send({
      to: "concierge@masar.example",
      replyTo: "eve@customer.example",
      subject: opsTemplate.subject,
      text: opsTemplate.text,
      html: opsTemplate.html,
    });

    expect(result.provider).toBe("custom");
    const sendReturn = (await sendSpy.mock.results[0]?.value) as {
      message: Buffer;
    };
    const rawMime = sendReturn.message.toString("utf8");

    expect(rawMime).toContain("From: MASAR <no-reply@masar.example>");
    expect(rawMime).toContain("To: concierge@masar.example");
    expect(rawMime).toContain("Reply-To: eve@customer.example");
    expect(rawMime).toContain("Content-Type: multipart/alternative;");
    expect(rawMime).toContain("text/plain");
    expect(rawMime).toContain("text/html");
    // Ensure attacker header was NOT injected in the RFC-5322 header block OR as a raw line in the body
    const headerBlock = rawMime.split("\n\n")[0] ?? "";
    expect(headerBlock).not.toMatch(/^Bcc:/im);
    expect(rawMime).not.toMatch(/^Bcc:/im);

    await transport.close();

    // Verify jsonTransport envelope
    const jsonTransporter = nodemailer.createTransport({ jsonTransport: true });
    const jsonSpy = vi.spyOn(jsonTransporter, "sendMail");
    const jsonTransport = createNodemailerMailTransport(jsonTransporter, {
      from: "MASAR <no-reply@masar.example>",
      provider: "custom",
    });
    await jsonTransport.send({
      to: "admin@company.example",
      subject: "Test envelope",
      text: "Hello",
      html: "<p>Hello</p>",
    });
    const jsonResult = (await jsonSpy.mock.results[0]?.value) as {
      envelope: { from: string; to: string[] };
      message: string;
    };
    expect(jsonResult.envelope).toEqual({
      from: "no-reply@masar.example",
      to: ["admin@company.example"],
    });
    expect(JSON.parse(jsonResult.message)).toMatchObject({
      to: [{ address: "admin@company.example", name: "" }],
      subject: "Test envelope",
    });
    await jsonTransport.close();
  });

  it("creates SMTP transporter lazily without calling verify() and enforces bounded timeouts", async () => {
    expect(computeSmtpTimeouts(10_000)).toEqual({
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    expect(computeSmtpTimeouts(55_000)).toEqual({
      connectionTimeout: 55_000,
      greetingTimeout: 55_000,
      socketTimeout: 60_000,
    });

    const mockVerify = vi.fn();
    const mockClose = vi.fn();
    const mockSendMail = vi.fn().mockResolvedValue({ messageId: "<msg-1>" });
    const createSpy = vi.spyOn(nodemailer, "createTransport").mockReturnValue({
      sendMail: mockSendMail,
      verify: mockVerify,
      close: mockClose,
    } as unknown as Transporter);

    try {
      const smtp = createSmtpMailTransport({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        user: "smtp-user",
        pass: "SuperStrongSmtpSecret9876",
        timeoutMs: 12_000,
        from: "MASAR <no-reply@masar.example>",
      });

      // Zero sockets or verify() calls before first send()
      expect(createSpy).not.toHaveBeenCalled();
      expect(mockVerify).not.toHaveBeenCalled();

      await smtp.close();
      expect(mockClose).not.toHaveBeenCalled();

      const res = await smtp.send({
        to: "recipient@example.com",
        subject: "Lazy send",
        text: "Hi",
        html: "<p>Hi</p>",
      });
      expect(res).toEqual({ messageId: "<msg-1>", provider: "smtp" });
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pool: false,
          family: 4,
          host: "smtp.example.com",
          port: 587,
          secure: false,
          requireTLS: true,
          connectionTimeout: 12_000,
          greetingTimeout: 12_000,
          socketTimeout: 18_000,
          dnsTimeout: 12_000,
          auth: { user: "smtp-user", pass: "SuperStrongSmtpSecret9876" },
        }),
      );
      expect(mockVerify).not.toHaveBeenCalled();

      await smtp.close();
      await smtp.close();
      expect(mockClose).toHaveBeenCalledTimes(1);
    } finally {
      createSpy.mockRestore();
    }
  });

  it("enforces requireTLS in production and authenticated STARTTLS, allows unauthenticated dev Mailpit, and aborts before AUTH without STARTTLS", async () => {
    const createSpy = vi.spyOn(nodemailer, "createTransport").mockReturnValue({
      sendMail: vi.fn().mockResolvedValue({ messageId: "<msg-tls>" }),
      close: vi.fn(),
    } as unknown as Transporter);

    try {
      const prodUnauth = createSmtpMailTransport({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        timeoutMs: 5_000,
        from: "MASAR <no-reply@masar.example>",
        nodeEnv: "production",
      });
      await prodUnauth.send({
        to: "a@example.com",
        subject: "Prod",
        text: "Hi",
        html: "<p>Hi</p>",
      });
      expect(createSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ secure: false, requireTLS: true }),
      );

      const devAuth = createSmtpMailTransport({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        user: "dev-user",
        pass: "DevPass12345!",
        timeoutMs: 5_000,
        from: "MASAR <no-reply@masar.example>",
        nodeEnv: "development",
      });
      await devAuth.send({
        to: "a@example.com",
        subject: "Dev auth",
        text: "Hi",
        html: "<p>Hi</p>",
      });
      expect(createSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ secure: false, requireTLS: true }),
      );

      const devMailpit = createSmtpMailTransport({
        host: "127.0.0.1",
        port: 1025,
        secure: false,
        timeoutMs: 5_000,
        from: "MASAR <no-reply@masar.local>",
        nodeEnv: "development",
      });
      await devMailpit.send({
        to: "a@example.com",
        subject: "Mailpit",
        text: "Hi",
        html: "<p>Hi</p>",
      });
      expect(createSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ secure: false, requireTLS: false }),
      );

      const implicitTls = createSmtpMailTransport({
        host: "smtp.example.com",
        port: 465,
        secure: true,
        user: "prod-user",
        pass: "ProdPass12345!",
        timeoutMs: 5_000,
        from: "MASAR <no-reply@masar.example>",
        nodeEnv: "production",
      });
      await implicitTls.send({
        to: "a@example.com",
        subject: "SMTPS",
        text: "Hi",
        html: "<p>Hi</p>",
      });
      expect(createSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ secure: true, requireTLS: false }),
      );
    } finally {
      createSpy.mockRestore();
    }

    // Real in-process plaintext TCP SMTP server that does NOT advertise STARTTLS
    const receivedCommands: string[] = [];
    const server = net.createServer((socket) => {
      socket.write("220 fake-smtp.local ESMTP Ready\r\n");
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          receivedCommands.push(line);
          const upper = line.toUpperCase();
          if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
            socket.write("250-fake-smtp.local\r\n250 AUTH PLAIN LOGIN\r\n");
          } else if (upper.startsWith("QUIT")) {
            socket.write("221 Bye\r\n");
            socket.end();
          } else {
            socket.write("250 OK\r\n");
          }
        }
      });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const secretPass = "SuperSecretNeverTransmit123";
    const smtp = createSmtpMailTransport({
      host: "127.0.0.1",
      port,
      secure: false,
      user: "masar-user",
      pass: secretPass,
      timeoutMs: 3_000,
      from: "MASAR <no-reply@masar.example>",
      nodeEnv: "production",
    });

    try {
      await expect(
        smtp.send({
          to: "victim@example.com",
          subject: "Should abort",
          text: "Sensitive body",
          html: "<p>Sensitive body</p>",
        }),
      ).rejects.toThrow();

      const transcript = receivedCommands.join("\n");
      expect(transcript.toUpperCase()).not.toContain("AUTH");
      expect(transcript).not.toContain(secretPass);
      expect(transcript).not.toContain(
        Buffer.from(`\0masar-user\0${secretPass}`).toString("base64"),
      );
      expect(transcript).not.toContain("MAIL FROM");
    } finally {
      await smtp.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("never leaks OTP codes, invite tokens, or SMTP passwords in console logs or redacted errors", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const devConsole = createConsoleMailTransport({
        nodeEnv: "development",
        from: "MASAR <no-reply@masar.local>",
      });
      await devConsole.send({
        to: "user@example.com",
        subject: "Your MASAR verification code",
        text: "OTP 731924 https://masar.example/ar/dashboard/accept-invite?token=SECRET_TOKEN_XYZ",
        html: "<p>731924 SECRET_TOKEN_XYZ</p>",
      });

      const logged = JSON.stringify(infoSpy.mock.calls);
      expect(logged).toContain("mail_console_dispatch");
      expect(logged).not.toContain("731924");
      expect(logged).not.toContain("SECRET_TOKEN_XYZ");
      expect(logged).not.toContain("user@example.com");

      const prodConsole = createConsoleMailTransport({
        nodeEnv: "production",
        from: "MASAR <no-reply@masar.local>",
      });
      await prodConsole.send({
        to: "user@example.com",
        subject: "Sensitive",
        text: "SECRET_TOKEN_XYZ",
        html: "<p>SECRET_TOKEN_XYZ</p>",
      });
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(
        "SECRET_TOKEN_XYZ",
      );

      const redacted = redactMailError({
        name: "Error",
        code: "EAUTH",
        responseCode: 535,
        message: "AUTH PLAIN dXNlcm5hbWU6c2VjcmV0 password=MyRawPassword123",
      });
      expect(redacted).toEqual({
        errorName: "Error",
        errorCode: "EAUTH",
        responseCode: 535,
        errorMessage: "AUTH PLAIN [REDACTED] password=[REDACTED]",
      });
      expect(JSON.stringify(redacted)).not.toContain("MyRawPassword123");
      expect(JSON.stringify(redacted)).not.toContain("dXNlcm5hbWU6c2VjcmV0");
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("validates the complete EMAIL_PROVIDER and SMTP_* envSchema matrix", () => {
    // Default console mode passes in production without any SMTP variables
    const prodConsole = envSchema.safeParse(VALID_BASE_PROD_ENV);
    expect(prodConsole.success).toBe(true);
    if (prodConsole.success) {
      expect(prodConsole.data.EMAIL_PROVIDER).toBe("console");
      expect(prodConsole.data.SMTP_PORT).toBe(587);
      expect(prodConsole.data.SMTP_SECURE).toBe(false);
    }

    // Valid SMTP config in production with port 465 defaults SMTP_SECURE=true
    const validSmtp = envSchema.safeParse({
      ...VALID_BASE_PROD_ENV,
      EMAIL_PROVIDER: "smtp",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "465",
      SMTP_USER: "apikey",
      SMTP_PASS: "RealHighEntropySmtpPass_2026!",
      SMTP_TIMEOUT_MS: "10000",
      EMAIL_FROM: "MASAR <no-reply@masar.example>",
      INQUIRY_NOTIFY_EMAIL: "Concierge@Masar.Example",
      INQUIRY_CORPORATE_EMAIL: "Corp@Masar.Example",
    });
    expect(validSmtp.success).toBe(true);
    if (validSmtp.success) {
      expect(validSmtp.data.SMTP_SECURE).toBe(true);
      expect(validSmtp.data.INQUIRY_NOTIFY_EMAIL).toBe(
        "concierge@masar.example",
      );
      expect(validSmtp.data.INQUIRY_CORPORATE_EMAIL).toBe("corp@masar.example");
    }

    // Explicit SMTP_SECURE="false" (and whitespace/case variants) parses to boolean false (not coerced truthy!)
    for (const rawFalse of ["false", " FALSE ", "False"]) {
      const explicitInsecure = envSchema.safeParse({
        ...VALID_BASE_PROD_ENV,
        NODE_ENV: "development",
        EMAIL_PROVIDER: "smtp",
        SMTP_HOST: "localhost",
        SMTP_PORT: "465",
        SMTP_SECURE: rawFalse,
        EMAIL_FROM: "no-reply@masar.local",
        INQUIRY_NOTIFY_EMAIL: "ops@masar.local",
      });
      expect(explicitInsecure.success).toBe(true);
      if (explicitInsecure.success) {
        expect(explicitInsecure.data.SMTP_SECURE).toBe(false);
      }
    }

    // Explicit SMTP_SECURE="true" (trimmed/case-insensitive) overrides port 587 default; non-boolean strings fail
    const explicitSecure = envSchema.safeParse({
      ...VALID_BASE_PROD_ENV,
      NODE_ENV: "development",
      EMAIL_PROVIDER: "smtp",
      SMTP_HOST: "localhost",
      SMTP_PORT: "587",
      SMTP_SECURE: " TRUE ",
      EMAIL_FROM: "no-reply@masar.local",
      INQUIRY_NOTIFY_EMAIL: "ops@masar.local",
    });
    expect(explicitSecure.success).toBe(true);
    if (explicitSecure.success) {
      expect(explicitSecure.data.SMTP_SECURE).toBe(true);
    }

    for (const badSecure of ["1", "0", "yes", "no"]) {
      expect(
        envSchema.safeParse({
          ...VALID_BASE_PROD_ENV,
          NODE_ENV: "development",
          SMTP_SECURE: badSecure,
        }).success,
      ).toBe(false);
    }

    // Missing required SMTP vars when EMAIL_PROVIDER=smtp
    expect(
      envSchema.safeParse({
        ...VALID_BASE_PROD_ENV,
        EMAIL_PROVIDER: "smtp",
      }).success,
    ).toBe(false);

    // Paired SMTP_USER / SMTP_PASS required
    expect(
      envSchema.safeParse({
        ...VALID_BASE_PROD_ENV,
        NODE_ENV: "development",
        EMAIL_PROVIDER: "smtp",
        SMTP_HOST: "smtp.example.com",
        SMTP_USER: "only-user",
        EMAIL_FROM: "no-reply@masar.local",
        INQUIRY_NOTIFY_EMAIL: "ops@masar.local",
      }).success,
    ).toBe(false);

    // Production SMTP rejects missing creds and placeholder passwords
    for (const badPass of [
      undefined,
      "replace-with-smtp-password",
      "changeme",
      "aaaaaaaaaaaa",
    ]) {
      expect(
        envSchema.safeParse({
          ...VALID_BASE_PROD_ENV,
          EMAIL_PROVIDER: "smtp",
          SMTP_HOST: "smtp.example.com",
          SMTP_USER: "apikey",
          SMTP_PASS: badPass,
          EMAIL_FROM: "MASAR <no-reply@masar.example>",
          INQUIRY_NOTIFY_EMAIL: "ops@masar.example",
        }).success,
      ).toBe(false);
    }

    // Timeout bounds and CRLF in EMAIL_FROM rejected
    expect(
      envSchema.safeParse({
        ...VALID_BASE_PROD_ENV,
        SMTP_TIMEOUT_MS: "999",
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        ...VALID_BASE_PROD_ENV,
        SMTP_TIMEOUT_MS: "60001",
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        ...VALID_BASE_PROD_ENV,
        EMAIL_FROM: "MASAR\r\nBcc:evil@example.com <a@b.co>",
      }).success,
    ).toBe(false);
  });
});
