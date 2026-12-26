import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import type { OtpDispatchPayload } from "../src/services/notification.service.js";
import { hashToken } from "../src/utils/crypto.js";
import { signAuthToken } from "../src/utils/jwt.js";

const TEST_DOMAIN = "@auth-test.example";
const TEST_ORG_NAME = "BE-002 Auth Test Org";
const capturedOtps: OtpDispatchPayload[] = [];

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  auth: {
    otpResendCooldownMs: 0,
    otpDispatcher: (payload) => {
      capturedOtps.push(payload);
    },
  },
});

function getLatestOtp(
  email: string,
  purpose: OtpDispatchPayload["purpose"],
): string {
  const normalized = email.trim().toLowerCase();
  const match = [...capturedOtps]
    .reverse()
    .find((item) => item.email === normalized && item.purpose === purpose);
  if (!match) {
    throw new Error(`No ${purpose} OTP captured for ${normalized}`);
  }
  return match.code;
}

function getSetCookieHeaders(res: request.Response): string[] {
  const header = res.headers["set-cookie"];
  if (!header) {
    return [];
  }
  return Array.isArray(header) ? header : [header];
}

function findAuthCookieHeader(res: request.Response): string {
  const match = getSetCookieHeaders(res).find((cookie) =>
    cookie.startsWith(`${env.COOKIE_NAME}=`),
  );
  if (!match) {
    throw new Error(`Expected ${env.COOKIE_NAME} cookie in Set-Cookie header`);
  }
  return match;
}

function extractCookiePair(setCookieHeader: string): string {
  const pair = setCookieHeader.split(";")[0];
  if (!pair) {
    throw new Error(`Invalid Set-Cookie header: ${setCookieHeader}`);
  }
  return pair;
}

async function cleanupTestData(): Promise<void> {
  capturedOtps.length = 0;

  await prisma.verificationToken.deleteMany({
    where: { email: { endsWith: TEST_DOMAIN } },
  });
  await prisma.organizationMember.deleteMany({
    where: {
      OR: [
        { invitedEmail: { endsWith: TEST_DOMAIN } },
        { organization: { name: TEST_ORG_NAME } },
      ],
    },
  });
  await prisma.organization.deleteMany({
    where: { name: TEST_ORG_NAME },
  });
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_DOMAIN } },
  });
}

beforeEach(async () => {
  await cleanupTestData();
});

afterAll(async () => {
  await cleanupTestData();
  await disconnectPrisma();
});

