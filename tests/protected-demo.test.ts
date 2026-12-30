import bcrypt from "bcrypt";
import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedCatalog } from "../prisma/seed-catalog.js";
import { createApp } from "../src/app.js";
import { envSchema } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import type {
  CorporateInviteDispatcher,
  OtpDispatcher,
} from "../src/services/notification.service.js";
import { parseProtectedDemoEmails } from "../src/utils/demo-account.js";

describe("Protected portfolio demo account runtime guards (PROTECTED_DEMO_EMAILS)", () => {
  const suffix = crypto.randomBytes(4).toString("hex");
  const demoEmail = `demo.${suffix}@masar.test`;
  const demoEmployeeEmail = `emp.${suffix}@demo.masar.example`;
  const regularEmail = `owner.${suffix}@showcase-test.example`;
  const demoPassword = "DemoGuardPass1!";
  const regularPassword = "RegularOwnerPass1!";
  const demoOrgId = crypto.randomUUID();
  const regularOrgId = crypto.randomUUID();

  let demoUserId = "";
  let demoAdminMemberId = "";
  let demoEmployeeMemberId = "";
  let demoPendingMemberId = "";
  let regularUserId = "";
  let vehicleClassId = "";

  const otpSpy = vi.fn<OtpDispatcher>();
  const inviteSpy = vi.fn<CorporateInviteDispatcher>();

  const app = createApp({
    nodeEnv: "test",
    enableRateLimit: false,
    protectedDemoEmails: parseProtectedDemoEmails(demoEmail.toUpperCase()),
    auth: { otpDispatcher: otpSpy, otpResendCooldownMs: 0 },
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

    const [demoUser, demoEmployee, regularUser] = await Promise.all([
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
    const userIds = [demoUserId, regularUserId].filter(Boolean);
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
          email: { in: [demoEmail, demoEmployeeEmail, regularEmail] },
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

    it("blocks forgot-password SMTP/token creation, reset-password, and verify-email resend", async () => {
      otpSpy.mockClear();

      const forgotRes = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: demoEmail });
      expect(forgotRes.status).toBe(200);
      expect(otpSpy).not.toHaveBeenCalled();

      const tokens = await prisma.verificationToken.count({
        where: { email: demoEmail, purpose: "password_reset" },
      });
      expect(tokens).toBe(0);

      const resetRes = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({
          email: demoEmail,
          code: "123456",
          newPassword: "NewPassword99!",
        });
      expect(resetRes.status).toBe(403);
      expect(resetRes.body.data.code).toBe("DEMO_ACCOUNT_RESTRICTED");

      const agent = request.agent(app);
      await agent
        .post("/api/v1/auth/login")
        .send({ email: demoEmail, password: demoPassword });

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

      // Revert synthetic employee back to employee.
      expect(
        (
          await agent
            .patch(`/api/v1/corporate/members/${demoEmployeeMemberId}/role`)
            .send({ role: "employee" })
        ).status,
      ).toBe(200);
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
    });
  });
});
