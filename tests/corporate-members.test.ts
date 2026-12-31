import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import type {
  CorporateRole,
  MemberStatus,
} from "../src/generated/prisma/enums.js";
import type {
  CorporateInviteDispatchPayload,
  OtpDispatchPayload,
} from "../src/services/notification.service.js";
import { hashPassword } from "../src/utils/crypto.js";
import { signAuthToken } from "../src/utils/jwt.js";

const TEST_DOMAIN = "@be006-mem.example";
const TEST_ORG_PREFIX = "BE-006 MEM ";
const TEST_REF_PREFIX = "MSR-202902";
const TEST_RCP_PREFIX = "RCP-202902";
const TEST_PAY_PREFIX = "be006-mem-pay-";

let clockNow = new Date("2026-12-22T12:00:00.000Z");
const dispatchedInvites: CorporateInviteDispatchPayload[] = [];
const dispatchedOtps: OtpDispatchPayload[] = [];

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  auth: {
    otpResendCooldownMs: 0,
    otpDispatcher: (payload) => {
      dispatchedOtps.push(payload);
    },
    googleClientId: "be006-google-client-id",
    verifyGoogleIdToken: async (idToken) => {
      if (idToken === "google-invitee-token") {
        return {
          sub: "be006-google-sub-invitee",
          email: `google.invitee${TEST_DOMAIN}`,
          fullName: "Google Invitee",
          emailVerified: true,
        };
      }
      throw new Error("Unexpected test token");
    },
  },
  corporate: {
    now: () => clockNow,
    inviteTtlMs: 7 * 24 * 60 * 60 * 1000,
    inviteResendCooldownMs: 60 * 1000,
    inviteDispatcher: (payload) => {
      dispatchedInvites.push(payload);
    },
  },
});

function buildCookie(userId: string, tokenVersion = 0): string {
  const token = signAuthToken(
    { sub: userId, tokenVersion },
    { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN },
  );
  return `${env.COOKIE_NAME}=${token}`;
}

async function cleanupTestData(): Promise<void> {
  dispatchedInvites.length = 0;
  dispatchedOtps.length = 0;
  clockNow = new Date("2026-12-22T12:00:00.000Z");

  await prisma.receipt.deleteMany({
    where: { receiptReference: { startsWith: TEST_RCP_PREFIX } },
  });
  await prisma.payment.deleteMany({
    where: { idempotencyKey: { startsWith: TEST_PAY_PREFIX } },
  });
  await prisma.trip.deleteMany({
    where: { reference: { startsWith: TEST_REF_PREFIX } },
  });
  await prisma.verificationToken.deleteMany({
    where: { email: { endsWith: TEST_DOMAIN } },
  });
  await prisma.organizationMember.deleteMany({
    where: {
      OR: [
        { invitedEmail: { endsWith: TEST_DOMAIN } },
        { organization: { name: { startsWith: TEST_ORG_PREFIX } } },
      ],
    },
  });
  await prisma.organization.deleteMany({
    where: { name: { startsWith: TEST_ORG_PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_DOMAIN } },
  });
}

async function createUser(
  emailLocal: string,
  fullName: string,
  options: { verified?: boolean; password?: string } = {},
) {
  const verified = options.verified ?? true;
  const passwordHash = options.password
    ? await hashPassword(options.password, "test")
    : null;
  const user = await prisma.user.create({
    data: {
      email: `${emailLocal}${TEST_DOMAIN}`,
      fullName,
      passwordHash,
      phone: "+201001234567",
      emailVerifiedAt: verified ? new Date("2026-11-01T00:00:00.000Z") : null,
      tokenVersion: 0,
    },
  });
  return { ...user, cookie: buildCookie(user.id, user.tokenVersion) };
}

async function createMember(input: {
  organizationId: string;
  userId: string | null;
  email: string;
  displayName: string;
  role: CorporateRole;
  status: MemberStatus;
}) {
  return prisma.organizationMember.create({
    data: {
      organizationId: input.organizationId,
      userId: input.userId,
      invitedEmail: input.email,
      displayName: input.displayName,
      role: input.role,
      status: input.status,
      joinedAt:
        input.status === "pending"
          ? null
          : new Date("2026-11-01T09:00:00.000Z"),
      invitedAt: new Date("2026-11-01T08:00:00.000Z"),
    },
  });
}