describe("BE-002 Single Identity Authentication & Session Security", () => {
  it("POST /api/v1/auth/signup creates user, normalizes email, hashes password/OTP, and sets HttpOnly cookie", async () => {
    const res = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "  Nadia Mansour  ",
      email: "  Mixed.Case@Auth-Test.Example  ",
      phone: "+20 100 555 0199",
      password: "StrongPassword123",
    });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("success");
    expect(res.body.data.user).toMatchObject({
      email: "mixed.case@auth-test.example",
      fullName: "Nadia Mansour",
      phone: "+20 100 555 0199",
      emailVerified: false,
      emailVerifiedAt: null,
      memberships: [],
    });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.user.password_hash).toBeUndefined();
    expect(res.body.data.user.googleSub).toBeUndefined();
    expect(res.body.data.user.tokenVersion).toBeUndefined();

    const setCookie = findAuthCookieHeader(res);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//i);

    const dbUser = await prisma.user.findUnique({
      where: { email: "mixed.case@auth-test.example" },
    });
    expect(dbUser).not.toBeNull();
    expect(dbUser?.passwordHash).not.toBe("StrongPassword123");
    expect(
      await bcrypt.compare("StrongPassword123", dbUser?.passwordHash ?? ""),
    ).toBe(true);

    const rawOtp = getLatestOtp(
      "mixed.case@auth-test.example",
      "email_verification",
    );
    expect(rawOtp).toMatch(/^\d{6}$/);
    expect(JSON.stringify(res.body)).not.toContain(rawOtp);

    const dbToken = await prisma.verificationToken.findFirst({
      where: {
        userId: dbUser?.id,
        purpose: "email_verification",
      },
    });
    expect(dbToken).not.toBeNull();
    expect(dbToken?.tokenHash).not.toBe(rawOtp);
    expect(dbToken?.tokenHash).toBe(hashToken(rawOtp));
  });

  it("sets Secure attribute on auth cookie when running in production mode", async () => {
    const prodApp = createApp({
      nodeEnv: "production",
      frontendOrigin: "https://masar.example",
      enableRateLimit: false,
      auth: {
        otpDispatcher: () => {},
      },
    });

    const res = await request(prodApp).post("/api/v1/auth/signup").send({
      fullName: "Prod Cookie User",
      email: "prod.cookie@auth-test.example",
      password: "StrongPassword123",
    });

    expect(res.status).toBe(201);
    const setCookie = findAuthCookieHeader(res);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/Path=\//i);
  });

  it("rejects duplicate email signup with 409, invalid payloads with 400, and strips mass-assignment fields", async () => {
    const invalidRes = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "A",
      email: "not-an-email",
      password: "short",
    });

    expect(invalidRes.status).toBe(400);
    expect(invalidRes.body.status).toBe("fail");
    expect(invalidRes.body.data.code).toBe("VALIDATION_ERROR");
    expect(invalidRes.body.data.fields.fullName).toBeDefined();
    expect(invalidRes.body.data.fields.email).toBeDefined();
    expect(invalidRes.body.data.fields.password).toBeDefined();

    const firstRes = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "Safe User",
      email: "safe@auth-test.example",
      password: "StrongPassword123",
      tokenVersion: 99,
      emailVerifiedAt: "2020-01-01T00:00:00.000Z",
      role: "admin",
    });

    expect(firstRes.status).toBe(201);

    const dbUser = await prisma.user.findUnique({
      where: { email: "safe@auth-test.example" },
    });
    expect(dbUser?.tokenVersion).toBe(0);
    expect(dbUser?.emailVerifiedAt).toBeNull();

    const duplicateRes = await request(testApp)
      .post("/api/v1/auth/signup")
      .send({
        fullName: "Another User",
        email: "SAFE@AUTH-TEST.EXAMPLE",
        password: "StrongPassword123",
      });

    expect(duplicateRes.status).toBe(409);
    expect(duplicateRes.body).toEqual({
      status: "fail",
      data: {
        code: "EMAIL_ALREADY_EXISTS",
        message: "An account with this email already exists",
      },
    });
  });

  it("POST /api/v1/auth/login returns active corporate memberships and prevents email enumeration", async () => {
    const signupRes = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "Corporate User",
      email: "corp@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);
    const userId = signupRes.body.data.user.id as string;

    const org = await prisma.organization.create({
      data: { name: TEST_ORG_NAME },
    });
    await prisma.organizationMember.create({
      data: {
        organizationId: org.id,
        userId,
        invitedEmail: "corp@auth-test.example",
        role: "admin",
        status: "active",
        joinedAt: new Date("2026-12-01T09:00:00Z"),
      },
    });

    const loginRes = await request(testApp).post("/api/v1/auth/login").send({
      email: "  CORP@AUTH-TEST.EXAMPLE ",
      password: "StrongPassword123",
    });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.status).toBe("success");
    expect(loginRes.body.data.user.email).toBe("corp@auth-test.example");
    expect(loginRes.body.data.user.passwordHash).toBeUndefined();
    expect(loginRes.body.data.user.memberships).toHaveLength(1);
    expect(loginRes.body.data.user.memberships[0]).toMatchObject({
      organizationId: org.id,
      organizationName: TEST_ORG_NAME,
      role: "admin",
      status: "active",
    });
    expect(findAuthCookieHeader(loginRes)).toMatch(/HttpOnly/i);

    const wrongPasswordRes = await request(testApp)
      .post("/api/v1/auth/login")
      .send({
        email: "corp@auth-test.example",
        password: "WrongPassword123",
      });
    const unknownEmailRes = await request(testApp)
      .post("/api/v1/auth/login")
      .send({
        email: "unknown@auth-test.example",
        password: "WrongPassword123",
      });

    expect(wrongPasswordRes.status).toBe(401);
    expect(unknownEmailRes.status).toBe(401);
    expect(wrongPasswordRes.body).toEqual(unknownEmailRes.body);
    expect(wrongPasswordRes.body).toEqual({
      status: "fail",
      data: {
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password",
      },
    });
  });

  it("GET /api/v1/auth/me enforces HttpOnly JWT auth and POST /logout clears the cookie", async () => {
    const noCookieRes = await request(testApp).get("/api/v1/auth/me");
    expect(noCookieRes.status).toBe(401);
    expect(noCookieRes.body.status).toBe("fail");

    const agent = request.agent(testApp);
    const signupRes = await agent.post("/api/v1/auth/signup").send({
      fullName: "Session User",
      email: "session@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);
    const userId = signupRes.body.data.user.id as string;

    const meRes = await agent.get("/api/v1/auth/me");
    expect(meRes.status).toBe(200);
    expect(meRes.body.status).toBe("success");
    expect(meRes.body.data.user.email).toBe("session@auth-test.example");
    expect(meRes.body.data.user.passwordHash).toBeUndefined();

    const forgedToken = signAuthToken(
      { sub: userId, tokenVersion: 0 },
      { secret: "different-secret-that-is-at-least-32-characters-long" },
    );
    const tamperedRes = await request(testApp)
      .get("/api/v1/auth/me")
      .set("Cookie", `${env.COOKIE_NAME}=${forgedToken}`);
    expect(tamperedRes.status).toBe(401);

    const logoutRes = await agent.post("/api/v1/auth/logout");
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.status).toBe("success");
    expect(findAuthCookieHeader(logoutRes)).toMatch(
      /Expires=Thu, 01 Jan 1970/i,
    );

    const afterLogoutRes = await agent.get("/api/v1/auth/me");
    expect(afterLogoutRes.status).toBe(401);
  });

  it("handles email verification OTP resend, attempt lockout, pending invite activation, and replay rejection", async () => {
    const org = await prisma.organization.create({
      data: { name: TEST_ORG_NAME },
    });
    await prisma.organizationMember.create({
      data: {
        organizationId: org.id,
        userId: null,
        invitedEmail: "invitee@auth-test.example",
        displayName: "Invited Employee",
        role: "employee",
        status: "pending",
        invitedAt: new Date("2026-12-20T09:00:00Z"),
      },
    });

    const agent = request.agent(testApp);
    const signupRes = await agent.post("/api/v1/auth/signup").send({
      fullName: "Invited Employee",
      email: "invitee@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);
    expect(signupRes.body.data.user.memberships).toEqual([]);

    const firstOtp = getLatestOtp(
      "invitee@auth-test.example",
      "email_verification",
    );

    const resendRes = await agent.post("/api/v1/auth/verify-email/resend");
    expect(resendRes.status).toBe(200);
    const secondOtp = getLatestOtp(
      "invitee@auth-test.example",
      "email_verification",
    );
    expect(secondOtp).toMatch(/^\d{6}$/);

    // First OTP was invalidated by resend unless it randomly matched the second.
    if (firstOtp !== secondOtp) {
      const oldOtpRes = await agent
        .post("/api/v1/auth/verify-email")
        .send({ code: firstOtp });
      expect(oldOtpRes.status).toBe(400);
    }

    const wrongCode = secondOtp === "000000" ? "111111" : "000000";
    // Exhaust remaining attempts up to lockout (5 total).
    const existingToken = await prisma.verificationToken.findFirstOrThrow({
      where: {
        email: "invitee@auth-test.example",
        purpose: "email_verification",
        consumedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
    const remainingWrongAttempts = 5 - existingToken.attempts;
    for (let i = 0; i < remainingWrongAttempts - 1; i += 1) {
      const wrongRes = await agent
        .post("/api/v1/auth/verify-email")
        .send({ code: wrongCode });
      expect(wrongRes.status).toBe(400);
      expect(wrongRes.body.data.code).toBe("INVALID_OR_EXPIRED_CODE");
    }

    const lockoutRes = await agent
      .post("/api/v1/auth/verify-email")
      .send({ code: wrongCode });
    expect(lockoutRes.status).toBe(429);
    expect(lockoutRes.body.data.code).toBe("OTP_MAX_ATTEMPTS_EXCEEDED");

    const blockedEvenIfRightRes = await agent
      .post("/api/v1/auth/verify-email")
      .send({ code: secondOtp });
    expect(blockedEvenIfRightRes.status).toBe(429);

    // Resend fresh OTP and verify successfully.
    const resendAfterLockout = await agent.post(
      "/api/v1/auth/verify-email/resend",
    );
    expect(resendAfterLockout.status).toBe(200);
    const freshOtp = getLatestOtp(
      "invitee@auth-test.example",
      "email_verification",
    );

    const verifyRes = await agent
      .post("/api/v1/auth/verify-email")
      .send({ code: freshOtp });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.user.emailVerified).toBe(true);
    expect(verifyRes.body.data.user.emailVerifiedAt).not.toBeNull();
    expect(verifyRes.body.data.user.memberships).toHaveLength(1);
    expect(verifyRes.body.data.user.memberships[0]).toMatchObject({
      organizationId: org.id,
      organizationName: TEST_ORG_NAME,
      role: "employee",
      status: "active",
    });

    // Replaying the consumed OTP fails.
    const replayRes = await agent
      .post("/api/v1/auth/verify-email")
      .send({ code: freshOtp });
    expect(replayRes.status).toBe(400);
    expect(replayRes.body.data.code).toBe("INVALID_OR_EXPIRED_CODE");
  });

  it("enforces OTP resend cooldown when configured", async () => {
    const cooldownApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        otpResendCooldownMs: 60_000,
        otpDispatcher: () => {},
      },
    });

    const agent = request.agent(cooldownApp);
    const signupRes = await agent.post("/api/v1/auth/signup").send({
      fullName: "Cooldown User",
      email: "cooldown@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);

    const resendRes = await agent.post("/api/v1/auth/verify-email/resend");
    expect(resendRes.status).toBe(429);
    expect(resendRes.body.status).toBe("fail");
    expect(resendRes.body.data.code).toBe("OTP_RESEND_COOLDOWN");
  });

  it("forgot-password avoids enumeration and reset-password revokes old JWT cookies via tokenVersion", async () => {
    const signupRes = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "Reset User",
      email: "reset@auth-test.example",
      password: "OldPassword123",
    });
    expect(signupRes.status).toBe(201);
    const oldCookiePair = extractCookiePair(findAuthCookieHeader(signupRes));

    // Confirm old cookie works before reset.
    const beforeResetMe = await request(testApp)
      .get("/api/v1/auth/me")
      .set("Cookie", oldCookiePair);
    expect(beforeResetMe.status).toBe(200);

    const existingForgotRes = await request(testApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "reset@auth-test.example" });
    const missingForgotRes = await request(testApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "missing@auth-test.example" });

    expect(existingForgotRes.status).toBe(200);
    expect(missingForgotRes.status).toBe(200);
    expect(existingForgotRes.body).toEqual(missingForgotRes.body);

    const resetOtp = getLatestOtp("reset@auth-test.example", "password_reset");
    const wrongOtp = resetOtp === "000000" ? "111111" : "000000";

    const wrongResetRes = await request(testApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "reset@auth-test.example",
        code: wrongOtp,
        newPassword: "NewPassword456",
      });
    expect(wrongResetRes.status).toBe(400);

    const resetRes = await request(testApp)
      .post("/api/v1/auth/reset-password")
      .set("Cookie", oldCookiePair)
      .send({
        email: "reset@auth-test.example",
        code: resetOtp,
        newPassword: "NewPassword456",
      });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.status).toBe("success");
    expect(findAuthCookieHeader(resetRes)).toMatch(/Expires=Thu, 01 Jan 1970/i);

    // Token replay must fail.
    const replayResetRes = await request(testApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "reset@auth-test.example",
        code: resetOtp,
        newPassword: "AnotherPassword789",
      });
    expect(replayResetRes.status).toBe(400);

    // Old JWT cookie must be immediately invalidated via tokenVersion increment.
    const afterResetMe = await request(testApp)
      .get("/api/v1/auth/me")
      .set("Cookie", oldCookiePair);
    expect(afterResetMe.status).toBe(401);

    const dbUser = await prisma.user.findUnique({
      where: { email: "reset@auth-test.example" },
      select: { tokenVersion: true },
    });
    expect(dbUser?.tokenVersion).toBe(1);

    // Old password fails; new password succeeds.
    const oldLoginRes = await request(testApp).post("/api/v1/auth/login").send({
      email: "reset@auth-test.example",
      password: "OldPassword123",
    });
    expect(oldLoginRes.status).toBe(401);

    const newLoginRes = await request(testApp).post("/api/v1/auth/login").send({
      email: "reset@auth-test.example",
      password: "NewPassword456",
    });
    expect(newLoginRes.status).toBe(200);
    expect(findAuthCookieHeader(newLoginRes)).toMatch(/HttpOnly/i);
  });

  it("POST /api/v1/auth/google returns 501 when unconfigured and authenticates when configured", async () => {
    const unconfiguredRes = await request(testApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "dummy-token" });

    expect(unconfiguredRes.status).toBe(501);
    expect(unconfiguredRes.body).toEqual({
      status: "fail",
      data: {
        code: "GOOGLE_AUTH_NOT_CONFIGURED",
        message: "Google authentication is not configured on this server",
      },
    });

    const googleApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        googleClientId: "test-google-client-id.apps.googleusercontent.com",
        verifyGoogleIdToken: async (idToken, expectedClientId) => {
          expect(idToken).toBe("valid-google-id-token");
          expect(expectedClientId).toBe(
            "test-google-client-id.apps.googleusercontent.com",
          );
          return {
            sub: "google-sub-be-002-test",
            email: "google.user@auth-test.example",
            fullName: "Google Verified User",
            emailVerified: true,
          };
        },
      },
    });

    const configuredRes = await request(googleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "valid-google-id-token" });

    expect(configuredRes.status).toBe(200);
    expect(configuredRes.body.data.user).toMatchObject({
      email: "google.user@auth-test.example",
      fullName: "Google Verified User",
      emailVerified: true,
    });
    expect(configuredRes.body.data.user.googleSub).toBeUndefined();
    expect(configuredRes.body.data.user.passwordHash).toBeUndefined();
    expect(findAuthCookieHeader(configuredRes)).toMatch(/HttpOnly/i);
  });

  it("enforces stricter JSend 429 rate limiting on auth mutations", async () => {
    const rateLimitedApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: true,
      rateLimit: {
        windowMs: 60_000,
        baselineLimit: 50,
        authMutationLimit: 3,
      },
      auth: {
        otpDispatcher: () => {},
      },
    });

    for (let i = 0; i < 3; i += 1) {
      const res = await request(rateLimitedApp)
        .post("/api/v1/auth/login")
        .send({
          email: "nobody@auth-test.example",
          password: "WrongPassword123",
        });
      expect(res.status).toBe(401);
    }

    const blockedRes = await request(rateLimitedApp)
      .post("/api/v1/auth/login")
      .send({
        email: "nobody@auth-test.example",
        password: "WrongPassword123",
      });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body).toEqual({
      status: "fail",
      data: {
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many authentication attempts. Please try again later.",
      },
    });
  });
});
