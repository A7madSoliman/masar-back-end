import nodemailer from "nodemailer";
import type { SendMailOptions } from "nodemailer";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import { createNodemailerMailTransport } from "../src/services/mail/mail-transport.js";
import type { MailTransport } from "../src/services/mail/mail-transport.js";
import { hashPassword } from "../src/utils/crypto.js";
import { signAuthToken } from "../src/utils/jwt.js";
import { inquiryReferenceCounterScope } from "../src/utils/references.js";

const TEST_DOMAIN = "@inquiry-test.example";
const FIXED_NOW = new Date("2099-06-15T12:00:00.000Z");
const FIXED_SCOPE = inquiryReferenceCounterScope(FIXED_NOW);
const OPS_GENERAL = "ops-general@masar-test.example";
const OPS_CORP = "ops-corp@masar-test.example";

interface CapturedMime {
  raw: string;
  to: string[];
  from: string;
}

function decodeQuotedPrintable(raw: string): string {
  return raw
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}

function createCapturingStreamTransport() {
  const sent: CapturedMime[] = [];
  const rawTransporter = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "unix",
  });
  const originalSendMail = rawTransporter.sendMail.bind(rawTransporter);
  rawTransporter.sendMail = (async (options: SendMailOptions) => {
    const info = await originalSendMail(options);
    sent.push({
      raw: (info.message as Buffer).toString("utf8"),
      to: (info.envelope.to ?? []).map(String),
      from: String(info.envelope.from ?? ""),
    });
    return info;
  }) as typeof rawTransporter.sendMail;

  const transport = createNodemailerMailTransport(rawTransporter, {
    from: "MASAR <no-reply@masar-test.example>",
    provider: "custom",
  });
  return { sent, transport };
}

function buildCookie(userId: string, tokenVersion = 0): string {
  const token = signAuthToken(
    { sub: userId, tokenVersion },
    { secret: env.JWT_SECRET, expiresIn: "1h" },
  );
  return `${env.COOKIE_NAME}=${token}`;
}

async function cleanupFixtures() {
  await prisma.inquiry.deleteMany({
    where: {
      OR: [
        { email: { endsWith: TEST_DOMAIN } },
        { reference: { startsWith: "INQ-20990615-" } },
      ],
    },
  });
  await prisma.referenceCounter.deleteMany({ where: { scope: FIXED_SCOPE } });
  await prisma.verificationToken.deleteMany({
    where: { email: { endsWith: TEST_DOMAIN } },
  });
  await prisma.organizationMember.deleteMany({
    where: { invitedEmail: { endsWith: TEST_DOMAIN } },
  });
  await prisma.organization.deleteMany({
    where: { name: "Inquiry Test Corp" },
  });
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_DOMAIN } },
  });
}

