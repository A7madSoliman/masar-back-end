import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { env, envSchema, parseTrustProxyValue } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import { defaultGoogleIdTokenVerifier } from "../src/services/auth.service.js";
import type { OtpDispatchPayload } from "../src/services/notification.service.js";
import {
  hashOtpCode,
  hashToken,
  verifyOtpCodeHash,
} from "../src/utils/crypto.js";
import { signAuthToken } from "../src/utils/jwt.js";
import { isValidPersonName } from "../src/utils/person-name.js";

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
    expect(dbToken?.tokenHash).not.toBe(hashToken(rawOtp));
    expect(dbToken?.tokenHash).toBe(
      hashOtpCode({
        purpose: "email_verification",
        email: "mixed.case@auth-test.example",
        code: rawOtp,
      }),
    );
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

    const invalidCharactersRes = await request(testApp)
      .post("/api/v1/auth/signup")
      .send({
        fullName: "Nadia <script>alert(1)</script>",
        email: "person-name@auth-test.example",
        password: "StrongPassword123",
      });

    expect(invalidCharactersRes.status).toBe(400);
    expect(invalidCharactersRes.body.data.code).toBe("VALIDATION_ERROR");
    expect(invalidCharactersRes.body.data.fields.fullName).toContain(
      "Full name can contain only letters, spaces, hyphens, and apostrophes",
    );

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
    const missingResetRes = await request(testApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "missing@auth-test.example",
        code: wrongOtp,
        newPassword: "NewPassword456",
      });
    expect(missingResetRes.status).toBe(400);
    expect(wrongResetRes.body).toEqual(missingResetRes.body);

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

  it("Google auth preserves valid accented and hyphenated display names in NFC form", async () => {
    const googleApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        googleClientId: "test-google-client-id.apps.googleusercontent.com",
        verifyGoogleIdToken: async () => ({
          sub: "google-sub-accented-name",
          email: "elodie.google@auth-test.example",
          fullName: "E\u0301lodie Lefèvre-Martin",
          emailVerified: true,
        }),
      },
    });

    const res = await request(googleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "valid-google-id-token" });

    expect(res.status).toBe(200);
    expect(res.body.data.user.fullName).toBe("Élodie Lefèvre-Martin");
    const dbUser = await prisma.user.findUniqueOrThrow({
      where: { email: "elodie.google@auth-test.example" },
      select: { fullName: true },
    });
    expect(dbUser.fullName).toBe("Élodie Lefèvre-Martin");
    expect(isValidPersonName(dbUser.fullName)).toBe(true);
  });

  it("Google auth sanitizes digits, markup, and emoji from display names", async () => {
    const googleApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        googleClientId: "test-google-client-id.apps.googleusercontent.com",
        verifyGoogleIdToken: async () => ({
          sub: "google-sub-sanitized-name",
          email: "nadia.google@auth-test.example",
          fullName: "Nadia 123 <script> 😀 _ Hassan",
          emailVerified: true,
        }),
      },
    });

    const res = await request(googleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "valid-google-id-token" });

    expect(res.status).toBe(200);
    expect(res.body.data.user.fullName).toBe("Nadia script Hassan");
    const dbUser = await prisma.user.findUniqueOrThrow({
      where: { email: "nadia.google@auth-test.example" },
      select: { fullName: true },
    });
    expect(dbUser.fullName).toBe("Nadia script Hassan");
    expect(isValidPersonName(dbUser.fullName)).toBe(true);
  });

  it("Google auth derives unusable display names from email local-part or falls back to MASAR User", async () => {
    const googleApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        googleClientId: "test-google-client-id.apps.googleusercontent.com",
        verifyGoogleIdToken: async (idToken) => {
          if (idToken === "derive-name-token") {
            return {
              sub: "google-sub-derived-name",
              email: "ahmed.hassan@auth-test.example",
              fullName: "!!!",
              emailVerified: true,
            };
          }
          return {
            sub: "google-sub-fallback-name",
            email: "a1@auth-test.example",
            fullName: "😀😀",
            emailVerified: true,
          };
        },
      },
    });

    const derivedRes = await request(googleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "derive-name-token" });
    expect(derivedRes.status).toBe(200);
    expect(derivedRes.body.data.user.fullName).toBe("ahmedhassan");

    const fallbackRes = await request(googleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "fallback-name-token" });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.data.user.fullName).toBe("MASAR User");

    const persisted = await prisma.user.findMany({
      where: {
        email: {
          in: ["ahmed.hassan@auth-test.example", "a1@auth-test.example"],
        },
      },
      select: { email: true, fullName: true },
    });
    for (const user of persisted) {
      expect(isValidPersonName(user.fullName)).toBe(true);
    }
    expect(persisted).toEqual(
      expect.arrayContaining([
        { email: "ahmed.hassan@auth-test.example", fullName: "ahmedhassan" },
        { email: "a1@auth-test.example", fullName: "MASAR User" },
      ]),
    );
  });

  it("Google auth does not rename an existing google_sub-linked account on subsequent sign-in", async () => {
    const displayNameByToken = new Map([
      ["first-google-token", "Original Google Name"],
      ["second-google-token", "Changed Google Name"],
    ]);
    const googleApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        googleClientId: "test-google-client-id.apps.googleusercontent.com",
        verifyGoogleIdToken: async (idToken) => {
          const fullName = displayNameByToken.get(idToken);
          if (!fullName) {
            throw new Error(`Unexpected token: ${idToken}`);
          }
          return {
            sub: "google-sub-stable-name",
            email: "stable.google@auth-test.example",
            fullName,
            emailVerified: true,
          };
        },
      },
    });

    const firstRes = await request(googleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "first-google-token" });
    expect(firstRes.status).toBe(200);
    expect(firstRes.body.data.user.fullName).toBe("Original Google Name");

    const secondRes = await request(googleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "second-google-token" });
    expect(secondRes.status).toBe(200);
    expect(secondRes.body.data.user).toMatchObject({
      email: "stable.google@auth-test.example",
      fullName: "Original Google Name",
      emailVerified: true,
    });

    const dbUser = await prisma.user.findUniqueOrThrow({
      where: { email: "stable.google@auth-test.example" },
      select: { fullName: true, googleSub: true },
    });
    expect(dbUser).toEqual({
      fullName: "Original Google Name",
      googleSub: "google-sub-stable-name",
    });
    expect(isValidPersonName(dbUser.fullName)).toBe(true);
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

  it("uses keyed domain-separated HMAC-SHA-256 OTP hashes and enforces OTP_PEPPER/TRUST_PROXY env validation", () => {
    const emailHash = hashOtpCode({
      purpose: "email_verification",
      email: "  USER@Auth-Test.Example ",
      code: "123456",
      pepper: "pepper-a-at-least-32-characters-long-0001",
    });
    const resetHash = hashOtpCode({
      purpose: "password_reset",
      email: "user@auth-test.example",
      code: "123456",
      pepper: "pepper-a-at-least-32-characters-long-0001",
    });
    const otherEmailHash = hashOtpCode({
      purpose: "email_verification",
      email: "other@auth-test.example",
      code: "123456",
      pepper: "pepper-a-at-least-32-characters-long-0001",
    });
    const otherPepperHash = hashOtpCode({
      purpose: "email_verification",
      email: "user@auth-test.example",
      code: "123456",
      pepper: "pepper-b-at-least-32-characters-long-0002",
    });

    expect(emailHash).not.toBe(hashToken("123456"));
    expect(emailHash).not.toBe(resetHash);
    expect(emailHash).not.toBe(otherEmailHash);
    expect(emailHash).not.toBe(otherPepperHash);

    expect(
      verifyOtpCodeHash({
        purpose: "email_verification",
        email: "user@auth-test.example",
        code: "123456",
        expectedHash: emailHash,
        pepper: "pepper-a-at-least-32-characters-long-0001",
      }),
    ).toBe(true);
    expect(
      verifyOtpCodeHash({
        purpose: "email_verification",
        email: "user@auth-test.example",
        code: "123456",
        expectedHash: emailHash,
        pepper: "pepper-b-at-least-32-characters-long-0002",
      }),
    ).toBe(false);
    expect(
      verifyOtpCodeHash({
        purpose: "email_verification",
        email: "user@auth-test.example",
        code: "123456",
        expectedHash: "not-a-valid-hex-hash",
        pepper: "pepper-a-at-least-32-characters-long-0001",
      }),
    ).toBe(false);

    const baseProdEnv = {
      NODE_ENV: "production",
      PORT: "4000",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/masar",
      FRONTEND_ORIGIN: "https://masar.example",
      JWT_SECRET: "prod-jwt-secret-that-is-at-least-32-characters",
    };

    expect(envSchema.safeParse(baseProdEnv).success).toBe(false);
    expect(
      envSchema.safeParse({
        ...baseProdEnv,
        OTP_PEPPER: "prod-otp-pepper-that-is-at-least-32-characters",
        TRUST_PROXY: "true",
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        ...baseProdEnv,
        OTP_PEPPER: "prod-otp-pepper-that-is-at-least-32-characters",
        TRUST_PROXY: "1",
      }).success,
    ).toBe(true);

    expect(parseTrustProxyValue(undefined)).toBe(false);
    expect(parseTrustProxyValue("false")).toBe(false);
    expect(parseTrustProxyValue("0")).toBe(false);
    expect(parseTrustProxyValue("2")).toBe(2);
    expect(parseTrustProxyValue("loopback, 10.0.0.0/8")).toBe(
      "loopback,10.0.0.0/8",
    );
    expect(() => parseTrustProxyValue("true")).toThrow();
    expect(() => parseTrustProxyValue(true)).toThrow();
    expect(() => parseTrustProxyValue("not-a-proxy")).toThrow();
  });

  it("POST /api/v1/auth/logout revokes pre-logout JWT via tokenVersion and remains idempotent without valid cookies", async () => {
    const signupRes = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "Logout Revoke User",
      email: "logout.revoke@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);
    const cookiePair = extractCookiePair(findAuthCookieHeader(signupRes));

    const meBefore = await request(testApp)
      .get("/api/v1/auth/me")
      .set("Cookie", cookiePair);
    expect(meBefore.status).toBe(200);

    const logoutRes = await request(testApp)
      .post("/api/v1/auth/logout")
      .set("Cookie", cookiePair);
    expect(logoutRes.status).toBe(200);
    expect(findAuthCookieHeader(logoutRes)).toMatch(
      /Expires=Thu, 01 Jan 1970/i,
    );

    // Replaying the captured pre-logout cookie must fail immediately.
    const replayMe = await request(testApp)
      .get("/api/v1/auth/me")
      .set("Cookie", cookiePair);
    expect(replayMe.status).toBe(401);

    const dbUserAfterFirstLogout = await prisma.user.findUnique({
      where: { email: "logout.revoke@auth-test.example" },
      select: { tokenVersion: true },
    });
    expect(dbUserAfterFirstLogout?.tokenVersion).toBe(1);

    // Calling logout again with revoked cookie, forged cookie, or no cookie stays idempotent 200.
    const repeatLogout = await request(testApp)
      .post("/api/v1/auth/logout")
      .set("Cookie", cookiePair);
    expect(repeatLogout.status).toBe(200);

    const forgedLogout = await request(testApp)
      .post("/api/v1/auth/logout")
      .set("Cookie", `${env.COOKIE_NAME}=not-a-valid-jwt`);
    expect(forgedLogout.status).toBe(200);

    const anonymousLogout = await request(testApp).post("/api/v1/auth/logout");
    expect(anonymousLogout.status).toBe(200);

    const dbUserAfterRepeats = await prisma.user.findUnique({
      where: { email: "logout.revoke@auth-test.example" },
      select: { tokenVersion: true },
    });
    expect(dbUserAfterRepeats?.tokenVersion).toBe(1);
  });

  it("Google OAuth enforces emailVerified/iss/timeout, neutralizes unverified local pre-hijacking, preserves verified local links, and rejects sub conflicts", async () => {
    const clientId = "test-google-client-id.apps.googleusercontent.com";
    const originalFetch = globalThis.fetch;

    // 1. defaultGoogleIdTokenVerifier rejects invalid/missing iss and handles fetch timeout cleanly.
    try {
      let capturedSignal: AbortSignal | undefined;
      globalThis.fetch = vi.fn(async (_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        return new Response(
          JSON.stringify({
            iss: "https://evil-issuer.example",
            aud: clientId,
            sub: "google-sub-bad-iss",
            email: "bad.iss@auth-test.example",
            email_verified: "true",
            exp: String(Math.floor(Date.now() / 1000) + 3600),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch;

      await expect(
        defaultGoogleIdTokenVerifier("token-bad-iss", clientId),
      ).rejects.toMatchObject({
        statusCode: 401,
        code: "INVALID_GOOGLE_TOKEN",
      });
      expect(capturedSignal).toBeDefined();

      globalThis.fetch = vi.fn(async () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      }) as typeof fetch;

      await expect(
        defaultGoogleIdTokenVerifier("token-timeout", clientId),
      ).rejects.toMatchObject({
        statusCode: 401,
        code: "INVALID_GOOGLE_TOKEN",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 2. googleAuth rejects emailVerified: false even when returned by a custom verifier.
    const unverifiedGoogleApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        googleClientId: clientId,
        verifyGoogleIdToken: async () => ({
          sub: "google-sub-unverified",
          email: "unverified.google@auth-test.example",
          fullName: "Unverified Google",
          emailVerified: false,
        }),
      },
    });

    const unverifiedRes = await request(unverifiedGoogleApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "unverified-token" });
    expect(unverifiedRes.status).toBe(401);
    expect(unverifiedRes.body.data.code).toBe("INVALID_GOOGLE_TOKEN");

    // 3. Safe Verified Claim against an unverified local squatter account.
    const org = await prisma.organization.create({
      data: { name: TEST_ORG_NAME },
    });
    await prisma.organizationMember.create({
      data: {
        organizationId: org.id,
        userId: null,
        invitedEmail: "victim@auth-test.example",
        displayName: "Victim Employee",
        role: "employee",
        status: "pending",
        invitedAt: new Date("2026-12-20T09:00:00Z"),
      },
    });

    const claimOtps: OtpDispatchPayload[] = [];
    const claimApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        otpResendCooldownMs: 0,
        otpDispatcher: (payload) => {
          claimOtps.push(payload);
        },
        googleClientId: clientId,
        verifyGoogleIdToken: async (token) => {
          if (token === "victim-google-token") {
            return {
              sub: "google-sub-victim",
              email: "victim@auth-test.example",
              fullName: "Victim Google Name",
              emailVerified: true,
            };
          }
          if (token === "conflict-google-token") {
            return {
              sub: "google-sub-other-person",
              email: "victim@auth-test.example",
              fullName: "Other Person",
              emailVerified: true,
            };
          }
          return {
            sub: "google-sub-verified-local",
            email: "verified.local@auth-test.example",
            fullName: "Verified Local Google",
            emailVerified: true,
          };
        },
      },
    });

    const squatterSignup = await request(claimApp)
      .post("/api/v1/auth/signup")
      .send({
        fullName: "Squatter Name",
        email: "victim@auth-test.example",
        phone: "+20 100 555 0100",
        password: "SquatterPassword123",
      });
    expect(squatterSignup.status).toBe(201);
    const squatterCookie = extractCookiePair(
      findAuthCookieHeader(squatterSignup),
    );

    // Also create an unconsumed password_reset token before victim claims via Google.
    const preClaimForgot = await request(claimApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "victim@auth-test.example" });
    expect(preClaimForgot.status).toBe(200);

    const victimGoogleRes = await request(claimApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "victim-google-token" });
    expect(victimGoogleRes.status).toBe(200);
    expect(victimGoogleRes.body.data.user).toMatchObject({
      email: "victim@auth-test.example",
      fullName: "Victim Google Name",
      phone: null,
      emailVerified: true,
    });
    expect(victimGoogleRes.body.data.user.memberships).toHaveLength(1);
    expect(victimGoogleRes.body.data.user.memberships[0]).toMatchObject({
      organizationId: org.id,
      status: "active",
    });

    const victimCookie = extractCookiePair(
      findAuthCookieHeader(victimGoogleRes),
    );

    // Squatter's cookie is revoked and squatter's password no longer works.
    const squatterMe = await request(claimApp)
      .get("/api/v1/auth/me")
      .set("Cookie", squatterCookie);
    expect(squatterMe.status).toBe(401);

    const squatterLogin = await request(claimApp)
      .post("/api/v1/auth/login")
      .send({
        email: "victim@auth-test.example",
        password: "SquatterPassword123",
      });
    expect(squatterLogin.status).toBe(401);

    // Victim's new session works and DB reflects cleared passwordHash + consumed tokens.
    const victimMe = await request(claimApp)
      .get("/api/v1/auth/me")
      .set("Cookie", victimCookie);
    expect(victimMe.status).toBe(200);

    const claimedDbUser = await prisma.user.findUnique({
      where: { email: "victim@auth-test.example" },
      select: {
        passwordHash: true,
        googleSub: true,
        tokenVersion: true,
        fullName: true,
        phone: true,
      },
    });
    expect(claimedDbUser).toEqual({
      passwordHash: null,
      googleSub: "google-sub-victim",
      tokenVersion: 1,
      fullName: "Victim Google Name",
      phone: null,
    });

    const remainingOpenTokens = await prisma.verificationToken.count({
      where: {
        email: "victim@auth-test.example",
        consumedAt: null,
      },
    });
    expect(remainingOpenTokens).toBe(0);

    // 4. Different googleSub for the same email returns 409 GOOGLE_ACCOUNT_CONFLICT.
    const conflictRes = await request(claimApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "conflict-google-token" });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.data.code).toBe("GOOGLE_ACCOUNT_CONFLICT");

    // 5. OAuth-only user (passwordHash === null) can still request forgot-password and set a password.
    claimOtps.length = 0;
    const oauthForgotRes = await request(claimApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "victim@auth-test.example" });
    expect(oauthForgotRes.status).toBe(200);
    const oauthResetCode = claimOtps.find(
      (item) =>
        item.email === "victim@auth-test.example" &&
        item.purpose === "password_reset",
    )?.code;
    expect(oauthResetCode).toMatch(/^\d{6}$/);

    const oauthResetRes = await request(claimApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "victim@auth-test.example",
        code: oauthResetCode,
        newPassword: "VictimNewPassword123",
      });
    expect(oauthResetRes.status).toBe(200);

    const victimPasswordLogin = await request(claimApp)
      .post("/api/v1/auth/login")
      .send({
        email: "victim@auth-test.example",
        password: "VictimNewPassword123",
      });
    expect(victimPasswordLogin.status).toBe(200);

    // 6. Verified local account preserves passwordHash & profile when linking Google.
    const verifiedAgent = request.agent(claimApp);
    const verifiedSignup = await verifiedAgent
      .post("/api/v1/auth/signup")
      .send({
        fullName: "Verified Local User",
        email: "verified.local@auth-test.example",
        phone: "+20 100 555 0122",
        password: "VerifiedPassword123",
      });
    expect(verifiedSignup.status).toBe(201);
    const verifyOtp = [...claimOtps]
      .reverse()
      .find(
        (item) =>
          item.email === "verified.local@auth-test.example" &&
          item.purpose === "email_verification",
      )?.code;
    expect(verifyOtp).toMatch(/^\d{6}$/);

    const verifyOk = await verifiedAgent
      .post("/api/v1/auth/verify-email")
      .send({ code: verifyOtp });
    expect(verifyOk.status).toBe(200);

    const linkGoogleRes = await request(claimApp)
      .post("/api/v1/auth/google")
      .send({ idToken: "verified-local-google-token" });
    expect(linkGoogleRes.status).toBe(200);
    expect(linkGoogleRes.body.data.user).toMatchObject({
      email: "verified.local@auth-test.example",
      fullName: "Verified Local User",
      phone: "+20 100 555 0122",
      emailVerified: true,
    });

    const verifiedLoginStillWorks = await request(claimApp)
      .post("/api/v1/auth/login")
      .send({
        email: "verified.local@auth-test.example",
        password: "VerifiedPassword123",
      });
    expect(verifiedLoginStillWorks.status).toBe(200);
  });

  it("prevents concurrent OTP/reset double-consumption and concurrent resend cooldown bypass", async () => {
    // 1. Concurrent verify-email consume.
    const verifyAgent = request.agent(testApp);
    const verifySignup = await verifyAgent.post("/api/v1/auth/signup").send({
      fullName: "Concurrent Verify User",
      email: "concurrent.verify@auth-test.example",
      password: "StrongPassword123",
    });
    expect(verifySignup.status).toBe(201);
    const verifyCode = getLatestOtp(
      "concurrent.verify@auth-test.example",
      "email_verification",
    );

    const [verifyResA, verifyResB] = await Promise.all([
      verifyAgent.post("/api/v1/auth/verify-email").send({ code: verifyCode }),
      verifyAgent.post("/api/v1/auth/verify-email").send({ code: verifyCode }),
    ]);
    const verifyStatuses = [verifyResA.status, verifyResB.status].sort(
      (a, b) => a - b,
    );
    expect(verifyStatuses).toEqual([200, 400]);

    // 2. Concurrent reset-password consume.
    const forgotRes = await request(testApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "concurrent.verify@auth-test.example" });
    expect(forgotRes.status).toBe(200);
    const resetCode = getLatestOtp(
      "concurrent.verify@auth-test.example",
      "password_reset",
    );

    const [resetResA, resetResB] = await Promise.all([
      request(testApp).post("/api/v1/auth/reset-password").send({
        email: "concurrent.verify@auth-test.example",
        code: resetCode,
        newPassword: "NewPassword123",
      }),
      request(testApp).post("/api/v1/auth/reset-password").send({
        email: "concurrent.verify@auth-test.example",
        code: resetCode,
        newPassword: "OtherPassword456",
      }),
    ]);
    const resetStatuses = [resetResA.status, resetResB.status].sort(
      (a, b) => a - b,
    );
    expect(resetStatuses[0]).toBe(200);
    expect([400, 409]).toContain(resetStatuses[1]);

    const resetUser = await prisma.user.findUnique({
      where: { email: "concurrent.verify@auth-test.example" },
      select: { tokenVersion: true },
    });
    expect(resetUser?.tokenVersion).toBe(1);

    // 3. Concurrent verify-email/resend under cooldown (FOR UPDATE serialization).
    const resendOtps: OtpDispatchPayload[] = [];
    const cooldownApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        otpResendCooldownMs: 60_000,
        otpDispatcher: (payload) => {
          resendOtps.push(payload);
        },
      },
    });

    const resendAgent = request.agent(cooldownApp);
    const resendSignup = await resendAgent.post("/api/v1/auth/signup").send({
      fullName: "Concurrent Resend User",
      email: "concurrent.resend@auth-test.example",
      password: "StrongPassword123",
    });
    expect(resendSignup.status).toBe(201);
    resendOtps.length = 0;

    // Backdate signup OTP so cooldown has elapsed before firing concurrent resends.
    await prisma.verificationToken.updateMany({
      where: {
        email: "concurrent.resend@auth-test.example",
        purpose: "email_verification",
      },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });

    const [resendA, resendB] = await Promise.all([
      resendAgent.post("/api/v1/auth/verify-email/resend"),
      resendAgent.post("/api/v1/auth/verify-email/resend"),
    ]);
    const resendStatuses = [resendA.status, resendB.status].sort(
      (a, b) => a - b,
    );
    expect(resendStatuses).toEqual([200, 429]);
    expect(resendOtps).toHaveLength(1);

    const activeVerifyTokens = await prisma.verificationToken.count({
      where: {
        email: "concurrent.resend@auth-test.example",
        purpose: "email_verification",
        consumedAt: null,
      },
    });
    expect(activeVerifyTokens).toBe(1);
  });

  it("enforces atomic silent cooldown on forgot-password and enforces lockout & expiry on reset-password", async () => {
    const forgotOtps: OtpDispatchPayload[] = [];
    const cooldownApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        otpResendCooldownMs: 60_000,
        otpDispatcher: (payload) => {
          forgotOtps.push(payload);
        },
      },
    });

    const signupRes = await request(cooldownApp)
      .post("/api/v1/auth/signup")
      .send({
        fullName: "Forgot Cooldown User",
        email: "forgot.cooldown@auth-test.example",
        password: "StrongPassword123",
      });
    expect(signupRes.status).toBe(201);
    forgotOtps.length = 0;

    // Concurrent + sequential forgot-password calls within cooldown return generic 200
    // but only dispatch a single OTP and keep a single active token.
    const [forgotA, forgotB] = await Promise.all([
      request(cooldownApp)
        .post("/api/v1/auth/forgot-password")
        .send({ email: "forgot.cooldown@auth-test.example" }),
      request(cooldownApp)
        .post("/api/v1/auth/forgot-password")
        .send({ email: "forgot.cooldown@auth-test.example" }),
    ]);
    const forgotC = await request(cooldownApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "forgot.cooldown@auth-test.example" });
    const missingForgot = await request(cooldownApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "missing.cooldown@auth-test.example" });

    expect(forgotA.status).toBe(200);
    expect(forgotB.status).toBe(200);
    expect(forgotC.status).toBe(200);
    expect(forgotA.body).toEqual(missingForgot.body);
    expect(forgotC.body).toEqual(missingForgot.body);
    expect(forgotOtps).toHaveLength(1);

    const activeResetTokens = await prisma.verificationToken.count({
      where: {
        email: "forgot.cooldown@auth-test.example",
        purpose: "password_reset",
        consumedAt: null,
      },
    });
    expect(activeResetTokens).toBe(1);

    const validResetOtp = forgotOtps[0]?.code ?? "";
    const wrongResetOtp = validResetOtp === "000000" ? "111111" : "000000";

    // Exhaust 5 wrong attempts -> 429 OTP_MAX_ATTEMPTS_EXCEEDED even for valid code.
    for (let i = 0; i < 4; i += 1) {
      const wrongRes = await request(cooldownApp)
        .post("/api/v1/auth/reset-password")
        .send({
          email: "forgot.cooldown@auth-test.example",
          code: wrongResetOtp,
          newPassword: "NewPassword123",
        });
      expect(wrongRes.status).toBe(400);
      expect(wrongRes.body.data.code).toBe("INVALID_OR_EXPIRED_CODE");
    }

    const lockoutRes = await request(cooldownApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "forgot.cooldown@auth-test.example",
        code: wrongResetOtp,
        newPassword: "NewPassword123",
      });
    expect(lockoutRes.status).toBe(429);
    expect(lockoutRes.body.data.code).toBe("OTP_MAX_ATTEMPTS_EXCEEDED");

    const blockedValidRes = await request(cooldownApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "forgot.cooldown@auth-test.example",
        code: validResetOtp,
        newPassword: "NewPassword123",
      });
    expect(blockedValidRes.status).toBe(429);
    expect(blockedValidRes.body.data.code).toBe("OTP_MAX_ATTEMPTS_EXCEEDED");

    // Issue a fresh reset token after cooldown window elapses, then expire it.
    await prisma.verificationToken.updateMany({
      where: {
        email: "forgot.cooldown@auth-test.example",
        purpose: "password_reset",
      },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });

    const afterCooldownForgot = await request(cooldownApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "forgot.cooldown@auth-test.example" });
    expect(afterCooldownForgot.status).toBe(200);
    expect(forgotOtps).toHaveLength(2);
    const freshResetOtp = forgotOtps[1]?.code ?? "";

    await prisma.verificationToken.updateMany({
      where: {
        email: "forgot.cooldown@auth-test.example",
        purpose: "password_reset",
        consumedAt: null,
      },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    const expiredResetRes = await request(cooldownApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "forgot.cooldown@auth-test.example",
        code: freshResetOtp,
        newPassword: "NewPassword123",
      });
    expect(expiredResetRes.status).toBe(400);
    expect(expiredResetRes.body.data.code).toBe("INVALID_OR_EXPIRED_CODE");
  });

  it("enforces 72-byte UTF-8 password limit across auth and account password routes", async () => {
    const over72BytePassword = `A1${"é".repeat(36)}`; // 38 chars, 74 UTF-8 bytes
    const exact72BytePassword = `A1${"é".repeat(35)}`; // 37 chars, 72 UTF-8 bytes

    expect(over72BytePassword.length).toBeLessThan(72);
    expect(Buffer.byteLength(over72BytePassword, "utf8")).toBe(74);
    expect(Buffer.byteLength(exact72BytePassword, "utf8")).toBe(72);

    const signupOver = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "Byte Limit User",
      email: "bytelimit@auth-test.example",
      password: over72BytePassword,
    });
    expect(signupOver.status).toBe(400);
    expect(signupOver.body.data.code).toBe("VALIDATION_ERROR");
    expect(signupOver.body.data.fields.password).toBeDefined();

    const signupExact = await request(testApp)
      .post("/api/v1/auth/signup")
      .send({
        fullName: "Byte Limit User",
        email: "bytelimit@auth-test.example",
        password: exact72BytePassword,
      });
    expect(signupExact.status).toBe(201);
    const cookiePair = extractCookiePair(findAuthCookieHeader(signupExact));

    const loginOver = await request(testApp).post("/api/v1/auth/login").send({
      email: "bytelimit@auth-test.example",
      password: over72BytePassword,
    });
    expect(loginOver.status).toBe(400);
    expect(loginOver.body.data.code).toBe("VALIDATION_ERROR");

    const loginExact = await request(testApp).post("/api/v1/auth/login").send({
      email: "bytelimit@auth-test.example",
      password: exact72BytePassword,
    });
    expect(loginExact.status).toBe(200);

    const resetOver = await request(testApp)
      .post("/api/v1/auth/reset-password")
      .send({
        email: "bytelimit@auth-test.example",
        code: "123456",
        newPassword: over72BytePassword,
      });
    expect(resetOver.status).toBe(400);
    expect(resetOver.body.data.code).toBe("VALIDATION_ERROR");

    const changeCurrentOver = await request(testApp)
      .post("/api/v1/account/change-password")
      .set("Cookie", cookiePair)
      .send({
        currentPassword: over72BytePassword,
        newPassword: "ValidNewPassword123",
      });
    expect(changeCurrentOver.status).toBe(400);
    expect(changeCurrentOver.body.data.code).toBe("VALIDATION_ERROR");

    const changeNewOver = await request(testApp)
      .post("/api/v1/account/change-password")
      .set("Cookie", cookiePair)
      .send({
        currentPassword: exact72BytePassword,
        newPassword: over72BytePassword,
      });
    expect(changeNewOver.status).toBe(400);
    expect(changeNewOver.body.data.code).toBe("VALIDATION_ERROR");
  });

  it("honors rememberMe cookie persistence flags on login", async () => {
    const signupRes = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "Remember Me User",
      email: "remember@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);

    const sessionLogin = await request(testApp)
      .post("/api/v1/auth/login")
      .send({
        email: "remember@auth-test.example",
        password: "StrongPassword123",
        rememberMe: false,
      });
    expect(sessionLogin.status).toBe(200);
    const sessionCookie = findAuthCookieHeader(sessionLogin);
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(sessionCookie).toMatch(/Path=\//i);
    expect(sessionCookie).not.toMatch(/Max-Age=/i);
    expect(sessionCookie).not.toMatch(/Expires=/i);

    const persistentLogin = await request(testApp)
      .post("/api/v1/auth/login")
      .send({
        email: "remember@auth-test.example",
        password: "StrongPassword123",
        rememberMe: true,
      });
    expect(persistentLogin.status).toBe(200);
    const persistentCookie = findAuthCookieHeader(persistentLogin);
    expect(persistentCookie).toMatch(/Max-Age=/i);

    const defaultLogin = await request(testApp)
      .post("/api/v1/auth/login")
      .send({
        email: "remember@auth-test.example",
        password: "StrongPassword123",
      });
    expect(defaultLogin.status).toBe(200);
    const defaultCookie = findAuthCookieHeader(defaultLogin);
    expect(defaultCookie).toMatch(/Max-Age=/i);
  });

  it("enforces trust proxy and per-account rate limiting across rotated IPs and safely handles malformed email bodies", async () => {
    const perAccountApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      trustProxy: 1,
      enableRateLimit: true,
      rateLimit: {
        windowMs: 60_000,
        baselineLimit: 200,
        authMutationLimit: 50,
        accountAuthMutationLimit: 2,
        otpLimit: 50,
        accountOtpLimit: 2,
      },
      auth: {
        otpResendCooldownMs: 0,
        otpDispatcher: () => {},
      },
    });

    // 1. Login per-email limit across rotated X-Forwarded-For IPs & mixed casing.
    const loginVariants = [
      "Target@Auth-Test.Example",
      "  target@auth-test.example  ",
      "TARGET@AUTH-TEST.EXAMPLE",
    ];
    for (let i = 0; i < 2; i += 1) {
      const res = await request(perAccountApp)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", `203.0.113.${i + 1}`)
        .send({
          email: loginVariants[i],
          password: "WrongPassword123",
        });
      expect(res.status).toBe(401);
    }
    const loginBlocked = await request(perAccountApp)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "203.0.113.99")
      .send({
        email: loginVariants[2],
        password: "WrongPassword123",
      });
    expect(loginBlocked.status).toBe(429);
    expect(loginBlocked.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

    // 2. Forgot-password & reset-password per-email limit across rotated IPs.
    for (let i = 0; i < 2; i += 1) {
      const res = await request(perAccountApp)
        .post("/api/v1/auth/forgot-password")
        .set("X-Forwarded-For", `198.51.100.${i + 1}`)
        .send({ email: "forgot.limit@auth-test.example" });
      expect(res.status).toBe(200);
    }
    const forgotBlocked = await request(perAccountApp)
      .post("/api/v1/auth/forgot-password")
      .set("X-Forwarded-For", "198.51.100.99")
      .send({ email: "FORGOT.LIMIT@AUTH-TEST.EXAMPLE" });
    expect(forgotBlocked.status).toBe(429);
    expect(forgotBlocked.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

    for (let i = 0; i < 2; i += 1) {
      const res = await request(perAccountApp)
        .post("/api/v1/auth/reset-password")
        .set("X-Forwarded-For", `198.51.100.${i + 10}`)
        .send({
          email: "reset.limit@auth-test.example",
          code: "123456",
          newPassword: "StrongPassword123",
        });
      expect(res.status).toBe(400);
    }
    const resetBlocked = await request(perAccountApp)
      .post("/api/v1/auth/reset-password")
      .set("X-Forwarded-For", "198.51.100.98")
      .send({
        email: "RESET.LIMIT@AUTH-TEST.EXAMPLE",
        code: "123456",
        newPassword: "StrongPassword123",
      });
    expect(resetBlocked.status).toBe(429);
    expect(resetBlocked.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

    // 3. Signup per-email limit & authenticated verify-email / resend per-user limit across rotated IPs.
    const signupRes = await request(perAccountApp)
      .post("/api/v1/auth/signup")
      .set("X-Forwarded-For", "192.0.2.1")
      .send({
        fullName: "OTP Limit User",
        email: "otp.limit@auth-test.example",
        password: "StrongPassword123",
      });
    expect(signupRes.status).toBe(201);
    const otpCookie = extractCookiePair(findAuthCookieHeader(signupRes));

    const dupSignup = await request(perAccountApp)
      .post("/api/v1/auth/signup")
      .set("X-Forwarded-For", "192.0.2.2")
      .send({
        fullName: "OTP Limit User",
        email: "OTP.LIMIT@AUTH-TEST.EXAMPLE",
        password: "StrongPassword123",
      });
    expect(dupSignup.status).toBe(409);

    const signupBlocked = await request(perAccountApp)
      .post("/api/v1/auth/signup")
      .set("X-Forwarded-For", "192.0.2.3")
      .send({
        fullName: "OTP Limit User",
        email: "otp.limit@auth-test.example",
        password: "StrongPassword123",
      });
    expect(signupBlocked.status).toBe(429);

    for (let i = 0; i < 2; i += 1) {
      const res = await request(perAccountApp)
        .post("/api/v1/auth/verify-email/resend")
        .set("X-Forwarded-For", `192.0.2.${i + 10}`)
        .set("Cookie", otpCookie);
      expect(res.status).toBe(200);
    }
    const resendBlocked = await request(perAccountApp)
      .post("/api/v1/auth/verify-email/resend")
      .set("X-Forwarded-For", "192.0.2.99")
      .set("Cookie", otpCookie);
    expect(resendBlocked.status).toBe(429);

    for (let i = 0; i < 2; i += 1) {
      const res = await request(perAccountApp)
        .post("/api/v1/auth/verify-email")
        .set("X-Forwarded-For", `192.0.2.${i + 20}`)
        .set("Cookie", otpCookie)
        .send({ code: "000000" });
      expect(res.status).toBe(400);
    }
    const verifyBlocked = await request(perAccountApp)
      .post("/api/v1/auth/verify-email")
      .set("X-Forwarded-For", "192.0.2.98")
      .set("Cookie", otpCookie)
      .send({ code: "000000" });
    expect(verifyBlocked.status).toBe(429);

    // 4. Malformed email bodies must never cause 500 inside pre-validation rate limiters.
    const malformedPayloads = [
      { email: { nested: true }, password: "StrongPassword123" },
      { email: 12345, password: "StrongPassword123" },
      { email: ["array@auth-test.example"], password: "StrongPassword123" },
      {
        email: `${"a".repeat(500)}@auth-test.example`,
        password: "StrongPassword123",
      },
    ];
    for (let i = 0; i < malformedPayloads.length; i += 1) {
      const res = await request(perAccountApp)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", `203.0.113.${150 + i}`)
        .send(malformedPayloads[i]);
      expect(res.status).toBe(400);
      expect(res.body.data.code).toBe("VALIDATION_ERROR");
    }

    const arrayBodyRes = await request(perAccountApp)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "203.0.113.199")
      .set("Content-Type", "application/json")
      .send('["not-an-object"]');
    expect(arrayBodyRes.status).toBe(400);
    expect(arrayBodyRes.body.data.code).toBe("VALIDATION_ERROR");
  });

  it("logs sanitized server-side error metadata for production 5xx failures while returning generic HTTP error", async () => {
    const prodErrorApp = createApp({
      nodeEnv: "production",
      frontendOrigin: "https://masar.example",
      enableRateLimit: false,
      registerExtraRoutes: (app) => {
        app.post("/__test/prod-500", () => {
          throw new Error("Database connection detail");
        });
      },
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await request(prodErrorApp)
        .post("/__test/prod-500?secret=top-secret-query")
        .set("Cookie", `${env.COOKIE_NAME}=secret-cookie-token`)
        .send({ password: "SuperSecretPassword123" });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        status: "error",
        message: "Internal server error",
        code: "INTERNAL_ERROR",
      });
      expect(res.body.stack).toBeUndefined();

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [label, metadata] = errorSpy.mock.calls[0] ?? [];
      expect(label).toBe("Server error");
      expect(metadata).toMatchObject({
        method: "POST",
        path: "/__test/prod-500",
        statusCode: 500,
        code: "INTERNAL_ERROR",
        errorName: "Error",
        message: "Database connection detail",
      });
      const serialized = JSON.stringify(metadata);
      expect(serialized).not.toContain("top-secret-query");
      expect(serialized).not.toContain("secret-cookie-token");
      expect(serialized).not.toContain("SuperSecretPassword123");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("normalizes whitespace-padded >320-char emails into the same canonical per-account rate-limit bucket", async () => {
    const paddedLimitApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      trustProxy: 1,
      enableRateLimit: true,
      rateLimit: {
        windowMs: 60_000,
        baselineLimit: 100,
        authMutationLimit: 50,
        accountAuthMutationLimit: 2,
      },
      auth: {
        otpDispatcher: () => {},
      },
    });

    const canonicalEmail = "padded.bucket@auth-test.example";
    const paddedEmail = `${" ".repeat(350)}${canonicalEmail.toUpperCase()}${" ".repeat(40)}`;
    expect(paddedEmail.length).toBeGreaterThan(320);

    const first = await request(paddedLimitApp)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "203.0.113.201")
      .send({ email: canonicalEmail, password: "WrongPassword123" });
    expect(first.status).toBe(401);

    const second = await request(paddedLimitApp)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "203.0.113.202")
      .send({ email: paddedEmail, password: "WrongPassword123" });
    expect(second.status).toBe(401);

    const third = await request(paddedLimitApp)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "203.0.113.203")
      .send({ email: paddedEmail, password: "WrongPassword123" });
    expect(third.status).toBe(429);
    expect(third.body.data.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("avoids user/token lock-order deadlocks on concurrent resend+verify and forgot+reset and maps P2034/40P01 to 409", async () => {
    // 1. Concurrent resend + verify-email must never deadlock (500).
    const verifyAgent = request.agent(testApp);
    const signupRes = await verifyAgent.post("/api/v1/auth/signup").send({
      fullName: "Lock Order User",
      email: "lock.order@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);
    const verifyCode = getLatestOtp(
      "lock.order@auth-test.example",
      "email_verification",
    );

    const [resendRes, verifyRes] = await Promise.all([
      verifyAgent.post("/api/v1/auth/verify-email/resend"),
      verifyAgent.post("/api/v1/auth/verify-email").send({ code: verifyCode }),
    ]);
    expect(resendRes.status).not.toBe(500);
    expect(verifyRes.status).not.toBe(500);
    expect([200, 400, 409, 429]).toContain(resendRes.status);
    expect([200, 400, 409, 429]).toContain(verifyRes.status);

    // 2. Concurrent forgot-password + reset-password must never deadlock (500).
    const forgotSetup = await request(testApp)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "lock.order@auth-test.example" });
    expect(forgotSetup.status).toBe(200);
    const resetCode = getLatestOtp(
      "lock.order@auth-test.example",
      "password_reset",
    );

    const [forgotRace, resetRace] = await Promise.all([
      request(testApp)
        .post("/api/v1/auth/forgot-password")
        .send({ email: "lock.order@auth-test.example" }),
      request(testApp).post("/api/v1/auth/reset-password").send({
        email: "lock.order@auth-test.example",
        code: resetCode,
        newPassword: "UpdatedPassword123",
      }),
    ]);
    expect(forgotRace.status).toBe(200);
    expect(resetRace.status).not.toBe(500);
    expect([200, 400, 409]).toContain(resetRace.status);

    // 3. Error middleware maps Prisma P2034 and PostgreSQL 40P01 to retryable 409 CONCURRENT_CONFLICT.
    const conflictApp = createApp({
      nodeEnv: "production",
      frontendOrigin: "https://masar.example",
      enableRateLimit: false,
      registerExtraRoutes: (app) => {
        app.get("/__test/p2034", () => {
          const err = new Error("Transaction write conflict") as Error & {
            code: string;
          };
          err.code = "P2034";
          throw err;
        });
        app.get("/__test/deadlock", () => {
          const err = new Error("deadlock detected") as Error & {
            code: string;
          };
          err.code = "40P01";
          throw err;
        });
      },
    });

    const p2034Res = await request(conflictApp).get("/__test/p2034");
    expect(p2034Res.status).toBe(409);
    expect(p2034Res.body).toEqual({
      status: "fail",
      data: {
        code: "CONCURRENT_CONFLICT",
        message: "Request conflicted with a concurrent update. Please retry.",
      },
    });

    const deadlockRes = await request(conflictApp).get("/__test/deadlock");
    expect(deadlockRes.status).toBe(409);
    expect(deadlockRes.body.data.code).toBe("CONCURRENT_CONFLICT");
  });

  it("rejects placeholder/low-entropy OTP_PEPPER in production and trust-all or oversized TRUST_PROXY settings", () => {
    const baseProdEnv = {
      NODE_ENV: "production",
      PORT: "4000",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/masar",
      FRONTEND_ORIGIN: "https://masar.example",
      JWT_SECRET: "prod-jwt-secret-that-is-at-least-32-characters",
    };

    const invalidProductionPeppers = [
      "replace-with-at-least-32-random-otp-pepper-characters",
      "REPLACE-WITH-MY-CUSTOM-SECRET-VALUE-1234567890",
      "masar-dev-test-only-otp-pepper-replace-in-production-32b",
      "a".repeat(40),
    ];

    for (const pepper of invalidProductionPeppers) {
      expect(
        envSchema.safeParse({
          ...baseProdEnv,
          OTP_PEPPER: pepper,
        }).success,
      ).toBe(false);
    }

    expect(() => parseTrustProxyValue("0.0.0.0/0")).toThrow();
    expect(() => parseTrustProxyValue("::/0")).toThrow();
    expect(() => parseTrustProxyValue("loopback, 0.0.0.0/0")).toThrow();
    expect(() => parseTrustProxyValue("11")).toThrow();
    expect(() => parseTrustProxyValue("999")).toThrow();
    expect(() => parseTrustProxyValue("999999999999999999999")).toThrow();
    expect(() => parseTrustProxyValue(11)).toThrow();
    expect(parseTrustProxyValue("10")).toBe(10);
    expect(parseTrustProxyValue("::1/128")).toBe("::1/128");
  });

  it("handles concurrent first-time Google OAuth logins cleanly and rejects non-JSON 200 tokeninfo bodies with 401", async () => {
    const clientId = "test-google-client-id.apps.googleusercontent.com";

    // 1. Two concurrent first-time Google OAuth logins for the same new user both return 200 with same user ID.
    const concurrentGoogleApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: false,
      auth: {
        googleClientId: clientId,
        verifyGoogleIdToken: async () => ({
          sub: "google-sub-concurrent-first-time",
          email: "concurrent.google@auth-test.example",
          fullName: "Concurrent Google User",
          emailVerified: true,
        }),
      },
    });

    const [firstGoogleRes, secondGoogleRes] = await Promise.all([
      request(concurrentGoogleApp)
        .post("/api/v1/auth/google")
        .send({ idToken: "first-time-token" }),
      request(concurrentGoogleApp)
        .post("/api/v1/auth/google")
        .send({ idToken: "first-time-token" }),
    ]);

    expect(firstGoogleRes.status).toBe(200);
    expect(secondGoogleRes.status).toBe(200);
    expect(firstGoogleRes.body.data.user.id).toBe(
      secondGoogleRes.body.data.user.id,
    );

    // 2. Malformed non-JSON or null 200 responses from tokeninfo map to 401 INVALID_GOOGLE_TOKEN.
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(
        async () =>
          new Response("<html>not json</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
      ) as typeof fetch;

      await expect(
        defaultGoogleIdTokenVerifier("malformed-html-token", clientId),
      ).rejects.toMatchObject({
        statusCode: 401,
        code: "INVALID_GOOGLE_TOKEN",
      });

      globalThis.fetch = vi.fn(
        async () =>
          new Response("null", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ) as typeof fetch;

      await expect(
        defaultGoogleIdTokenVerifier("null-json-token", clientId),
      ).rejects.toMatchObject({
        statusCode: 401,
        code: "INVALID_GOOGLE_TOKEN",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("surfaces 5xx on POST /api/v1/auth/logout during unexpected DB errors and does not log 501 fail responses via console.error", async () => {
    const signupRes = await request(testApp).post("/api/v1/auth/signup").send({
      fullName: "Logout DB Error User",
      email: "logout.dberr@auth-test.example",
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);
    const cookiePair = extractCookiePair(findAuthCookieHeader(signupRes));

    const findUniqueSpy = vi
      .spyOn(prisma.user, "findUnique")
      .mockRejectedValueOnce(new Error("Simulated PostgreSQL outage"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const outageLogoutRes = await request(testApp)
        .post("/api/v1/auth/logout")
        .set("Cookie", cookiePair);
      expect(outageLogoutRes.status).toBe(500);
      expect(outageLogoutRes.body.status).toBe("error");
      expect(outageLogoutRes.body.code).toBe("INTERNAL_ERROR");

      errorSpy.mockClear();
      warnSpy.mockClear();

      // Expected 501 GOOGLE_AUTH_NOT_CONFIGURED (jsendStatus: "fail") must not invoke console.error stack logging.
      const unconfiguredRes = await request(testApp)
        .post("/api/v1/auth/google")
        .send({ idToken: "dummy-token" });
      expect(unconfiguredRes.status).toBe(501);
      expect(unconfiguredRes.body.data.code).toBe("GOOGLE_AUTH_NOT_CONFIGURED");
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      findUniqueSpy.mockRestore();
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
