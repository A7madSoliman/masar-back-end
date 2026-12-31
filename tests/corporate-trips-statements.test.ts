import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import type {
  BookingService,
  BookingTiming,
  CorporateRole,
  MemberStatus,
  TripLifecycleStatus,
  TripScope,
} from "../src/generated/prisma/enums.js";
import { signAuthToken } from "../src/utils/jwt.js";

const TEST_DOMAIN = "@be006-ts.example";
const TEST_ORG_PREFIX = "BE-006 TS ";
const TEST_REF_PREFIX = "MSR-202901";
const TEST_RCP_PREFIX = "RCP-202901";
const TEST_PAY_PREFIX = "be006-ts-pay-";

const FIXED_NOW = new Date("2026-12-22T12:00:00.000Z");

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  corporate: {
    now: () => FIXED_NOW,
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
  await prisma.receipt.deleteMany({
    where: { receiptReference: { startsWith: TEST_RCP_PREFIX } },
  });
  await prisma.payment.deleteMany({
    where: { idempotencyKey: { startsWith: TEST_PAY_PREFIX } },
  });
  await prisma.trip.deleteMany({
    where: { reference: { startsWith: TEST_REF_PREFIX } },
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

async function createUser(emailLocal: string, fullName: string) {
  const user = await prisma.user.create({
    data: {
      email: `${emailLocal}${TEST_DOMAIN}`,
      fullName,
      phone: "+201001234567",
      emailVerifiedAt: new Date("2026-11-01T00:00:00.000Z"),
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

async function seedTrip(input: {
  seq: string;
  scope: TripScope;
  userId: string;
  organizationId: string | null;
  requesterMemberId: string | null;
  requesterNameSnapshot: string | null;
  status: TripLifecycleStatus;
  pickupLocation: string;
  dropoffLocation: string | null;
  service?: BookingService;
  timing?: BookingTiming;
  hours?: number | null;
  scheduledAt: string;
  bookedAt: string;
  fareCents: number;
  passengerName: string;
  contactName: string;
  contactEmail: string;
  vehicleModelSnapshot?: string | null;
}) {
  const reference = `${TEST_REF_PREFIX}01-${input.seq}`;
  const receiptReference = `${TEST_RCP_PREFIX}-${input.seq}`;
  const bookedAt = new Date(input.bookedAt);
  const scheduledAt = new Date(input.scheduledAt);

  const trip = await prisma.trip.create({
    data: {
      reference,
      scope: input.scope,
      userId: input.userId,
      organizationId: input.organizationId,
      requesterMemberId: input.requesterMemberId,
      requesterNameSnapshot: input.requesterNameSnapshot,
      service: input.service ?? "pointToPoint",
      timing: input.timing ?? "scheduled",
      status: input.status,
      paymentStatus: "paid",
      pickupLocation: input.pickupLocation,
      dropoffLocation: input.dropoffLocation,
      hours: input.hours ?? null,
      scheduledAt,
      bookedAt,
      vehicleClassSlug: "executive-sedan",
      vehicleClassNameSnapshot: "Executive Sedan",
      vehicleModelSnapshot: input.vehicleModelSnapshot ?? null,
      pricingKind: "customQuote",
      fareCents: input.fareCents,
      currency: "USD",
      contactName: input.contactName,
      contactEmail: input.contactEmail,
      contactPhone: "+201001234567",
      passengerName: input.passengerName,
      isAirportPickup: false,
    },
  });

  const payment = await prisma.payment.create({
    data: {
      tripId: trip.id,
      idempotencyKey: `${TEST_PAY_PREFIX}${input.seq}`,
      amountCents: input.fareCents,
      currency: "USD",
      status: "succeeded",
      provider: "simulated",
      providerReference: `sim_${reference}`,
      paidAt: bookedAt,
    },
  });

  const receipt = await prisma.receipt.create({
    data: {
      tripId: trip.id,
      paymentId: payment.id,
      receiptReference,
      amountCents: input.fareCents,
      currency: "USD",
      issuedAt: bookedAt,
      snapshotJson: {
        tripReference: reference,
        receiptReference,
        scope: input.scope,
        amountCents: input.fareCents,
        currency: "USD",
        paymentStatus: "paid",
      },
    },
  });

  return { trip, receipt };
}

describe("BE-006 Corporate Overview, Trips & Derived Statements", () => {
  beforeEach(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    await cleanupTestData();
    await disconnectPrisma();
  });

  it("enforces auth, active membership, and multi-org X-Organization-Id routing", async () => {
    const unauthRes = await request(testApp).get("/api/v1/corporate/overview");
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.body.data.code).toBe("UNAUTHORIZED");

    const orgA = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Org A`, taxId: "TAX-A-001" },
    });
    const orgB = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Org B`, taxId: "TAX-B-002" },
    });

    const personalOnly = await createUser("personal", "Personal User");
    const personalRes = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", personalOnly.cookie);
    expect(personalRes.status).toBe(403);
    expect(personalRes.body.data.code).toBe("CORPORATE_MEMBERSHIP_REQUIRED");

    const disabledUser = await createUser("disabled", "Disabled User");
    await createMember({
      organizationId: orgA.id,
      userId: disabledUser.id,
      email: disabledUser.email,
      displayName: disabledUser.fullName,
      role: "admin",
      status: "disabled",
    });
    const disabledRes = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", disabledUser.cookie);
    expect(disabledRes.status).toBe(403);
    expect(disabledRes.body.data.code).toBe("CORPORATE_MEMBERSHIP_REQUIRED");

    const multiOrgUser = await createUser("multiorg", "Multi Org User");
    await createMember({
      organizationId: orgA.id,
      userId: multiOrgUser.id,
      email: multiOrgUser.email,
      displayName: multiOrgUser.fullName,
      role: "admin",
      status: "active",
    });
    await createMember({
      organizationId: orgB.id,
      userId: multiOrgUser.id,
      email: multiOrgUser.email,
      displayName: multiOrgUser.fullName,
      role: "employee",
      status: "active",
    });

    // Multi-org user omitting X-Organization-Id fails closed with 400.
    const omittedHeaderRes = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", multiOrgUser.cookie);
    expect(omittedHeaderRes.status).toBe(400);
    expect(omittedHeaderRes.body.data.code).toBe(
      "ORGANIZATION_CONTEXT_REQUIRED",
    );

    // Malformed X-Organization-Id fails with 400 VALIDATION_ERROR.
    const badHeaderRes = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", multiOrgUser.cookie)
      .set("X-Organization-Id", "not-a-uuid");
    expect(badHeaderRes.status).toBe(400);
    expect(badHeaderRes.body.data.code).toBe("VALIDATION_ERROR");

    // Non-member org UUID returns uniform 403.
    const foreignOrgRes = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", multiOrgUser.cookie)
      .set("X-Organization-Id", "99999999-9999-4999-8999-999999999999");
    expect(foreignOrgRes.status).toBe(403);
    expect(foreignOrgRes.body.data.code).toBe("CORPORATE_MEMBERSHIP_REQUIRED");

    // Explicit X-Organization-Id routes to correct org and role.
    const orgARes = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", multiOrgUser.cookie)
      .set("X-Organization-Id", orgA.id);
    expect(orgARes.status).toBe(200);
    expect(orgARes.body.data.organization).toEqual({
      id: orgA.id,
      name: orgA.name,
    });
    expect(orgARes.body.data.membership.role).toBe("admin");
    expect(orgARes.body.data.summary.monthlyPaidSpendCents).toBe(0);

    const orgBRes = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", multiOrgUser.cookie)
      .set("X-Organization-Id", orgB.id);
    expect(orgBRes.status).toBe(200);
    expect(orgBRes.body.data.organization).toEqual({
      id: orgB.id,
      name: orgB.name,
    });
    expect(orgBRes.body.data.membership.role).toBe("employee");
    expect("monthlyPaidSpendCents" in orgBRes.body.data.summary).toBe(false);
    expect("taxId" in orgBRes.body.data.organization).toBe(false);
  });

  it("scopes overview, trips, filters, sorting, and detail strictly by role and tenant", async () => {
    const orgA = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Alpha`, taxId: "TAX-ALPHA-99" },
    });
    const orgB = await prisma.organization.create({
      data: { name: `${TEST_ORG_PREFIX}Beta`, taxId: "TAX-BETA-88" },
    });

    const adminA = await createUser("admin-a", "Admin Alpha");
    const empA = await createUser("emp-a", "Employee Alpha");
    const adminB = await createUser("admin-b", "Admin Beta");

    const memberAdminA = await createMember({
      organizationId: orgA.id,
      userId: adminA.id,
      email: adminA.email,
      displayName: adminA.fullName,
      role: "admin",
      status: "active",
    });
    const memberEmpA = await createMember({
      organizationId: orgA.id,
      userId: empA.id,
      email: empA.email,
      displayName: empA.fullName,
      role: "employee",
      status: "active",
    });
    const memberAdminB = await createMember({
      organizationId: orgB.id,
      userId: adminB.id,
      email: adminB.email,
      displayName: adminB.fullName,
      role: "admin",
      status: "active",
    });

    const tripEmpDec = await seedTrip({
      seq: "0001",
      scope: "corporate",
      userId: empA.id,
      organizationId: orgA.id,
      requesterMemberId: memberEmpA.id,
      requesterNameSnapshot: "Employee Alpha",
      status: "completed",
      pickupLocation: "Cairo Airport",
      dropoffLocation: "Four Seasons",
      scheduledAt: "2026-12-05T10:00:00Z",
      bookedAt: "2026-12-05T08:00:00Z",
      fareCents: 18000,
      passengerName: "VIP Guest Nadia",
      contactName: "Employee Alpha",
      contactEmail: empA.email,
      vehicleModelSnapshot: "Mercedes-Benz E-Class",
    });
    const tripAdminDecCancelled = await seedTrip({
      seq: "0002",
      scope: "corporate",
      userId: adminA.id,
      organizationId: orgA.id,
      requesterMemberId: memberAdminA.id,
      requesterNameSnapshot: "Admin Alpha",
      status: "cancelled",
      pickupLocation: "Maadi",
      dropoffLocation: "Smart Village",
      scheduledAt: "2026-12-10T10:00:00Z",
      bookedAt: "2026-12-10T09:00:00Z",
      fareCents: 12000,
      passengerName: "Admin Alpha",
      contactName: "Admin Alpha",
      contactEmail: adminA.email,
    });
    const tripEmpDecBooked = await seedTrip({
      seq: "0003",
      scope: "corporate",
      userId: empA.id,
      organizationId: orgA.id,
      requesterMemberId: memberEmpA.id,
      requesterNameSnapshot: "Employee Alpha",
      status: "booked",
      pickupLocation: "Zamalek",
      dropoffLocation: "New Cairo",
      scheduledAt: "2026-12-25T15:00:00Z",
      bookedAt: "2026-12-18T11:00:00Z",
      fareCents: 15000,
      passengerName: "Employee Alpha",
      contactName: "Employee Alpha",
      contactEmail: empA.email,
    });
    // UTC boundary: 2026-11-30T23:30:00Z is still 2026-11 in UTC (even though Dec 1 in Cairo).
    await seedTrip({
      seq: "0004",
      scope: "corporate",
      userId: adminA.id,
      organizationId: orgA.id,
      requesterMemberId: memberAdminA.id,
      requesterNameSnapshot: "Admin Alpha",
      status: "completed",
      pickupLocation: "Heliopolis",
      dropoffLocation: "Alexandria",
      scheduledAt: "2026-12-01T06:00:00Z",
      bookedAt: "2026-11-30T23:30:00Z",
      fareCents: 22000,
      passengerName: "Admin Alpha",
      contactName: "Admin Alpha",
      contactEmail: adminA.email,
    });
    // Personal trip belonging to adminA (must NEVER appear in corporate endpoints)
    const personalTrip = await seedTrip({
      seq: "0005",
      scope: "personal",
      userId: adminA.id,
      organizationId: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      status: "completed",
      pickupLocation: "Home",
      dropoffLocation: "Mall",
      scheduledAt: "2026-12-12T10:00:00Z",
      bookedAt: "2026-12-12T08:00:00Z",
      fareCents: 9900,
      passengerName: "Admin Alpha",
      contactName: "Admin Alpha",
      contactEmail: adminA.email,
    });
    // Org B trip (cross-tenant IDOR target)
    const orgBTrip = await seedTrip({
      seq: "0006",
      scope: "corporate",
      userId: adminB.id,
      organizationId: orgB.id,
      requesterMemberId: memberAdminB.id,
      requesterNameSnapshot: "Admin Beta",
      status: "inProgress",
      pickupLocation: "Secret Beta HQ",
      dropoffLocation: "Beta Airport",
      scheduledAt: "2026-12-20T10:00:00Z",
      bookedAt: "2026-12-20T09:00:00Z",
      fareCents: 50000,
      passengerName: "Admin Beta",
      contactName: "Admin Beta",
      contactEmail: adminB.email,
    });

    // Admin overview for 2026-12
    const adminOverview = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", adminA.cookie);
    expect(adminOverview.status).toBe(200);
    expect(adminOverview.body.data.month).toBe("2026-12");
    expect(adminOverview.body.data.organization).toEqual({
      id: orgA.id,
      name: orgA.name,
    });
    expect("taxId" in adminOverview.body.data.organization).toBe(false);
    expect(adminOverview.body.data.summary).toEqual({
      totalTrips: 3,
      activeTrips: 1,
      completedTrips: 1,
      cancelledTrips: 1,
      monthlyPaidSpendCents: 45000,
      currency: "USD",
    });

    // Employee overview for 2026-12: strictly own 2 trips, zero spend/taxId fields
    const empOverview = await request(testApp)
      .get("/api/v1/corporate/overview")
      .set("Cookie", empA.cookie);
    expect(empOverview.status).toBe(200);
    expect(empOverview.body.data.summary).toEqual({
      totalTrips: 2,
      activeTrips: 1,
      completedTrips: 1,
      cancelledTrips: 0,
    });
    expect("monthlyPaidSpendCents" in empOverview.body.data.summary).toBe(
      false,
    );
    expect("currency" in empOverview.body.data.summary).toBe(false);
    expect(empOverview.body.data.recentTrips).toHaveLength(2);

    // Trips list: admin filtering, sorting, search, bookedForSomeoneElse, pagination caps
    const adminTrips = await request(testApp)
      .get("/api/v1/corporate/trips?month=2026-12&sort=bookedAt_asc")
      .set("Cookie", adminA.cookie);
    expect(adminTrips.status).toBe(200);
    expect(adminTrips.body.data.availableMonths).toEqual([
      "2026-12",
      "2026-11",
    ]);
    expect(
      adminTrips.body.data.trips.map((t: { reference: string }) => t.reference),
    ).toEqual([
      tripEmpDec.trip.reference,
      tripAdminDecCancelled.trip.reference,
      tripEmpDecBooked.trip.reference,
    ]);
    expect(adminTrips.body.data.trips[0].bookedForSomeoneElse).toBe(true);
    expect(adminTrips.body.data.trips[2].bookedForSomeoneElse).toBe(false);

    // Limit > 100 and unknown query params rejected
    const badLimit = await request(testApp)
      .get("/api/v1/corporate/trips?limit=101")
      .set("Cookie", adminA.cookie);
    expect(badLimit.status).toBe(400);
    expect(badLimit.body.data.code).toBe("VALIDATION_ERROR");

    const unknownQuery = await request(testApp)
      .get("/api/v1/corporate/trips?organizationId=" + orgB.id)
      .set("Cookie", adminA.cookie);
    expect(unknownQuery.status).toBe(400);
    expect(unknownQuery.body.data.code).toBe("VALIDATION_ERROR");

    // Employee trips list: role-first boundary blocks colleague's trip even via search
    const empSearchAdmin = await request(testApp)
      .get("/api/v1/corporate/trips?search=Smart+Village")
      .set("Cookie", empA.cookie);
    expect(empSearchAdmin.status).toBe(200);
    expect(empSearchAdmin.body.data.trips).toEqual([]);
    expect(empSearchAdmin.body.data.availableMonths).toEqual(["2026-12"]);

    // Trip detail by reference and by UUID
    const empOwnDetail = await request(testApp)
      .get(`/api/v1/corporate/trips/${tripEmpDec.trip.reference}`)
      .set("Cookie", empA.cookie);
    expect(empOwnDetail.status).toBe(200);
    expect(empOwnDetail.body.data.trip.receipt.receiptReference).toBe(
      tripEmpDec.receipt.receiptReference,
    );

    const adminUuidDetail = await request(testApp)
      .get(`/api/v1/corporate/trips/${tripAdminDecCancelled.trip.id}`)
      .set("Cookie", adminA.cookie);
    expect(adminUuidDetail.status).toBe(200);
    expect(adminUuidDetail.body.data.trip.reference).toBe(
      tripAdminDecCancelled.trip.reference,
    );

    // IDOR: employee cannot view colleague's trip (404); adminA cannot view Org B or personal trip (404)
    const empColleagueDetail = await request(testApp)
      .get(`/api/v1/corporate/trips/${tripAdminDecCancelled.trip.reference}`)
      .set("Cookie", empA.cookie);
    expect(empColleagueDetail.status).toBe(404);
    expect(empColleagueDetail.body.data.code).toBe("TRIP_NOT_FOUND");

    const crossOrgTripRes = await request(testApp)
      .get(`/api/v1/corporate/trips/${orgBTrip.trip.reference}`)
      .set("Cookie", adminA.cookie);
    expect(crossOrgTripRes.status).toBe(404);
    expect(crossOrgTripRes.body.data.code).toBe("TRIP_NOT_FOUND");

    const personalViaCorpRes = await request(testApp)
      .get(`/api/v1/corporate/trips/${personalTrip.trip.reference}`)
      .set("Cookie", adminA.cookie);
    expect(personalViaCorpRes.status).toBe(404);
    expect(personalViaCorpRes.body.data.code).toBe("TRIP_NOT_FOUND");

    // Derived statements: employee denied 403
    const empStatementsRes = await request(testApp)
      .get("/api/v1/corporate/statements")
      .set("Cookie", empA.cookie);
    expect(empStatementsRes.status).toBe(403);
    expect(empStatementsRes.body.data.code).toBe("CORPORATE_ADMIN_REQUIRED");

    const empStatementDetailRes = await request(testApp)
      .get("/api/v1/corporate/statements/STM-2026-12")
      .set("Cookie", empA.cookie);
    expect(empStatementDetailRes.status).toBe(403);
    expect(empStatementDetailRes.body.data.code).toBe(
      "CORPORATE_ADMIN_REQUIRED",
    );

    // Derived statements: admin list reconciles 1:1 with overview & exposes taxId + cancelled gross disclosure
    const adminStatementsRes = await request(testApp)
      .get("/api/v1/corporate/statements")
      .set("Cookie", adminA.cookie);
    expect(adminStatementsRes.status).toBe(200);
    expect(adminStatementsRes.body.data.organization).toEqual({
      id: orgA.id,
      name: orgA.name,
      taxId: "TAX-ALPHA-99",
    });
    expect(adminStatementsRes.body.data.availablePeriods).toEqual([
      "2026-12",
      "2026-11",
    ]);
    expect(adminStatementsRes.body.data.latestStatement).toMatchObject({
      id: "STM-2026-12",
      month: "2026-12",
      cycle: "current",
      issuedAt: "2026-12-01T00:00:00.000Z",
      paymentStatus: "paid",
      tripCount: 3,
      completedCount: 1,
      cancelledCount: 1,
      totalPaidCents: 45000,
      cancelledFareCents: 12000,
    });
    expect(adminStatementsRes.body.data.statements[1]).toMatchObject({
      id: "STM-2026-11",
      month: "2026-11",
      cycle: "closed",
      issuedAt: "2026-12-01T00:00:00.000Z",
      tripCount: 1,
      completedCount: 1,
      cancelledCount: 0,
      totalPaidCents: 22000,
      cancelledFareCents: 0,
    });

    // Search & period filter on statements preserve latestStatement
    const filteredStatements = await request(testApp)
      .get("/api/v1/corporate/statements?search=November")
      .set("Cookie", adminA.cookie);
    expect(filteredStatements.status).toBe(200);
    expect(filteredStatements.body.data.statements).toHaveLength(1);
    expect(filteredStatements.body.data.statements[0].id).toBe("STM-2026-11");
    expect(filteredStatements.body.data.latestStatement.id).toBe("STM-2026-12");

    // Symbols-only searches short-circuit to zero rows for trips and statements
    for (const search of ["-", "---", "!!!", "%", "_", ".", "@"]) {
      const symbolsTripsRes = await request(testApp)
        .get("/api/v1/corporate/trips")
        .query({ search })
        .set("Cookie", adminA.cookie);
      expect(symbolsTripsRes.status, `trips search=${search}`).toBe(200);
      expect(symbolsTripsRes.body.data.trips).toEqual([]);
      expect(symbolsTripsRes.body.data.pagination).toEqual({
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
      });
      expect(symbolsTripsRes.body.data.availableMonths).toEqual([
        "2026-12",
        "2026-11",
      ]);

      const symbolsStatementsRes = await request(testApp)
        .get("/api/v1/corporate/statements")
        .query({ search })
        .set("Cookie", adminA.cookie);
      expect(symbolsStatementsRes.status, `statements search=${search}`).toBe(
        200,
      );
      expect(symbolsStatementsRes.body.data.statements).toEqual([]);
      expect(symbolsStatementsRes.body.data.pagination).toEqual({
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
      });
      expect(symbolsStatementsRes.body.data.latestStatement.id).toBe(
        "STM-2026-12",
      );
    }

    const scriptTripsRes = await request(testApp)
      .get("/api/v1/corporate/trips")
      .query({ search: "<script>" })
      .set("Cookie", adminA.cookie);
    expect(scriptTripsRes.status).toBe(200);
    expect(scriptTripsRes.body.data.trips).toEqual([]);
    expect(scriptTripsRes.body.data.pagination.total).toBe(0);

    const scriptStatementsRes = await request(testApp)
      .get("/api/v1/corporate/statements")
      .query({ search: "<script>" })
      .set("Cookie", adminA.cookie);
    expect(scriptStatementsRes.status).toBe(200);
    expect(scriptStatementsRes.body.data.statements).toEqual([]);
    expect(scriptStatementsRes.body.data.pagination.total).toBe(0);

    const whitespaceTripsRes = await request(testApp)
      .get("/api/v1/corporate/trips")
      .query({ search: "   " })
      .set("Cookie", adminA.cookie);
    expect(whitespaceTripsRes.status).toBe(200);
    expect(whitespaceTripsRes.body.data.trips).toHaveLength(4);
    expect(whitespaceTripsRes.body.data.pagination.total).toBe(4);

    const whitespaceStatementsRes = await request(testApp)
      .get("/api/v1/corporate/statements")
      .query({ search: "   " })
      .set("Cookie", adminA.cookie);
    expect(whitespaceStatementsRes.status).toBe(200);
    expect(whitespaceStatementsRes.body.data.statements).toHaveLength(2);
    expect(whitespaceStatementsRes.body.data.pagination.total).toBe(2);

    // Statement detail reconciles constituent trips & isolates Org B
    const detailRes = await request(testApp)
      .get("/api/v1/corporate/statements/STM-2026-12")
      .set("Cookie", adminA.cookie);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.organization.taxId).toBe("TAX-ALPHA-99");
    expect(detailRes.body.data.statement.trips).toHaveLength(3);
    expect(detailRes.body.data.statement.totalPaidCents).toBe(45000);
    expect(detailRes.body.data.statement.cancelledFareCents).toBe(12000);

    // Org B has no 2026-11 trips -> 404 STATEMENT_NOT_FOUND
    const crossOrgStatementRes = await request(testApp)
      .get("/api/v1/corporate/statements/STM-2026-11")
      .set("Cookie", adminB.cookie);
    expect(crossOrgStatementRes.status).toBe(404);
    expect(crossOrgStatementRes.body.data.code).toBe("STATEMENT_NOT_FOUND");

    // Invalid statement ID format -> 400 VALIDATION_ERROR
    const badStatementIdRes = await request(testApp)
      .get("/api/v1/corporate/statements/STM-2026-99")
      .set("Cookie", adminA.cookie);
    expect(badStatementIdRes.status).toBe(400);
    expect(badStatementIdRes.body.data.code).toBe("VALIDATION_ERROR");
  });
});