describe("BE-007 Contact Inquiries API & End-to-End Mail Wiring", () => {
  beforeEach(async () => {
    await cleanupFixtures();
  });

  afterAll(async () => {
    await cleanupFixtures();
    await disconnectPrisma();
  });

  it("creates anonymous general and corporate inquiries with E.164 normalization and sequential references", async () => {
    const capture = createCapturingStreamTransport();
    const testApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      frontendOrigin: "https://masar.example",
      mail: { transport: capture.transport },
      inquiries: {
        now: () => FIXED_NOW,
        notifyEmail: OPS_GENERAL,
        corporateNotifyEmail: OPS_CORP,
      },
    });

    const first = await request(testApp)
      .post("/api/v1/inquiries")
      .set("Accept-Language", "en-US,en;q=0.9")
      .send({
        topic: "general",
        fullName: "  Nadia Mansour  ",
        email: `  NADIA${TEST_DOMAIN}  `,
        phone: "٠٠٢٠ (١٠٠) ١٢٣-٤٥٦٧",
        message: "Hello MASAR team,\r\nI need a chauffeur for Cairo airport.",
      });

    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      status: "success",
      data: {
        inquiry: {
          id: expect.any(String),
          reference: "INQ-20990615-0001",
          topic: "general",
          status: "new",
          locale: "en",
          createdAt: FIXED_NOW.toISOString(),
        },
      },
    });
    expect(first.body.data.inquiry.userId).toBeUndefined();
    expect(first.body.data.inquiry.notificationStatus).toBeUndefined();

    const storedFirst = await prisma.inquiry.findUniqueOrThrow({
      where: { id: first.body.data.inquiry.id },
    });
    expect(storedFirst.userId).toBeNull();
    expect(storedFirst.email).toBe(`nadia${TEST_DOMAIN}`);
    expect(storedFirst.countryCode).toBeNull();
    expect(storedFirst.phone).toBe("+201001234567");
    expect(storedFirst.message).toBe(
      "Hello MASAR team,\nI need a chauffeur for Cairo airport.",
    );
    expect(storedFirst.notificationStatus).toBe("sent");
    expect(storedFirst.notifiedAt).not.toBeNull();

    // Ops notification + static auto-reply (zero raw message reflection)
    expect(capture.sent).toHaveLength(2);
    const opsGeneral = capture.sent.find((m) => m.to.includes(OPS_GENERAL))!;
    const replyGeneral = capture.sent.find((m) =>
      m.to.includes(`nadia${TEST_DOMAIN}`),
    )!;
    expect(opsGeneral.raw).toContain(`Reply-To: nadia${TEST_DOMAIN}`);
    expect(opsGeneral.raw).toContain("INQ-20990615-0001");
    expect(replyGeneral.raw).toContain("INQ-20990615-0001");
    expect(replyGeneral.raw).not.toContain("chauffeur for Cairo airport");
    expect(replyGeneral.raw).not.toContain("Nadia Mansour");

    // Second inquiry: corporate topic + explicit Arabic locale + countryCode
    capture.sent.length = 0;
    const second = await request(testApp)
      .post("/api/v1/inquiries")
      .set("Accept-Language", "fr-FR")
      .send({
        topic: "corporate",
        fullName: "Omar Farouk",
        email: `omar${TEST_DOMAIN}`,
        countryCode: "+20",
        phone: "+20 100 555 8899",
        message: "نرغب في عرض أسعار شهري لفريق الشركة في القاهرة.",
        locale: "ar",
      });

    expect(second.status).toBe(201);
    expect(second.body.data.inquiry.reference).toBe("INQ-20990615-0002");
    expect(second.body.data.inquiry.locale).toBe("ar");

    const storedSecond = await prisma.inquiry.findUniqueOrThrow({
      where: { id: second.body.data.inquiry.id },
    });
    expect(storedSecond.countryCode).toBe("+20");

    const opsCorp = capture.sent.find((m) => m.to.includes(OPS_CORP))!;
    const replyAr = capture.sent.find((m) =>
      m.to.includes(`omar${TEST_DOMAIN}`),
    )!;
    expect(opsCorp).toBeDefined();
    expect(replyAr.raw).toContain('dir=3D"rtl"');
    expect(replyAr.raw).toContain("INQ-20990615-0002");
    // Ensure corporate inquiry did NOT go to general inbox
    expect(capture.sent.some((m) => m.to.includes(OPS_GENERAL))).toBe(false);
  });

  it("links optional authenticated userId and degrades gracefully on invalid/expired cookies", async () => {
    const user = await prisma.user.create({
      data: {
        email: `auth-user${TEST_DOMAIN}`,
        fullName: "Tarek Linked",
        emailVerifiedAt: new Date(),
      },
    });
    const testApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      inquiries: {
        now: () => FIXED_NOW,
        inquiryDispatcher: async () => ({
          status: "skipped",
          notifiedAt: null,
        }),
      },
    });

    const authedRes = await request(testApp)
      .post("/api/v1/inquiries")
      .set("Cookie", buildCookie(user.id, user.tokenVersion))
      .send({
        fullName: "Tarek Linked",
        email: `auth-user${TEST_DOMAIN}`,
        phone: "+201005550001",
        message: "Authenticated inquiry linking check.",
      });
    expect(authedRes.status).toBe(201);
    const authedRow = await prisma.inquiry.findUniqueOrThrow({
      where: { id: authedRes.body.data.inquiry.id },
    });
    expect(authedRow.userId).toBe(user.id);

    // Invalid / expired cookie still succeeds publicly as anonymous
    const expiredToken = signAuthToken(
      { sub: user.id, tokenVersion: user.tokenVersion + 5 },
      { secret: env.JWT_SECRET, expiresIn: "1h" },
    );
    const staleRes = await request(testApp)
      .post("/api/v1/inquiries")
      .set("Cookie", `${env.COOKIE_NAME}=${expiredToken}`)
      .send({
        fullName: "Anon Fallback",
        email: `anon${TEST_DOMAIN}`,
        phone: "+201005550002",
        message: "Expired cookie should still succeed publicly.",
      });
    expect(staleRes.status).toBe(201);
    const staleRow = await prisma.inquiry.findUniqueOrThrow({
      where: { id: staleRes.body.data.inquiry.id },
    });
    expect(staleRow.userId).toBeNull();
  });

  it("rejects unknown fields and enforces strict inquiry validation matrix", async () => {
    const testApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      inquiries: {
        now: () => FIXED_NOW,
        inquiryDispatcher: async () => ({
          status: "skipped",
          notifiedAt: null,
        }),
      },
    });

    const valid = {
      topic: "general",
      fullName: "Salma Adel",
      email: `salma${TEST_DOMAIN}`,
      phone: "+201001234567",
      message: "Valid inquiry message with enough length.",
    };

    // Mass-assignment / strict unknown fields rejected
    for (const extra of [
      { userId: "20000000-0000-4000-8000-000000000099" },
      { status: "archived" },
      { reference: "INQ-20990615-9999" },
      { id: "20000000-0000-4000-8000-000000000098" },
    ]) {
      const res = await request(testApp)
        .post("/api/v1/inquiries")
        .send({ ...valid, ...extra });
      expect(res.status).toBe(400);
      expect(res.body.data.code).toBe("VALIDATION_ERROR");
    }

    // Invalid field matrix
    const invalidCases: Array<Record<string, unknown>> = [
      { fullName: "AB" },
      { fullName: "A".repeat(81) },
      { fullName: "Eve\r\nBcc: evil@example.com" },
      { fullName: "Eve\nLine2" },
      { fullName: "Nadia <script>alert(1)</script>" },
      { fullName: "Nadia123" },
      { fullName: "Nadia😀" },
      { fullName: "Nadia\tAdel" },
      { email: "not-an-email" },
      { phone: "01001234567" }, // missing + or 00
      { phone: "+1234567" }, // 7 digits
      { phone: "+1234567890123456" }, // 16 digits
      { phone: "+20abc1234567" },
      { countryCode: "+" }, // bare "+" rejected
      { countryCode: "+0" },
      { countryCode: "+12345" },
      { message: "Too short" }, // 9 chars
      { message: "x".repeat(2001) },
      { message: "Hello world\u0007with bell control" },
      { message: "Hello world\u0000with null byte" },
      { locale: "de" },
      { topic: "billing" },
    ];

    for (const patch of invalidCases) {
      const res = await request(testApp)
        .post("/api/v1/inquiries")
        .send({ ...valid, ...patch });
      expect(res.status, `expected 400 for ${JSON.stringify(patch)}`).toBe(400);
      expect(res.body.data.code).toBe("VALIDATION_ERROR");
    }

    // Boundary pass: 3-char name, 80-char name, 10-char message, 2000-char message
    const boundaryMin = await request(testApp)
      .post("/api/v1/inquiries")
      .send({ ...valid, fullName: "Ali", message: "1234567890" });
    expect(boundaryMin.status).toBe(201);

    const boundaryMax = await request(testApp)
      .post("/api/v1/inquiries")
      .send({
        ...valid,
        email: `salma-max${TEST_DOMAIN}`,
        fullName: "A".repeat(80),
        message: "M".repeat(2000),
      });
    expect(boundaryMax.status).toBe(201);

    const normalizedNameRes = await request(testApp)
      .post("/api/v1/inquiries")
      .send({
        ...valid,
        email: `normalized-name${TEST_DOMAIN}`,
        fullName: "E\u0301lodie Lefèvre",
        message: "Please normalize and store this supported name.",
      });
    expect(normalizedNameRes.status).toBe(201);
    const normalizedInquiry = await prisma.inquiry.findUniqueOrThrow({
      where: { id: normalizedNameRes.body.data.inquiry.id },
      select: { fullName: true },
    });
    expect(normalizedInquiry.fullName).toBe("Élodie Lefèvre");
  });

  it("counts inquiry message length by Unicode code points to match PostgreSQL length()", async () => {
    const testApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      inquiries: {
        now: () => FIXED_NOW,
        inquiryDispatcher: async () => ({
          status: "skipped",
          notifiedAt: null,
        }),
      },
    });

    const fiveEmojis = "😀😀😀😀😀";
    expect(fiveEmojis.length).toBe(10); // UTF-16 code units
    expect([...fiveEmojis].length).toBe(5); // Unicode code points

    const rejected = await request(testApp)
      .post("/api/v1/inquiries")
      .send({
        fullName: "Emoji Test",
        email: `emoji-short${TEST_DOMAIN}`,
        phone: "+201001234567",
        message: fiveEmojis,
      });
    expect(rejected.status).toBe(400);
    expect(rejected.body.data.code).toBe("VALIDATION_ERROR");

    const persistedShort = await prisma.inquiry.findFirst({
      where: { email: `emoji-short${TEST_DOMAIN}` },
    });
    expect(persistedShort).toBeNull();

    const accepted = await request(testApp)
      .post("/api/v1/inquiries")
      .send({
        fullName: "Emoji Test",
        email: `emoji-ok${TEST_DOMAIN}`,
        phone: "+201001234567",
        message: "😀".repeat(10),
      });
    expect(accepted.status).toBe(201);
  });

  it("enforces dual IP and per-email rate limits (429 RATE_LIMIT_EXCEEDED)", async () => {
    const rateApp = createApp({
      nodeEnv: "test",
      trustProxy: 1,
      enableRateLimit: true,
      rateLimit: {
        windowMs: 60_000,
        baselineLimit: 100,
        inquiryLimit: 5,
        inquiryEmailLimit: 2,
      },
      inquiries: {
        now: () => FIXED_NOW,
        inquiryDispatcher: async () => ({
          status: "skipped",
          notifiedAt: null,
        }),
      },
    });

    const basePayload = {
      fullName: "Rate Test",
      phone: "+201005551111",
      message: "Checking dual rate limiting controls.",
    };

    // Per-email limit across distinct IPs
    const e1 = await request(rateApp)
      .post("/api/v1/inquiries")
      .set("X-Forwarded-For", "198.51.100.1")
      .send({ ...basePayload, email: `same${TEST_DOMAIN}` });
    const e2 = await request(rateApp)
      .post("/api/v1/inquiries")
      .set("X-Forwarded-For", "198.51.100.2")
      .send({ ...basePayload, email: `SAME${TEST_DOMAIN}` });
    const e3 = await request(rateApp)
      .post("/api/v1/inquiries")
      .set("X-Forwarded-For", "198.51.100.3")
      .send({ ...basePayload, email: `same${TEST_DOMAIN}` });

    expect(e1.status).toBe(201);
    expect(e2.status).toBe(201);
    expect(e3.status).toBe(429);
    expect(e3.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

    // Different email from same IP still allowed until IP limit (5)
    const e4 = await request(rateApp)
      .post("/api/v1/inquiries")
      .set("X-Forwarded-For", "198.51.100.4")
      .send({ ...basePayload, email: `other${TEST_DOMAIN}` });
    expect(e4.status).toBe(201);

    // Exhaust IP limit from a fresh IP
    for (let i = 0; i < 5; i += 1) {
      const res = await request(rateApp)
        .post("/api/v1/inquiries")
        .set("X-Forwarded-For", "203.0.113.10")
        .send({ ...basePayload, email: `ip-${i}${TEST_DOMAIN}` });
      expect(res.status).toBe(201);
    }
    const ipBlocked = await request(rateApp)
      .post("/api/v1/inquiries")
      .set("X-Forwarded-For", "203.0.113.10")
      .send({ ...basePayload, email: `ip-final${TEST_DOMAIN}` });
    expect(ipBlocked.status).toBe(429);
    expect(ipBlocked.body.data.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("allocates unique sequential references under 5 concurrent submissions and returns 503 when exhausted", async () => {
    const dispatchSpy = vi.fn(async () => ({
      status: "skipped" as const,
      notifiedAt: null,
    }));
    const testApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      inquiries: {
        now: () => FIXED_NOW,
        inquiryDispatcher: dispatchSpy,
      },
    });

    const concurrentNames = [
      "Concurrent Alpha",
      "Concurrent Bravo",
      "Concurrent Charlie",
      "Concurrent Delta",
      "Concurrent Echo",
    ];

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        request(testApp)
          .post("/api/v1/inquiries")
          .send({
            fullName: concurrentNames[idx],
            email: `concurrent-${idx}${TEST_DOMAIN}`,
            phone: "+201005559999",
            message: `Concurrent submission test number ${idx}.`,
          }),
      ),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);
    const refs = responses.map((r) => r.body.data.inquiry.reference).sort();
    expect(refs).toEqual([
      "INQ-20990615-0001",
      "INQ-20990615-0002",
      "INQ-20990615-0003",
      "INQ-20990615-0004",
      "INQ-20990615-0005",
    ]);

    // Pre-seed counter to 9999 -> next request must return 503 without persisting or dispatching
    await prisma.referenceCounter.upsert({
      where: { scope: FIXED_SCOPE },
      update: { value: 9999 },
      create: { scope: FIXED_SCOPE, value: 9999 },
    });
    dispatchSpy.mockClear();

    const exhaustedRes = await request(testApp)
      .post("/api/v1/inquiries")
      .send({
        fullName: "Overflow User",
        email: `overflow${TEST_DOMAIN}`,
        phone: "+201005558888",
        message: "Should fail cleanly when daily counter is full.",
      });
    expect(exhaustedRes.status).toBe(503);
    expect(exhaustedRes.body).toMatchObject({
      status: "error",
      code: "INQUIRY_REFERENCE_EXHAUSTED",
      message: "Unable to generate a unique inquiry reference",
    });
    expect(dispatchSpy).not.toHaveBeenCalled();

    const persisted = await prisma.inquiry.findFirst({
      where: { email: `overflow${TEST_DOMAIN}` },
    });
    expect(persisted).toBeNull();
  });

  it("isolates SMTP failures so inquiries return 201 with notificationStatus=failed and redacted logs", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const secretMessage = "CONFIDENTIAL_CUSTOMER_MESSAGE_BODY_XYZ";
    const failingTransport: MailTransport = {
      provider: "smtp",
      async send(msg) {
        if (msg.to === OPS_GENERAL) {
          throw Object.assign(
            new Error("AUTH PLAIN secretValue password=TopSecretSmtpPass"),
            { code: "EAUTH", responseCode: 535 },
          );
        }
        return { messageId: "<auto-ok>", provider: "smtp" };
      },
      async close() {},
    };

    try {
      const testApp = createApp({
        nodeEnv: "test",
        enableRateLimit: false,
        mail: { transport: failingTransport },
        inquiries: {
          now: () => FIXED_NOW,
          notifyEmail: OPS_GENERAL,
          corporateNotifyEmail: OPS_CORP,
        },
      });

      const res = await request(testApp)
        .post("/api/v1/inquiries")
        .send({
          fullName: "Resilient Customer",
          email: `resilient${TEST_DOMAIN}`,
          phone: "+201005557777",
          message: secretMessage,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.inquiry.reference).toBe("INQ-20990615-0001");

      const row = await prisma.inquiry.findUniqueOrThrow({
        where: { id: res.body.data.inquiry.id },
      });
      expect(row.notificationStatus).toBe("failed");
      expect(row.notifiedAt).toBeNull();

      const logged = JSON.stringify(errorSpy.mock.calls);
      expect(logged).toContain("inquiry_email_dispatch_failed");
      expect(logged).not.toContain("TopSecretSmtpPass");
      expect(logged).not.toContain(secretMessage);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("wires Auth OTP, Password Reset, and Corporate Invite through streamTransport and maps resend failures to 503", async () => {
    const capture = createCapturingStreamTransport();
    const testApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      frontendOrigin: "https://masar.example",
      mail: { transport: capture.transport },
      auth: { otpResendCooldownMs: 0 },
      corporate: { inviteResendCooldownMs: 0 },
    });

    // 1. Signup triggers Arabic verification OTP email via streamTransport
    const signupRes = await request(testApp)
      .post("/api/v1/auth/signup")
      .set("Accept-Language", "ar-EG")
      .send({
        fullName: "Lina Admin",
        email: `lina-admin${TEST_DOMAIN}`,
        password: "StrongPassword123",
      });
    expect(signupRes.status).toBe(201);
    const adminCookie =
      `${signupRes.headers["set-cookie"]}`.split(";")[0]?.trim() ?? "";
    expect(capture.sent).toHaveLength(1);
    expect(capture.sent[0]!.raw).toContain('lang=3D"ar" dir=3D"rtl"');

    // 2. Forgot password triggers French OTP email without blocking the HTTP path
    const forgotRes = await request(testApp)
      .post("/api/v1/auth/forgot-password")
      .set("Accept-Language", "fr-FR")
      .send({ email: `lina-admin${TEST_DOMAIN}` });
    expect(forgotRes.status).toBe(200);
    await vi.waitFor(() => {
      expect(capture.sent).toHaveLength(2);
    });
    expect(capture.sent[1]!.raw).toContain('lang=3D"fr" dir=3D"ltr"');

    // 3. Corporate invite triggers exact accept-invite URL in English
    const org = await prisma.organization.create({
      data: { name: "Inquiry Test Corp" },
    });
    const adminUser = await prisma.user.findUniqueOrThrow({
      where: { email: `lina-admin${TEST_DOMAIN}` },
    });
    await prisma.user.update({
      where: { id: adminUser.id },
      data: {
        emailVerifiedAt: new Date(),
        passwordHash: await hashPassword("StrongPassword123", "test"),
      },
    });
    await prisma.organizationMember.create({
      data: {
        organizationId: org.id,
        userId: adminUser.id,
        invitedEmail: adminUser.email,
        role: "admin",
        status: "active",
        joinedAt: new Date(),
      },
    });

    const inviteRes = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", adminCookie)
      .send({
        email: `invited${TEST_DOMAIN}`,
        role: "employee",
        locale: "en",
      });
    expect(inviteRes.status).toBe(201);
    expect(capture.sent).toHaveLength(3);
    const decodedInvite = decodeQuotedPrintable(capture.sent[2]!.raw);
    expect(decodedInvite).toMatch(
      /https:\/\/masar\.example\/en\/dashboard\/accept-invite\?token=[0-9a-f]{64}/,
    );

    // 4. Resend failures map to 503 EMAIL_DELIVERY_UNAVAILABLE while signup/forgot/invite stay resilient
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const brokenTransport: MailTransport = {
      provider: "smtp",
      async send() {
        throw new Error("SMTP connection refused password=HiddenSecret");
      },
      async close() {},
    };
    const brokenApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      frontendOrigin: "https://masar.example",
      mail: { transport: brokenTransport },
      auth: { otpResendCooldownMs: 0 },
      corporate: { inviteResendCooldownMs: 0 },
    });

    try {
      const memberId = inviteRes.body.data.member.id as string;
      const resendInviteFail = await request(brokenApp)
        .post(`/api/v1/corporate/members/${memberId}/resend-invite`)
        .set("Cookie", adminCookie);
      expect(resendInviteFail.status).toBe(503);
      expect(resendInviteFail.body.code).toBe("EMAIL_DELIVERY_UNAVAILABLE");

      // Unverified user resend email verification -> 503
      const resilientSignup = await request(brokenApp)
        .post("/api/v1/auth/signup")
        .send({
          fullName: "Signup Still Ok",
          email: `still-ok${TEST_DOMAIN}`,
          password: "StrongPassword123",
        });
      expect(resilientSignup.status).toBe(201);
      const unverifiedCookie =
        `${resilientSignup.headers["set-cookie"]}`.split(";")[0]?.trim() ?? "";

      const resendOtpFail = await request(brokenApp)
        .post("/api/v1/auth/verify-email/resend")
        .set("Cookie", unverifiedCookie);
      expect(resendOtpFail.status).toBe(503);
      expect(resendOtpFail.body.code).toBe("EMAIL_DELIVERY_UNAVAILABLE");

      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("HiddenSecret");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("awaits slow SMTP dispatch before returning HTTP responses on forgot-password, signup, resend, and corporate invites", async () => {
    const dispatches: Array<{ to: string; completed: boolean }> = [];
    const slowTransport: MailTransport = {
      provider: "smtp",
      async send(message) {
        const entry = { to: message.to, completed: false };
        dispatches.push(entry);
        await new Promise((resolve) => setTimeout(resolve, 120));
        entry.completed = true;
        return { messageId: `<slow-${dispatches.length}>`, provider: "smtp" };
      },
      async close() {},
    };

    const awaitedApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      frontendOrigin: "https://masar.example",
      mail: { transport: slowTransport },
      auth: { otpResendCooldownMs: 0 },
      corporate: { inviteResendCooldownMs: 0 },
    });

    // 1. Signup awaits email verification OTP dispatch before returning 201
    const signupRes = await request(awaitedApp)
      .post("/api/v1/auth/signup")
      .send({
        fullName: "Await Check",
        email: `timing-check${TEST_DOMAIN}`,
        password: "StrongPassword123",
      });
    expect(signupRes.status).toBe(201);
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]!.completed).toBe(true);
    const cookie =
      `${signupRes.headers["set-cookie"]}`.split(";")[0]?.trim() ?? "";

    // 2. Resend email verification awaits OTP dispatch before returning 200
    const resendVerifyRes = await request(awaitedApp)
      .post("/api/v1/auth/verify-email/resend")
      .set("Cookie", cookie);
    expect(resendVerifyRes.status).toBe(200);
    expect(dispatches).toHaveLength(2);
    expect(dispatches[1]!.completed).toBe(true);

    // 3. Forgot-password awaits password reset OTP dispatch before returning 200 (serverless safety)
    const forgotRes = await request(awaitedApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: `timing-check${TEST_DOMAIN}` });
    expect(forgotRes.status).toBe(200);
    expect(dispatches).toHaveLength(3);
    expect(dispatches[2]!.completed).toBe(true);

    // 4. Corporate invite & resend-invite both await dispatch before returning
    const org = await prisma.organization.create({
      data: { name: "Await Corporate Org" },
    });
    const userId = signupRes.body.data.user.id as string;
    await prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });
    await prisma.organizationMember.create({
      data: {
        organizationId: org.id,
        userId,
        invitedEmail: `timing-check${TEST_DOMAIN}`,
        role: "admin",
        status: "active",
        joinedAt: new Date(),
      },
    });

    const inviteRes = await request(awaitedApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", cookie)
      .send({
        email: `awaited-invite${TEST_DOMAIN}`,
        role: "employee",
        locale: "en",
      });
    expect(inviteRes.status).toBe(201);
    expect(dispatches).toHaveLength(4);
    expect(dispatches[3]!.completed).toBe(true);

    const memberId = inviteRes.body.data.member.id as string;
    const resendInviteRes = await request(awaitedApp)
      .post(`/api/v1/corporate/members/${memberId}/resend-invite`)
      .set("Cookie", cookie);
    expect(resendInviteRes.status).toBe(200);
    expect(dispatches).toHaveLength(5);
    expect(dispatches[4]!.completed).toBe(true);

    // 5. Forgot-password still returns generic 200 and logs redacted error when awaited dispatch fails
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let failureAwaited = false;
    const failingForgotApp = createApp({
      nodeEnv: "test",
      enableRateLimit: false,
      mail: {
        transport: {
          provider: "smtp",
          async send() {
            await new Promise((resolve) => setTimeout(resolve, 60));
            failureAwaited = true;
            throw new Error("Connection timeout password=TopSecretSmtpPass");
          },
          async close() {},
        },
      },
      auth: { otpResendCooldownMs: 0 },
    });

    try {
      const failedForgotRes = await request(failingForgotApp)
        .post("/api/v1/auth/forgot-password")
        .send({ email: `timing-check${TEST_DOMAIN}` });
      expect(failedForgotRes.status).toBe(200);
      expect(failedForgotRes.body).toEqual(forgotRes.body);
      expect(failureAwaited).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(errorSpy.mock.calls);
      expect(logged).toContain("auth_otp_dispatch_failed");
      expect(logged).toContain("password_reset");
      expect(logged).not.toContain("TopSecretSmtpPass");
    } finally {
      errorSpy.mockRestore();
      await prisma.organizationMember.deleteMany({
        where: { organizationId: org.id },
      });
      await prisma.organization.delete({ where: { id: org.id } });
    }
  });
});
