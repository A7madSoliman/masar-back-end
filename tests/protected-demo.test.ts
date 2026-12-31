import bcrypt from "bcrypt";
import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedCatalog } from "../prisma/seed-catalog.js";
import { createApp } from "../src/app.js";
import { env, envSchema } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import type { GoogleIdTokenVerifier } from "../src/services/auth.service.js";
import type {
  CorporateInviteDispatcher,
  OtpDispatcher,
} from "../src/services/notification.service.js";
import { hashOtpCode } from "../src/utils/crypto.js";
import { parseProtectedDemoEmails } from "../src/utils/demo-account.js";

describe("Protected portfolio demo account runtime guards (PROTECTED_DEMO_EMAILS)", () => {
  const suffix = crypto.randomBytes(4).toString("hex");
  const demoEmail = `demo.${suffix}@masar.test`;
  const unseededProtectedEmail = `preseed.${suffix}@masar.test`;
  const unverifiedProtectedEmail = `unverified.${suffix}@masar.test`;
  const demoEmployeeEmail = `emp.${suffix}@demo.masar.example`;
  const regularEmail = `owner.${suffix}@showcase-test.example`;
  const regularGoogleEmail = `google-regular.${suffix}@showcase-test.example`;
  const regularSignupEmail = `signup-regular.${suffix}@showcase-test.example`;
  const demoPassword = "DemoGuardPass1!";
  const regularPassword = "RegularOwnerPass1!";
  const demoOrgId = crypto.randomUUID();
  const regularOrgId = crypto.randomUUID();

  let demoUserId = "";
  let unverifiedProtectedUserId = "";
  let demoAdminMemberId = "";
  let demoEmployeeMemberId = "";
  let demoPendingMemberId = "";
  let regularUserId = "";
  let vehicleClassId = "";

  const otpSpy = vi.fn<OtpDispatcher>();
  const inviteSpy = vi.fn<CorporateInviteDispatcher>();
  const googleVerifierSpy = vi.fn<GoogleIdTokenVerifier>();

  const app = createApp({
    nodeEnv: "test",
    enableRateLimit: false,
    protectedDemoEmails: parseProtectedDemoEmails(
      `${demoEmail.toUpperCase()}, ${unseededProtectedEmail}, ${unverifiedProtectedEmail}`,
    ),
    auth: {
      otpDispatcher: otpSpy,
      otpResendCooldownMs: 0,
      googleClientId: "test-google-client-id",
      verifyGoogleIdToken: googleVerifierSpy,
    },
    corporate: { inviteDispatcher: inviteSpy, inviteResendCooldownMs: 0 },
  });

  beforeAll(async () => {
    await seedCatalog(prisma);
    const vc = await prisma.vehicleClass.findUniqueOrThrow({
      where: { slug: "executive-sedan" },
    });
    vehicleClassId = vc.id;

    const [demoHash, regularHash] = await Promise.all([
      bcrypt.hash(demoPassword, 4),
      bcrypt.hash(regularPassword, 4),
    ]);

    await prisma.organization.createMany({
      data: [
        { id: demoOrgId, name: "Protected Demo Org" },
        { id: regularOrgId, name: "Unrestricted Owner Org" },
      ],
    });

    const [demoUser, unverifiedProtectedUser, demoEmployee, regularUser] =
      await Promise.all([
        prisma.user.create({
          data: {
            email: demoEmail,
            fullName: "Demo Admin",
            phone: "+201001112201",
            emailVerifiedAt: new Date("2026-08-01T10:00:00Z"),
            passwordHash: demoHash,
          },
        }),
        prisma.user.create({
          data: {
            email: unverifiedProtectedEmail,
            fullName: "Unverified Protected Demo",
            emailVerifiedAt: null,
            passwordHash: demoHash,
          },
        }),
        prisma.user.create({
          data: {
            email: demoEmployeeEmail,
            fullName: "Synthetic Employee",
            emailVerifiedAt: new Date("2026-08-01T10:00:00Z"),
            passwordHash: null,
          },
        }),
        prisma.user.create({
          data: {
            email: regularEmail,
            fullName: "Regular Admin",
            phone: "+201002223301",
            emailVerifiedAt: new Date("2026-08-01T10:00:00Z"),
            passwordHash: regularHash,
          },
        }),
      ]);

    demoUserId = demoUser.id;
    unverifiedProtectedUserId = unverifiedProtectedUser.id;
    regularUserId = regularUser.id;

    const [mDemoAdmin, mDemoEmp, mDemoPending] = await Promise.all([
      prisma.organizationMember.create({
        data: {
          organizationId: demoOrgId,
          userId: demoUser.id,
          invitedEmail: demoEmail,
          displayName: "Demo Admin",
          role: "admin",
          status: "active",
          joinedAt: new Date("2026-08-01T10:00:00Z"),
        },
      }),
      prisma.organizationMember.create({
        data: {
          organizationId: demoOrgId,
          userId: demoEmployee.id,
          invitedEmail: demoEmployeeEmail,
          displayName: "Synthetic Employee",
          role: "employee",
          status: "active",
          joinedAt: new Date("2026-08-01T10:00:00Z"),
        },
      }),
      prisma.organizationMember.create({
        data: {
          organizationId: demoOrgId,
          userId: null,
          invitedEmail: `pending.${suffix}@demo.masar.example`,
          displayName: "Pending Synthetic",
          role: "employee",
          status: "pending",
          invitedAt: new Date("2026-08-01T10:00:00Z"),
        },
      }),
      prisma.organizationMember.create({
        data: {
          organizationId: regularOrgId,
          userId: regularUser.id,
          invitedEmail: regularEmail,
          displayName: "Regular Admin",
          role: "admin",
          status: "active",
          joinedAt: new Date("2026-08-01T10:00:00Z"),
        },
      }),
    ]);

    demoAdminMemberId = mDemoAdmin.id;
    demoEmployeeMemberId = mDemoEmp.id;
    demoPendingMemberId = mDemoPending.id;
  });

  afterAll(async () => {
    const allTestEmails = [
      demoEmail,
      unseededProtectedEmail,
      unverifiedProtectedEmail,
      demoEmployeeEmail,
      regularEmail,
      regularGoogleEmail,
      regularSignupEmail,
    ];
    const foundUsers = await prisma.user.findMany({
      where: { email: { in: allTestEmails } },
      select: { id: true },
    });
    const userIds = Array.from(
      new Set([
        ...[demoUserId, unverifiedProtectedUserId, regularUserId].filter(
          Boolean,
        ),
        ...foundUsers.map((u) => u.id),
      ]),
    );
    const orgIds = [demoOrgId, regularOrgId];
    const trips = await prisma.trip.findMany({
      where: {
        OR: [{ organizationId: { in: orgIds } }, { userId: { in: userIds } }],
      },
      select: { id: true },
    });
    const tripIds = trips.map((t) => t.id);
    const holds = await prisma.bookingHold.findMany({
      where: {
        OR: [{ organizationId: { in: orgIds } }, { userId: { in: userIds } }],
      },
      select: { id: true },
    });
    const holdIds = holds.map((h) => h.id);

    await prisma.$transaction(async (tx) => {
      if (tripIds.length > 0) {
        await tx.receipt.deleteMany({ where: { tripId: { in: tripIds } } });
      }
      if (tripIds.length > 0 || holdIds.length > 0) {
        await tx.payment.deleteMany({
          where: {
            OR: [
              ...(tripIds.length > 0 ? [{ tripId: { in: tripIds } }] : []),
              ...(holdIds.length > 0
                ? [{ bookingHoldId: { in: holdIds } }]
                : []),
            ],
          },
        });
      }
      if (tripIds.length > 0) {
        await tx.trip.deleteMany({ where: { id: { in: tripIds } } });
      }
      if (holdIds.length > 0) {
        await tx.bookingHold.deleteMany({ where: { id: { in: holdIds } } });
      }
      await tx.verificationToken.deleteMany({
        where: {
          OR: [
            { email: { in: allTestEmails } },
            { userId: { in: userIds } },
            { organizationMember: { organizationId: { in: orgIds } } },
          ],
        },
      });
      await tx.organizationMember.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await tx.organization.deleteMany({ where: { id: { in: orgIds } } });
      await tx.user.deleteMany({
        where: {
          email: { in: allTestEmails },
        },
      });
    });

    await disconnectPrisma();
  });

  describe("env & parser validation", () => {
    it("parses comma-separated PROTECTED_DEMO_EMAILS into a lowercase Set and defaults empty", () => {
      expect(parseProtectedDemoEmails(undefined).size).toBe(0);
      expect(parseProtectedDemoEmails("   ").size).toBe(0);
      expect(
        Array.from(
          parseProtectedDemoEmails(" DEMO@Masar.Test , other@example.com "),
        ),
      ).toEqual(["demo@masar.test", "other@example.com"]);
      expect(() => parseProtectedDemoEmails("not-an-email")).toThrow(
        /PROTECTED_DEMO_EMAILS/,
      );

      const parsedEnv = envSchema.parse({
        NODE_ENV: "test",
        DATABASE_URL:
          "postgresql://postgres:postgres@localhost:5432/masar_test",
        FRONTEND_ORIGIN: "http://localhost:3000",
        JWT_SECRET: "a".repeat(16) + "b1c2d3e4f5g6h7i8",
        PROTECTED_DEMO_EMAILS: "Demo@Masar.Test",
      });
      expect(parsedEnv.PROTECTED_DEMO_EMAILS.has("demo@masar.test")).toBe(true);
    });
  });

  describe("protected demo account restrictions & multi-session logout isolation", () => {
    it("preserves other concurrent visitor sessions when one demo session logs out", async () => {
      const visitorA = request.agent(app);
      const visitorB = request.agent(app);

      expect(
        (
          await visitorA
            .post("/api/v1/auth/login")
            .send({ email: demoEmail, password: demoPassword })
        ).status,
      ).toBe(200);
      expect(
        (
          await visitorB
            .post("/api/v1/auth/login")
            .send({ email: demoEmail, password: demoPassword })
        ).status,
      ).toBe(200);

      const beforeUser = await prisma.user.findUniqueOrThrow({
        where: { id: demoUserId },
        select: { tokenVersion: true },
      });

      const logoutRes = await visitorA.post("/api/v1/auth/logout");
      expect(logoutRes.status).toBe(200);

      // Visitor A's cookie was cleared, but Visitor B's session remains active!
      expect((await visitorA.get("/api/v1/auth/me")).status).toBe(401);
      expect((await visitorB.get("/api/v1/auth/me")).status).toBe(200);

      const afterUser = await prisma.user.findUniqueOrThrow({
        where: { id: demoUserId },
        select: { tokenVersion: true },
      });
      expect(afterUser.tokenVersion).toBe(beforeUser.tokenVersion);
    });

    it("keeps protected recovery indistinguishable from a non-existing email while blocking OTP, SMTP, tokens, legacy-token reset, and verify-email resend", async () => {
      otpSpy.mockClear();
      const missingEmail = `missing.${suffix}@masar.test`;

      const forgotRes = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: demoEmail });
      const missingForgotRes = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: missingEmail });
      expect(forgotRes.status).toBe(200);
      expect(missingForgotRes.status).toBe(200);
      expect(forgotRes.body).toEqual(missingForgotRes.body);
      expect(otpSpy).not.toHaveBeenCalled();

      const tokens = await prisma.verificationToken.count({
        where: {
          email: { in: [demoEmail, missingEmail] },
          purpose: "password_reset",
        },
      });
      expect(tokens).toBe(0);

      const agent = request.agent(app);
      const loginBefore = await agent
        .post("/api/v1/auth/login")
        .send({ email: demoEmail, password: demoPassword });
      expect(loginBefore.status).toBe(200);

      const resetBody = {
        email: demoEmail,
        code: "123456",
        newPassword: "NewPassword99!",
      };
      const resetRes = await agent
        .post("/api/v1/auth/reset-password")
        .send(resetBody);
      const missingResetRes = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ ...resetBody, email: missingEmail });
      expect(resetRes.status).toBe(400);
      expect(resetRes.body.data.code).toBe("INVALID_OR_EXPIRED_CODE");
      expect(missingResetRes.status).toBe(400);
      expect(resetRes.body).toEqual(missingResetRes.body);

      // Existing demo session and password remain intact and usable.
      expect((await agent.get("/api/v1/auth/me")).status).toBe(200);
      const loginAfter = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: demoEmail, password: demoPassword });
      expect(loginAfter.status).toBe(200);

      // Even a pre-existing legacy reset token cannot change the demo password
      // or consume attempts.
      const legacyCode = "654321";
      const legacyToken = await prisma.verificationToken.create({
        data: {
          userId: demoUserId,
          email: demoEmail,
          purpose: "password_reset",
          tokenHash: hashOtpCode({
            purpose: "password_reset",
            email: demoEmail,
            code: legacyCode,
            pepper: env.OTP_PEPPER,
          }),
          expiresAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });
      try {
        const beforeUser = await prisma.user.findUniqueOrThrow({
          where: { id: demoUserId },
          select: { passwordHash: true, tokenVersion: true },
        });

        const legacyResetRes = await agent
          .post("/api/v1/auth/reset-password")
          .send({
            email: demoEmail,
            code: legacyCode,
            newPassword: "LegacyBypass99!",
          });
        expect(legacyResetRes.status).toBe(400);
        expect(legacyResetRes.body.data.code).toBe("INVALID_OR_EXPIRED_CODE");

        const afterUser = await prisma.user.findUniqueOrThrow({
          where: { id: demoUserId },
          select: { passwordHash: true, tokenVersion: true },
        });
        expect(afterUser).toEqual(beforeUser);
        expect(
          await prisma.verificationToken.findUniqueOrThrow({
            where: { id: legacyToken.id },
            select: { consumedAt: true, attempts: true },
          }),
        ).toEqual({ consumedAt: null, attempts: 0 });
        expect((await agent.get("/api/v1/auth/me")).status).toBe(200);
      } finally {
        await prisma.verificationToken.delete({
          where: { id: legacyToken.id },
        });
      }

      const resendRes = await agent.post("/api/v1/auth/verify-email/resend");
      expect(resendRes.status).toBe(403);
      expect(resendRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");
      expect(otpSpy).not.toHaveBeenCalled();
    });

    it("blocks profile edits, password changes, corporate invites/resends, and demo admin role/disable mutations", async () => {
      inviteSpy.mockClear();
      const agent = request.agent(app);
      await agent
        .post("/api/v1/auth/login")
        .send({ email: demoEmail, password: demoPassword });

      const profileRes = await agent
        .patch("/api/v1/account/profile")
        .send({ fullName: "Attempted Defacement" });
      expect(profileRes.status).toBe(403);
      expect(profileRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");

      const immutableEmailRes = await agent
        .patch("/api/v1/account/profile")
        .send({ email: demoEmail });
      expect(immutableEmailRes.status).toBe(400);
      expect(immutableEmailRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(immutableEmailRes.body.data.fields.email).toEqual([
        "Email address cannot be changed",
      ]);

      const changePwRes = await agent
        .post("/api/v1/account/change-password")
        .send({
          currentPassword: demoPassword,
          newPassword: "HijackedPass99!",
          confirmPassword: "HijackedPass99!",
        });
      expect(changePwRes.status).toBe(403);
      expect(changePwRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");

      const inviteRes = await agent
        .post("/api/v1/corporate/members/invite")
        .send({
          email: "victim@external.example",
          role: "employee",
          fullName: "External Victim",
        });
      expect(inviteRes.status).toBe(403);
      expect(inviteRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");
      expect(inviteSpy).not.toHaveBeenCalled();

      const resendInviteRes = await agent.post(
        `/api/v1/corporate/members/${demoPendingMemberId}/resend-invite`,
      );
      expect(resendInviteRes.status).toBe(403);
      expect(resendInviteRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");
      expect(inviteSpy).not.toHaveBeenCalled();

      // Promoting a non-protected synthetic employee IS allowed...
      const promoteEmpRes = await agent
        .patch(`/api/v1/corporate/members/${demoEmployeeMemberId}/role`)
        .send({ role: "admin" });
      expect(promoteEmpRes.status).toBe(200);

      // ...but demoting or disabling the protected demo admin is STILL blocked (defense-in-depth beyond Last Active Admin)!
      const demoteAdminRes = await agent
        .patch(`/api/v1/corporate/members/${demoAdminMemberId}/role`)
        .send({ role: "employee" });
      expect(demoteAdminRes.status).toBe(403);
      expect(demoteAdminRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");

      const disableAdminRes = await agent.post(
        `/api/v1/corporate/members/${demoAdminMemberId}/disable`,
      );
      expect(disableAdminRes.status).toBe(403);
      expect(disableAdminRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");

      // Reactivating an already-active protected member ALSO returns 403 DEMO_ACCOUNT_RESTRICTED
      // (protected guard runs before status-transition checks).
      const reactivateActiveAdminRes = await agent.post(
        `/api/v1/corporate/members/${demoAdminMemberId}/reactivate`,
      );
      expect(reactivateActiveAdminRes.status).toBe(403);
      expect(reactivateActiveAdminRes.body.data.code).toBe(
        "DEMO_ACCOUNT_RESTRICTED",
      );

      // Revert synthetic employee back to employee.
      expect(
        (
          await agent
            .patch(`/api/v1/corporate/members/${demoEmployeeMemberId}/role`)
            .send({ role: "employee" })
        ).status,
      ).toBe(200);
    });

    it("blocks personal booking cancellation for the protected demo account without mutating the trip", async () => {
      const reference = `MSR-20991231-${String(crypto.randomInt(1000, 10000))}`;
      const trip = await prisma.trip.create({
        data: {
          reference,
          scope: "personal",
          userId: demoUserId,
          service: "pointToPoint",
          timing: "scheduled",
          status: "booked",
          paymentStatus: "paid",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: new Date("2099-01-02T10:00:00.000Z"),
          bookedAt: new Date("2026-08-01T10:00:00.000Z"),
          vehicleClassSlug: "executive-sedan",
          vehicleClassNameSnapshot: "Executive Sedan",
          pricingKind: "customQuote",
          fareCents: 15000,
          currency: "USD",
          contactName: "Demo Admin",
          contactEmail: demoEmail,
          contactPhone: "+201001112201",
          passengerName: "Demo Admin",
          isAirportPickup: false,
        },
        select: { id: true },
      });

      const agent = request.agent(app);
      await agent
        .post("/api/v1/auth/login")
        .send({ email: demoEmail, password: demoPassword });

      const cancelRes = await agent.post(
        `/api/v1/account/bookings/${reference}/cancel`,
      );
      expect(cancelRes.status).toBe(403);
      expect(cancelRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");

      const persisted = await prisma.trip.findUniqueOrThrow({
        where: { id: trip.id },
        select: { status: true, paymentStatus: true },
      });
      expect(persisted).toEqual({ status: "booked", paymentStatus: "paid" });
    });

    it("blocks non-protected org admins from inviting or resending invites targeting protected demo emails", async () => {
      inviteSpy.mockClear();
      const regularAgent = request.agent(app);
      await regularAgent
        .post("/api/v1/auth/login")
        .send({ email: regularEmail, password: regularPassword });

      const membersBefore = await prisma.organizationMember.count({
        where: { organizationId: regularOrgId },
      });
      const tokensBefore = await prisma.verificationToken.count({
        where: { email: demoEmail, purpose: "corporate_invite" },
      });

      const inviteTargetRes = await regularAgent
        .post("/api/v1/corporate/members/invite")
        .send({
          email: demoEmail.toUpperCase(),
          role: "employee",
          fullName: "Protected Target",
        });
      expect(inviteTargetRes.status).toBe(403);
      expect(inviteTargetRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");
      expect(inviteSpy).not.toHaveBeenCalled();

      expect(
        await prisma.organizationMember.count({
          where: { organizationId: regularOrgId },
        }),
      ).toBe(membersBefore);
      expect(
        await prisma.verificationToken.count({
          where: { email: demoEmail, purpose: "corporate_invite" },
        }),
      ).toBe(tokensBefore);

      // Seed a pre-existing pending member row in regularOrgId targeting a protected email.
      const originalInvitedAt = new Date("2026-08-05T10:00:00Z");
      const pendingProtectedTarget = await prisma.organizationMember.create({
        data: {
          organizationId: regularOrgId,
          userId: null,
          invitedEmail: demoEmail,
          displayName: "Pre-existing Protected Pending",
          role: "employee",
          status: "pending",
          invitedAt: originalInvitedAt,
        },
      });

      try {
        const resendTargetRes = await regularAgent.post(
          `/api/v1/corporate/members/${pendingProtectedTarget.id}/resend-invite`,
        );
        expect(resendTargetRes.status).toBe(403);
        expect(resendTargetRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");
        expect(inviteSpy).not.toHaveBeenCalled();

        // Zero DB mutation: invitedAt unchanged and zero invite tokens created.
        const reloaded = await prisma.organizationMember.findUniqueOrThrow({
          where: { id: pendingProtectedTarget.id },
          select: { invitedAt: true },
        });
        expect(reloaded.invitedAt?.toISOString()).toBe(
          originalInvitedAt.toISOString(),
        );
        expect(
          await prisma.verificationToken.count({
            where: {
              organizationMemberId: pendingProtectedTarget.id,
              purpose: "corporate_invite",
            },
          }),
        ).toBe(0);

        // Role change, disable, and reactivate targeting a non-active protected member
        // must all return 403 DEMO_ACCOUNT_RESTRICTED BEFORE status-transition checks (409).
        const roleOnPendingRes = await regularAgent
          .patch(`/api/v1/corporate/members/${pendingProtectedTarget.id}/role`)
          .send({ role: "admin" });
        expect(roleOnPendingRes.status).toBe(403);
        expect(roleOnPendingRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");

        const disableOnPendingRes = await regularAgent.post(
          `/api/v1/corporate/members/${pendingProtectedTarget.id}/disable`,
        );
        expect(disableOnPendingRes.status).toBe(403);
        expect(disableOnPendingRes.body.data.code).toBe(
          "DEMO_ACCOUNT_RESTRICTED",
        );

        const reactivateOnPendingRes = await regularAgent.post(
          `/api/v1/corporate/members/${pendingProtectedTarget.id}/reactivate`,
        );
        expect(reactivateOnPendingRes.status).toBe(403);
        expect(reactivateOnPendingRes.body.data.code).toBe(
          "DEMO_ACCOUNT_RESTRICTED",
        );

        // Even if the protected member row is disabled with a userId, reactivate is still blocked.
        await prisma.organizationMember.update({
          where: { id: pendingProtectedTarget.id },
          data: { status: "disabled", userId: demoUserId },
        });
        const reactivateDisabledProtectedRes = await regularAgent.post(
          `/api/v1/corporate/members/${pendingProtectedTarget.id}/reactivate`,
        );
        expect(reactivateDisabledProtectedRes.status).toBe(403);
        expect(reactivateDisabledProtectedRes.body.data.code).toBe(
          "DEMO_ACCOUNT_RESTRICTED",
        );
      } finally {
        await prisma.organizationMember.delete({
          where: { id: pendingProtectedTarget.id },
        });
      }
    });

    it("blocks signup squatting and Google sign-in/linking for protected demo emails", async () => {
      otpSpy.mockClear();
      googleVerifierSpy.mockReset();

      // 1. Pre-seed signup squatting blocked with zero DB mutation & zero OTP dispatch.
      const signupProtectedRes = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          fullName: "Squatter Account",
          email: unseededProtectedEmail.toUpperCase(),
          password: "SquatterPassword1!",
        });
      expect(signupProtectedRes.status).toBe(403);
      expect(signupProtectedRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");
      expect(otpSpy).not.toHaveBeenCalled();
      expect(
        await prisma.user.findUnique({
          where: { email: unseededProtectedEmail },
        }),
      ).toBeNull();

      // 2. Google auth targeting an existing verified protected user is blocked without linking googleSub.
      googleVerifierSpy.mockResolvedValueOnce({
        sub: `google-sub-demo-${suffix}`,
        email: demoEmail.toUpperCase(),
        fullName: "Google Attacker",
        emailVerified: true,
      });
      const googleDemoRes = await request(app)
        .post("/api/v1/auth/google")
        .send({ idToken: "fake-demo-id-token" });
      expect(googleDemoRes.status).toBe(403);
      expect(googleDemoRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");
      const demoAfterGoogle = await prisma.user.findUniqueOrThrow({
        where: { id: demoUserId },
        select: { googleSub: true, passwordHash: true },
      });
      expect(demoAfterGoogle.googleSub).toBeNull();
      expect(demoAfterGoogle.passwordHash).not.toBeNull();

      // 3. Google auth targeting an unverified protected user does NOT null passwordHash or link googleSub.
      const unverifiedBefore = await prisma.user.findUniqueOrThrow({
        where: { id: unverifiedProtectedUserId },
        select: { googleSub: true, passwordHash: true, tokenVersion: true },
      });
      googleVerifierSpy.mockResolvedValueOnce({
        sub: `google-sub-unverified-${suffix}`,
        email: unverifiedProtectedEmail,
        fullName: "Google Claimer",
        emailVerified: true,
      });
      const googleUnverifiedRes = await request(app)
        .post("/api/v1/auth/google")
        .send({ idToken: "fake-unverified-id-token" });
      expect(googleUnverifiedRes.status).toBe(403);
      expect(googleUnverifiedRes.body.data.code).toBe(
        "DEMO_ACCOUNT_RESTRICTED",
      );
      const unverifiedAfter = await prisma.user.findUniqueOrThrow({
        where: { id: unverifiedProtectedUserId },
        select: { googleSub: true, passwordHash: true, tokenVersion: true },
      });
      expect(unverifiedAfter).toEqual(unverifiedBefore);
    });

    it("still allows full simulated booking holds and checkout for protected demo visitors", async () => {
      const agent = request.agent(app);
      await agent
        .post("/api/v1/auth/login")
        .send({ email: demoEmail, password: demoPassword });

      const scheduledAt = new Date(
        Date.now() + 2 * 24 * 60 * 60 * 1000,
      ).toISOString();

      const holdRes = await agent.post("/api/v1/booking/holds").send({
        scope: "personal",
        service: "pointToPoint",
        timing: "scheduled",
        pickupLocation: "Cairo Airport",
        dropoffLocation: "Zamalek",
        scheduledAt,
        passengers: 2,
        luggage: 2,
        vehicleClassId,
        pricingKind: "customQuote",
        contactName: "Demo Admin",
        contactEmail: demoEmail,
        contactPhone: "+201001112201",
        passengerName: "Demo Admin",
      });
      expect(holdRes.status).toBe(201);

      const checkoutRes = await agent.post("/api/v1/booking/payments").send({
        holdId: holdRes.body.data.hold.id,
        idempotencyKey: `demo-booking-${suffix}`,
      });
      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.data.paymentStatus).toBe("paid");
    });
  });

  describe("non-protected accounts remain completely unrestricted", () => {
    it("allows profile update, forgot-password dispatch, corporate invite, and tokenVersion revocation on logout", async () => {
      otpSpy.mockClear();
      inviteSpy.mockClear();

      const session1 = request.agent(app);
      const session2 = request.agent(app);

      await session1
        .post("/api/v1/auth/login")
        .send({ email: regularEmail, password: regularPassword });
      await session2
        .post("/api/v1/auth/login")
        .send({ email: regularEmail, password: regularPassword });

      const profileRes = await session1
        .patch("/api/v1/account/profile")
        .send({ fullName: "Updated Regular Admin" });
      expect(profileRes.status).toBe(200);

      const inviteRes = await session1
        .post("/api/v1/corporate/members/invite")
        .send({
          email: `invited.${suffix}@example.com`,
          role: "employee",
          fullName: "Invited Colleague",
        });
      expect(inviteRes.status).toBe(201);
      expect(inviteSpy).toHaveBeenCalledTimes(1);

      const forgotRes = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: regularEmail });
      expect(forgotRes.status).toBe(200);
      expect(otpSpy).toHaveBeenCalledTimes(1);

      // Logout revokes tokenVersion normally for non-protected users.
      await session1.post("/api/v1/auth/logout");
      expect((await session2.get("/api/v1/auth/me")).status).toBe(401);

      // Non-protected signup and Google sign-in remain completely unaffected.
      const signupRes = await request(app).post("/api/v1/auth/signup").send({
        fullName: "Regular New User",
        email: regularSignupEmail,
        password: "RegularSignup1!",
      });
      expect(signupRes.status).toBe(201);

      googleVerifierSpy.mockResolvedValueOnce({
        sub: `google-sub-regular-${suffix}`,
        email: regularGoogleEmail,
        fullName: "Regular Google User",
        emailVerified: true,
      });
      const googleRes = await request(app)
        .post("/api/v1/auth/google")
        .send({ idToken: "fake-regular-id-token" });
      expect(googleRes.status).toBe(200);
      expect(googleRes.body.data.user.email).toBe(regularGoogleEmail);
    });
  });
});