describe("BE-006 Corporate Members Governance, Invites & Concurrency", () => {
  beforeEach(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    await cleanupTestData();
    await disconnectPrisma();
  });

  it("blocks employees from all member endpoints and returns reconciled KPIs & trip counts for admins", async () => {
    const org = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Roster Corp`, taxId: "TAX-R-1" },
    });
    const admin = await createUser("admin", "Layla Admin");
    const employee = await createUser("emp", "Omar Employee");

    const adminMember = await createMember({
      organizationId: org.id,
      userId: admin.id,
      email: admin.email,
      displayName: admin.fullName,
      role: "admin",
      status: "active",
    });
    const empMember = await createMember({
      organizationId: org.id,
      userId: employee.id,
      email: employee.email,
      displayName: employee.fullName,
      role: "employee",
      status: "active",
    });

    // Seed 2 corporate trips for employee
    for (const seq of ["0001", "0002"]) {
      await prisma.trip.create({
        data: {
          reference: `${TEST_REF_PREFIX}01-${seq}`,
          scope: "corporate",
          userId: employee.id,
          organizationId: org.id,
          requesterMemberId: empMember.id,
          requesterNameSnapshot: employee.fullName,
          service: "pointToPoint",
          timing: "scheduled",
          status: "completed",
          paymentStatus: "paid",
          pickupLocation: "Airport",
          dropoffLocation: "Hotel",
          scheduledAt: new Date("2026-12-10T10:00:00Z"),
          bookedAt: new Date("2026-12-10T09:00:00Z"),
          vehicleClassSlug: "executive-sedan",
          vehicleClassNameSnapshot: "Executive Sedan",
          pricingKind: "customQuote",
          fareCents: 15000,
          currency: "USD",
          contactName: employee.fullName,
          contactEmail: employee.email,
          contactPhone: "+201001234567",
          passengerName: employee.fullName,
        },
      });
    }

    // Employee denied across every member endpoint
    const empChecks = await Promise.all([
      request(testApp)
        .get("/api/v1/corporate/members")
        .set("Cookie", employee.cookie),
      request(testApp)
        .post("/api/v1/corporate/members/invite")
        .set("Cookie", employee.cookie)
        .send({ email: `x${TEST_DOMAIN}`, role: "employee" }),
      request(testApp)
        .patch(`/api/v1/corporate/members/${empMember.id}/role`)
        .set("Cookie", employee.cookie)
        .send({ role: "admin" }),
      request(testApp)
        .post(`/api/v1/corporate/members/${adminMember.id}/disable`)
        .set("Cookie", employee.cookie),
    ]);
    for (const res of empChecks) {
      expect(res.status).toBe(403);
      expect(res.body.data.code).toBe("CORPORATE_ADMIN_REQUIRED");
    }

    // Admin sees reconciled summary, tripCount, and isLastActiveAdmin
    const listRes = await request(testApp)
      .get("/api/v1/corporate/members")
      .set("Cookie", admin.cookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.summary).toEqual({
      total: 2,
      active: 2,
      pending: 0,
      disabled: 0,
      activeAdmins: 1,
    });
    const byId = new Map<string, Record<string, unknown>>(
      listRes.body.data.members.map((m: { id: string }) => [m.id, m]),
    );
    expect(byId.get(adminMember.id)).toMatchObject({
      tripCount: 0,
      isLastActiveAdmin: true,
    });
    expect(byId.get(empMember.id)).toMatchObject({
      tripCount: 2,
      isLastActiveAdmin: false,
    });

    // Search filter preserves org-wide live summary
    const filteredRes = await request(testApp)
      .get("/api/v1/corporate/members?search=Omar")
      .set("Cookie", admin.cookie);
    expect(filteredRes.status).toBe(200);
    expect(filteredRes.body.data.members).toHaveLength(1);
    expect(filteredRes.body.data.summary.total).toBe(2);

    // Symbols-only searches short-circuit to zero rows while preserving summary
    for (const search of ["-", "---", "!!!", "%", "_", ".", "@"]) {
      const symbolsRes = await request(testApp)
        .get("/api/v1/corporate/members")
        .query({ search })
        .set("Cookie", admin.cookie);
      expect(symbolsRes.status, `members search=${search}`).toBe(200);
      expect(symbolsRes.body.data.members).toEqual([]);
      expect(symbolsRes.body.data.pagination).toEqual({
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
      });
      expect(symbolsRes.body.data.summary.total).toBe(2);
    }

    const scriptMembersRes = await request(testApp)
      .get("/api/v1/corporate/members")
      .query({ search: "<script>" })
      .set("Cookie", admin.cookie);
    expect(scriptMembersRes.status).toBe(200);
    expect(scriptMembersRes.body.data.members).toEqual([]);
    expect(scriptMembersRes.body.data.pagination.total).toBe(0);

    const whitespaceMembersRes = await request(testApp)
      .get("/api/v1/corporate/members")
      .query({ search: "   " })
      .set("Cookie", admin.cookie);
    expect(whitespaceMembersRes.status).toBe(200);
    expect(whitespaceMembersRes.body.data.members).toHaveLength(2);
    expect(whitespaceMembersRes.body.data.pagination.total).toBe(2);
  });

  it("handles invite creation, duplicate errors, no email enumeration, per-org token isolation, cooldown, and explicit accept", async () => {
    const orgA = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Org A` },
    });
    const orgB = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Org B` },
    });

    const adminA = await createUser("admin-a", "Admin A");
    const adminB = await createUser("admin-b", "Admin B");
    const existingVerified = await createUser("existing", "Existing User", {
      verified: true,
      password: "Password123!",
    });
    const unverifiedUser = await createUser("unverified", "Unverified User", {
      verified: false,
    });
    const otherUser = await createUser("other", "Other User", {
      verified: true,
    });
    const empAUser = await createUser("emp-a", "Employee In A");
    const disabledAUser = await createUser("disabled-a", "Disabled In A");

    await createMember({
      organizationId: orgA.id,
      userId: adminA.id,
      email: adminA.email,
      displayName: adminA.fullName,
      role: "admin",
      status: "active",
    });
    const empAMember = await createMember({
      organizationId: orgA.id,
      userId: empAUser.id,
      email: empAUser.email,
      displayName: empAUser.fullName,
      role: "employee",
      status: "active",
    });
    const disabledAMember = await createMember({
      organizationId: orgA.id,
      userId: disabledAUser.id,
      email: disabledAUser.email,
      displayName: disabledAUser.fullName,
      role: "employee",
      status: "disabled",
    });
    await createMember({
      organizationId: orgB.id,
      userId: adminB.id,
      email: adminB.email,
      displayName: adminB.fullName,
      role: "admin",
      status: "active",
    });

    // Unsupported person-name characters are rejected before any invite row or email dispatch
    const invalidNameInvite = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", adminA.cookie)
      .send({
        email: `invalid-name${TEST_DOMAIN}`,
        role: "employee",
        fullName: "Nadia <script>alert(1)</script>",
      });
    expect(invalidNameInvite.status).toBe(400);
    expect(invalidNameInvite.body.data.code).toBe("VALIDATION_ERROR");
    expect(invalidNameInvite.body.data.fields.fullName).toContain(
      "Full name can contain only letters, spaces, hyphens, and apostrophes",
    );

    // Invite existing verified user to BOTH Org A and Org B: stays pending, zero email enumeration, raw token never in HTTP response
    const inviteOrgA = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", adminA.cookie)
      .send({
        email: `  ${existingVerified.email.toUpperCase()}  `,
        role: "employee",
        fullName: "Existing In A",
      });
    expect(inviteOrgA.status).toBe(201);
    expect(inviteOrgA.body.data.member).toMatchObject({
      email: existingVerified.email,
      status: "pending",
      userId: null,
      role: "employee",
    });
    const tokenOrgA1 = dispatchedInvites.find(
      (item) =>
        item.organizationId === orgA.id &&
        item.email === existingVerified.email,
    )?.token;
    expect(tokenOrgA1).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(inviteOrgA.body)).not.toContain(tokenOrgA1);

    const inviteOrgB = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", adminB.cookie)
      .send({ email: existingVerified.email, role: "admin" });
    expect(inviteOrgB.status).toBe(201);
    const tokenOrgB = dispatchedInvites.find(
      (item) =>
        item.organizationId === orgB.id &&
        item.email === existingVerified.email,
    )?.token;
    expect(tokenOrgB).toMatch(/^[0-9a-f]{64}$/);

    // Duplicate pending rejected with 409 MEMBER_ALREADY_PENDING
    const dupPending = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", adminA.cookie)
      .send({ email: existingVerified.email, role: "employee" });
    expect(dupPending.status).toBe(409);
    expect(dupPending.body.data.code).toBe("MEMBER_ALREADY_PENDING");

    // Duplicate active rejected with 409 MEMBER_ALREADY_ACTIVE
    const dupActive = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", adminA.cookie)
      .send({ email: adminA.email, role: "employee" });
    expect(dupActive.status).toBe(409);
    expect(dupActive.body.data.code).toBe("MEMBER_ALREADY_ACTIVE");

    // Plain password login must NOT silently activate pending invites
    const loginRes = await request(testApp).post("/api/v1/auth/login").send({
      email: existingVerified.email,
      password: "Password123!",
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.user.memberships).toEqual([]);

    // Resend cooldown enforced within 60s
    const memberAId = inviteOrgA.body.data.member.id as string;
    const resendTooSoon = await request(testApp)
      .post(`/api/v1/corporate/members/${memberAId}/resend-invite`)
      .set("Cookie", adminA.cookie);
    expect(resendTooSoon.status).toBe(429);
    expect(resendTooSoon.body.data.code).toBe("INVITE_RESEND_COOLDOWN");

    // Cross-org IDOR: Admin B cannot mutate any Org A member (404 across all member mutations)
    const crossMutations = await Promise.all([
      request(testApp)
        .post(`/api/v1/corporate/members/${memberAId}/resend-invite`)
        .set("Cookie", adminB.cookie),
      request(testApp)
        .post(`/api/v1/corporate/members/${memberAId}/cancel-invite`)
        .set("Cookie", adminB.cookie),
      request(testApp)
        .patch(`/api/v1/corporate/members/${empAMember.id}/role`)
        .set("Cookie", adminB.cookie)
        .send({ role: "admin" }),
      request(testApp)
        .post(`/api/v1/corporate/members/${empAMember.id}/disable`)
        .set("Cookie", adminB.cookie),
      request(testApp)
        .post(`/api/v1/corporate/members/${disabledAMember.id}/reactivate`)
        .set("Cookie", adminB.cookie),
    ]);
    for (const res of crossMutations) {
      expect(res.status).toBe(404);
      expect(res.body.data.code).toBe("MEMBER_NOT_FOUND");
    }

    const orgARowsAfterIdor = await prisma.organizationMember.findMany({
      where: { id: { in: [memberAId, empAMember.id, disabledAMember.id] } },
      select: { id: true, role: true, status: true, userId: true },
    });
    const orgAMap = new Map(orgARowsAfterIdor.map((row) => [row.id, row]));
    expect(orgAMap.get(memberAId)).toEqual({
      id: memberAId,
      role: "employee",
      status: "pending",
      userId: null,
    });
    expect(orgAMap.get(empAMember.id)).toEqual({
      id: empAMember.id,
      role: "employee",
      status: "active",
      userId: empAUser.id,
    });
    expect(orgAMap.get(disabledAMember.id)).toEqual({
      id: disabledAMember.id,
      role: "employee",
      status: "disabled",
      userId: disabledAUser.id,
    });

    // Advance clock past cooldown -> Org A resend rotates ONLY Org A's token
    clockNow = new Date(clockNow.getTime() + 65 * 1000);
    const resendOk = await request(testApp)
      .post(`/api/v1/corporate/members/${memberAId}/resend-invite`)
      .set("Cookie", adminA.cookie);
    expect(resendOk.status).toBe(200);
    const tokenOrgA2 = dispatchedInvites.find(
      (item) => item.organizationId === orgA.id && item.isResend,
    )?.token;
    expect(tokenOrgA2).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenOrgA2).not.toBe(tokenOrgA1);

    // Old Org A token is now invalid
    const oldTokenAccept = await request(testApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", existingVerified.cookie)
      .send({ token: tokenOrgA1 });
    expect(oldTokenAccept.status).toBe(400);
    expect(oldTokenAccept.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");

    // Wrong authenticated user cannot accept existingVerified's valid token
    const wrongUserAccept = await request(testApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", otherUser.cookie)
      .send({ token: tokenOrgA2 });
    expect(wrongUserAccept.status).toBe(400);
    expect(wrongUserAccept.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");

    // Unverified user gets 403 EMAIL_VERIFICATION_REQUIRED
    const unverifiedAccept = await request(testApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", unverifiedUser.cookie)
      .send({ token: tokenOrgA2 });
    expect(unverifiedAccept.status).toBe(403);
    expect(unverifiedAccept.body.data.code).toBe("EMAIL_VERIFICATION_REQUIRED");

    // Cancel Org A invite -> Org A token invalid, BUT Org B token STILL works (per-member isolation!)
    const cancelA = await request(testApp)
      .post(`/api/v1/corporate/members/${memberAId}/cancel-invite`)
      .set("Cookie", adminA.cookie);
    expect(cancelA.status).toBe(200);
    expect(cancelA.body.data.cancelledMemberId).toBe(memberAId);

    const cancelledAccept = await request(testApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", existingVerified.cookie)
      .send({ token: tokenOrgA2 });
    expect(cancelledAccept.status).toBe(400);
    expect(cancelledAccept.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");

    // Org B token is untouched and accepts cleanly
    const acceptB = await request(testApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", existingVerified.cookie)
      .send({ token: tokenOrgB });
    expect(acceptB.status).toBe(200);
    expect(acceptB.body.data.membership).toMatchObject({
      organizationId: orgB.id,
      role: "admin",
      status: "active",
    });

    // Replay of consumed Org B token fails cleanly
    const replayB = await request(testApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", existingVerified.cookie)
      .send({ token: tokenOrgB });
    expect(replayB.status).toBe(400);
    expect(replayB.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");
  });

  it("rejects expired invite tokens after inviteTtlMs and keeps the member pending", async () => {
    const org = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Expiry Org` },
    });
    const admin = await createUser("exp-admin", "Expiry Admin");
    const invitee = await createUser("exp-invitee", "Expired Invitee", {
      verified: true,
    });

    await createMember({
      organizationId: org.id,
      userId: admin.id,
      email: admin.email,
      displayName: admin.fullName,
      role: "admin",
      status: "active",
    });

    const inviteRes = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", admin.cookie)
      .send({ email: invitee.email, role: "employee" });
    expect(inviteRes.status).toBe(201);
    const memberId = inviteRes.body.data.member.id as string;
    const rawToken = dispatchedInvites.find(
      (item) => item.memberId === memberId,
    )?.token;
    expect(rawToken).toMatch(/^[0-9a-f]{64}$/);

    // Advance clock past the 7-day inviteTtlMs
    clockNow = new Date(clockNow.getTime() + 7 * 24 * 60 * 60 * 1000 + 1000);

    const expiredRes = await request(testApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", invitee.cookie)
      .send({ token: rawToken });
    expect(expiredRes.status).toBe(400);
    expect(expiredRes.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");

    const memberRow = await prisma.organizationMember.findUniqueOrThrow({
      where: { id: memberId },
      select: { status: true, userId: true, joinedAt: true },
    });
    expect(memberRow).toEqual({
      status: "pending",
      userId: null,
      joinedAt: null,
    });
  });

  it("consumes corporate_invite tokens automatically on verifyEmail and googleAuth activation", async () => {
    const org = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Activation Org` },
    });
    const admin = await createUser("act-admin", "Activation Admin");
    await createMember({
      organizationId: org.id,
      userId: admin.id,
      email: admin.email,
      displayName: admin.fullName,
      role: "admin",
      status: "active",
    });

    // 1. Signup + verifyEmail path
    const newEmail = `new.signup${TEST_DOMAIN}`;
    const inv1 = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", admin.cookie)
      .send({ email: newEmail, role: "employee", fullName: "New Signup" });
    expect(inv1.status).toBe(201);
    const inviteToken1 = dispatchedInvites.find(
      (item) => item.email === newEmail,
    )?.token;

    const agent = request.agent(testApp);
    const signupRes = await agent.post("/api/v1/auth/signup").send({
      fullName: "New Signup",
      email: newEmail,
      password: "StrongPassword123",
    });
    expect(signupRes.status).toBe(201);
    const otp = dispatchedOtps.find((item) => item.email === newEmail)?.code;
    expect(otp).toMatch(/^\d{6}$/);

    const verifyRes = await agent
      .post("/api/v1/auth/verify-email")
      .send({ code: otp });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.user.memberships).toHaveLength(1);
    expect(verifyRes.body.data.user.memberships[0].organizationId).toBe(org.id);

    // Token was consumed atomically during verifyEmail
    const replayAfterVerify = await agent
      .post("/api/v1/corporate/invitations/accept")
      .send({ token: inviteToken1 });
    expect(replayAfterVerify.status).toBe(400);
    expect(replayAfterVerify.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");

    // 2. Google OAuth path
    const googleEmail = `google.invitee${TEST_DOMAIN}`;
    const inv2 = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", admin.cookie)
      .send({ email: googleEmail, role: "employee" });
    expect(inv2.status).toBe(201);
    const inviteToken2 = dispatchedInvites.find(
      (item) => item.email === googleEmail,
    )?.token;

    const googleAgent = request.agent(testApp);
    const googleRes = await googleAgent
      .post("/api/v1/auth/google")
      .send({ idToken: "google-invitee-token" });
    expect(googleRes.status).toBe(200);
    expect(googleRes.body.data.user.memberships).toHaveLength(1);

    const replayAfterGoogle = await googleAgent
      .post("/api/v1/corporate/invitations/accept")
      .send({ token: inviteToken2 });
    expect(replayAfterGoogle.status).toBe(400);
    expect(replayAfterGoogle.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");
  });

  it("preserves personal account sessions on disable, supports reactivate/role transitions, and guards Last Active Admin", async () => {
    const org = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Gov Org` },
    });
    const admin1 = await createUser("gov-admin1", "Gov Admin 1");
    const admin2 = await createUser("gov-admin2", "Gov Admin 2");
    const emp = await createUser("gov-emp", "Gov Emp");

    const mAdmin1 = await createMember({
      organizationId: org.id,
      userId: admin1.id,
      email: admin1.email,
      displayName: admin1.fullName,
      role: "admin",
      status: "active",
    });
    const mAdmin2 = await createMember({
      organizationId: org.id,
      userId: admin2.id,
      email: admin2.email,
      displayName: admin2.fullName,
      role: "admin",
      status: "active",
    });
    const mEmp = await createMember({
      organizationId: org.id,
      userId: emp.id,
      email: emp.email,
      displayName: emp.fullName,
      role: "employee",
      status: "active",
    });

    // Disable employee: corporate access revoked immediately, personal account session preserved!
    const disableEmpRes = await request(testApp)
      .post(`/api/v1/corporate/members/${mEmp.id}/disable`)
      .set("Cookie", admin1.cookie);
    expect(disableEmpRes.status).toBe(200);
    expect(disableEmpRes.body.data.member.status).toBe("disabled");

    const empUserRow = await prisma.user.findUniqueOrThrow({
      where: { id: emp.id },
      select: { tokenVersion: true },
    });
    expect(empUserRow.tokenVersion).toBe(0);

    const empCorpAfterDisable = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", emp.cookie);
    expect(empCorpAfterDisable.status).toBe(403);
    expect(empCorpAfterDisable.body.data.code).toBe(
      "CORPORATE_MEMBERSHIP_REQUIRED",
    );

    const empPersonalAfterDisable = await request(testApp)
      .get("/api/v1/account/overview")
      .set("Cookie", emp.cookie);
    expect(empPersonalAfterDisable.status).toBe(200);

    const empMeAfterDisable = await request(testApp)
      .get("/api/v1/auth/me")
      .set("Cookie", emp.cookie);
    expect(empMeAfterDisable.status).toBe(200);
    expect(empMeAfterDisable.body.data.user.memberships).toEqual([]);

    // Re-inviting a disabled member returns 409 MEMBER_ALREADY_DISABLED
    const reinviteDisabled = await request(testApp)
      .post("/api/v1/corporate/members/invite")
      .set("Cookie", admin1.cookie)
      .send({ email: emp.email, role: "employee" });
    expect(reinviteDisabled.status).toBe(409);
    expect(reinviteDisabled.body.data.code).toBe("MEMBER_ALREADY_DISABLED");

    // Reactivate employee restores corporate access
    const reactivateRes = await request(testApp)
      .post(`/api/v1/corporate/members/${mEmp.id}/reactivate`)
      .set("Cookie", admin1.cookie);
    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.body.data.member.status).toBe("active");

    const empCorpAfterReactivate = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", emp.cookie);
    expect(empCorpAfterReactivate.status).toBe(200);

    // Self-demotion allowed when >= 2 active admins exist
    const selfDemote = await request(testApp)
      .patch(`/api/v1/corporate/members/${mAdmin2.id}/role`)
      .set("Cookie", admin2.cookie)
      .send({ role: "employee" });
    expect(selfDemote.status).toBe(200);
    expect(selfDemote.body.data.member.role).toBe("employee");

    // Next admin call by demoted admin2 fails immediately with 403
    const demotedAdminCall = await request(testApp)
      .get("/api/v1/corporate/members")
      .set("Cookie", admin2.cookie);
    expect(demotedAdminCall.status).toBe(403);
    expect(demotedAdminCall.body.data.code).toBe("CORPORATE_ADMIN_REQUIRED");

    // Sole remaining active admin (admin1) cannot be demoted or disabled -> 409 LAST_ACTIVE_ADMIN
    const demoteLast = await request(testApp)
      .patch(`/api/v1/corporate/members/${mAdmin1.id}/role`)
      .set("Cookie", admin1.cookie)
      .send({ role: "employee" });
    expect(demoteLast.status).toBe(409);
    expect(demoteLast.body.data.code).toBe("LAST_ACTIVE_ADMIN");

    const disableLast = await request(testApp)
      .post(`/api/v1/corporate/members/${mAdmin1.id}/disable`)
      .set("Cookie", admin1.cookie);
    expect(disableLast.status).toBe(409);
    expect(disableLast.body.data.code).toBe("LAST_ACTIVE_ADMIN");
  });

  it("prevents concurrent Last Active Admin write-skew, cancel-vs-accept races, and duplicate invites", async () => {
    const org = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Race Org` },
    });
    const admin1 = await createUser("race-admin1", "Race Admin 1");
    const admin2 = await createUser("race-admin2", "Race Admin 2");
    const invitee = await createUser("race-invitee", "Race Invitee", {
      verified: true,
    });

    const mAdmin1 = await createMember({
      organizationId: org.id,
      userId: admin1.id,
      email: admin1.email,
      displayName: admin1.fullName,
      role: "admin",
      status: "active",
    });
    const mAdmin2 = await createMember({
      organizationId: org.id,
      userId: admin2.id,
      email: admin2.email,
      displayName: admin2.fullName,
      role: "admin",
      status: "active",
    });

    // 1. Concurrent self-demote (admin1) + self-disable (admin2): exactly 1 succeeds, 1 gets 409 LAST_ACTIVE_ADMIN
    const [race1, race2] = await Promise.all([
      request(testApp)
        .patch(`/api/v1/corporate/members/${mAdmin1.id}/role`)
        .set("Cookie", admin1.cookie)
        .send({ role: "employee" }),
      request(testApp)
        .post(`/api/v1/corporate/members/${mAdmin2.id}/disable`)
        .set("Cookie", admin2.cookie),
    ]);
    const raceStatuses = [race1.status, race2.status].sort();
    expect(raceStatuses).toEqual([200, 409]);
    const failedRace = race1.status === 409 ? race1 : race2;
    expect(failedRace.body.data.code).toBe("LAST_ACTIVE_ADMIN");

    const remainingActiveAdmins = await prisma.organizationMember.count({
      where: { organizationId: org.id, role: "admin", status: "active" },
    });
    expect(remainingActiveAdmins).toBe(1);

    // Restore both admins for mutual-demotion TOCTOU test
    await prisma.organizationMember.updateMany({
      where: { id: { in: [mAdmin1.id, mAdmin2.id] } },
      data: { role: "admin", status: "active" },
    });

    // 2. Concurrent mutual demotion (admin1 demotes admin2, admin2 demotes admin1):
    // Winner commits; loser fails inside org lock via TOCTOU admin re-check (403).
    const [mutual1, mutual2] = await Promise.all([
      request(testApp)
        .patch(`/api/v1/corporate/members/${mAdmin2.id}/role`)
        .set("Cookie", admin1.cookie)
        .send({ role: "employee" }),
      request(testApp)
        .patch(`/api/v1/corporate/members/${mAdmin1.id}/role`)
        .set("Cookie", admin2.cookie)
        .send({ role: "employee" }),
    ]);
    expect([mutual1.status, mutual2.status].sort()).toEqual([200, 403]);
    expect(
      await prisma.organizationMember.count({
        where: { organizationId: org.id, role: "admin", status: "active" },
      }),
    ).toBe(1);

    // Restore admin1 as active admin for invite races
    await prisma.organizationMember.update({
      where: { id: mAdmin1.id },
      data: { role: "admin", status: "active" },
    });

    // 3. Concurrent duplicate invites -> exactly one 201 and one 409 MEMBER_ALREADY_PENDING
    const [dup1, dup2] = await Promise.all([
      request(testApp)
        .post("/api/v1/corporate/members/invite")
        .set("Cookie", admin1.cookie)
        .send({ email: invitee.email, role: "employee" }),
      request(testApp)
        .post("/api/v1/corporate/members/invite")
        .set("Cookie", admin1.cookie)
        .send({ email: invitee.email, role: "employee" }),
    ]);
    expect([dup1.status, dup2.status].sort()).toEqual([201, 409]);
    const createdMemberId = (dup1.status === 201 ? dup1 : dup2).body.data.member
      .id as string;
    const inviteToken = dispatchedInvites.find(
      (item) => item.memberId === createdMemberId,
    )?.token;
    expect(inviteToken).toMatch(/^[0-9a-f]{64}$/);

    // 4. Concurrent cancel-invite vs accept -> exactly one 200 and one 400/409 with consistent DB state
    const [cancelRes, acceptRes] = await Promise.all([
      request(testApp)
        .post(`/api/v1/corporate/members/${createdMemberId}/cancel-invite`)
        .set("Cookie", admin1.cookie),
      request(testApp)
        .post("/api/v1/corporate/invitations/accept")
        .set("Cookie", invitee.cookie)
        .send({ token: inviteToken }),
    ]);
    expect([cancelRes.status, acceptRes.status]).toContain(200);
    expect(cancelRes.status === 200 && acceptRes.status === 200).toBe(false);

    const finalMember = await prisma.organizationMember.findUnique({
      where: { id: createdMemberId },
      select: { status: true, userId: true },
    });
    if (acceptRes.status === 200) {
      expect(cancelRes.status).toBe(409);
      expect(cancelRes.body.data.code).toBe("INVALID_MEMBER_TRANSITION");
      expect(finalMember).toEqual({ status: "active", userId: invitee.id });
    } else {
      expect(cancelRes.status).toBe(200);
      expect(acceptRes.status).toBe(400);
      expect(acceptRes.body.data.code).toBe("INVALID_OR_EXPIRED_INVITE");
      expect(finalMember).toBeNull();
    }
  });

  it("enforces rate limiting on /invitations/accept", async () => {
    const rateLimitedApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: true,
      rateLimit: {
        windowMs: 60 * 1000,
        baselineLimit: 100,
        corporateInviteAcceptLimit: 2,
        corporateInviteAcceptAccountLimit: 2,
      },
    });

    const user = await createUser("rl-user", "Rate Limit User");
    const r1 = await request(rateLimitedApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", user.cookie)
      .send({ token: "a".repeat(64) });
    const r2 = await request(rateLimitedApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", user.cookie)
      .send({ token: "b".repeat(64) });
    const r3 = await request(rateLimitedApp)
      .post("/api/v1/corporate/invitations/accept")
      .set("Cookie", user.cookie)
      .send({ token: "c".repeat(64) });

    expect(r1.status).toBe(400);
    expect(r2.status).toBe(400);
    expect(r3.status).toBe(429);
    expect(r3.body.data.code).toBe("RATE_LIMIT_EXCEEDED");
  });
});
