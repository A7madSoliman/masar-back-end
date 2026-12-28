import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import { DEFAULT_HOLD_TTL_MS } from "../src/services/booking-checkout.service.js";
import {
  computeRouteFactorCents,
  ON_DEMAND_PREMIUM_CENTS,
} from "../src/services/pricing.service.js";
import { signAuthToken } from "../src/utils/jwt.js";

const BASE_NOW_MS = Date.parse("2028-07-10T09:00:00.000Z");
let currentNowMs = BASE_NOW_MS;

const SCHEDULED_AT = "2028-07-10T12:00:00.000Z";
const TEST_EMAIL_DOMAIN = "@be004-test.example";
const TEST_SLUG_PREFIX = "be004-test-";
const TEST_IDEMPOTENCY_PREFIX = "be004-test-";
const ORG_A_NAME = "BE-004 Test Corp A";
const ORG_B_NAME = "BE-004 Test Corp B";

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  booking: {
    now: () => new Date(currentNowMs),
    holdTtlMs: DEFAULT_HOLD_TTL_MS,
    allowPaymentSimulation: true,
  },
});

const CANONICAL_CLASSES = [
  {
    slug: "executive-sedan",
    nameEn: "Executive Sedan",
    nameAr: "سيدان تنفيذية",
    nameFr: "Berline exécutive",
    maxPassengers: 3,
    maxLuggage: 2,
    baseFareCents: 8500,
    hourlyRateCents: 4500,
    currency: "USD",
    isActive: true,
    sortOrder: 1,
  },
  {
    slug: "luxury-sedan",
    nameEn: "Luxury Sedan",
    nameAr: "سيدان فاخرة",
    nameFr: "Berline de luxe",
    maxPassengers: 3,
    maxLuggage: 3,
    baseFareCents: 14500,
    hourlyRateCents: 7500,
    currency: "USD",
    isActive: true,
    sortOrder: 2,
  },
  {
    slug: "executive-suv",
    nameEn: "Executive SUV",
    nameAr: "دفع رباعي تنفيذية",
    nameFr: "SUV exécutif",
    maxPassengers: 6,
    maxLuggage: 5,
    baseFareCents: 16500,
    hourlyRateCents: 8500,
    currency: "USD",
    isActive: true,
    sortOrder: 3,
  },
] as const;

const CANONICAL_MODELS = [
  {
    classSlug: "executive-sedan",
    slug: "mercedes-e-class",
    displayName: "Mercedes-Benz E-Class",
    priceDeltaCents: 1500,
  },
  {
    classSlug: "executive-sedan",
    slug: "bmw-5-series",
    displayName: "BMW 5 Series",
    priceDeltaCents: 1000,
  },
  {
    classSlug: "luxury-sedan",
    slug: "mercedes-s-class",
    displayName: "Mercedes-Benz S-Class",
    priceDeltaCents: 2500,
  },
  {
    classSlug: "luxury-sedan",
    slug: "bmw-7-series",
    displayName: "BMW 7 Series",
    priceDeltaCents: 2000,
  },
  {
    classSlug: "executive-suv",
    slug: "mercedes-v-class",
    displayName: "Mercedes-Benz V-Class",
    priceDeltaCents: 2000,
  },
  {
    classSlug: "executive-suv",
    slug: "cadillac-escalade",
    displayName: "Cadillac Escalade",
    priceDeltaCents: 3000,
  },
] as const;

interface TestUserFixture {
  id: string;
  email: string;
  fullName: string;
  cookie: string;
}

const classIdBySlug = new Map<string, string>();
const modelIdBySlug = new Map<string, string>();

let personalUserA: TestUserFixture;
let personalUserB: TestUserFixture;
let corpActiveMember: TestUserFixture;
let corpDisabledMember: TestUserFixture;
let corpPendingMember: TestUserFixture;
let corpOtherOrgMember: TestUserFixture;
let corpOrgAId: string;
let corpOrgBId: string;
let singleUnitClassId: string;
let singleUnitModelId: string;

function makeAuthCookie(user: { id: string; tokenVersion: number }): string {
  const token = signAuthToken(
    { sub: user.id, tokenVersion: user.tokenVersion },
    { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN },
  );
  return `${env.COOKIE_NAME}=${token}`;
}

async function ensureCanonicalCatalog(): Promise<void> {
  for (const item of CANONICAL_CLASSES) {
    const record = await prisma.vehicleClass.upsert({
      where: { slug: item.slug },
      update: item,
      create: item,
      select: { id: true, slug: true },
    });
    classIdBySlug.set(record.slug, record.id);
  }

  for (const model of CANONICAL_MODELS) {
    const vehicleClassId = classIdBySlug.get(model.classSlug);
    if (!vehicleClassId) {
      throw new Error(`Missing canonical class ${model.classSlug}`);
    }
    const record = await prisma.vehicleModel.upsert({
      where: { slug: model.slug },
      update: {
        vehicleClassId,
        displayName: model.displayName,
        priceDeltaCents: model.priceDeltaCents,
        isAvailable: true,
      },
      create: {
        vehicleClassId,
        slug: model.slug,
        displayName: model.displayName,
        priceDeltaCents: model.priceDeltaCents,
        isAvailable: true,
      },
      select: { id: true, slug: true },
    });
    modelIdBySlug.set(record.slug, record.id);
  }
}

async function cleanupTestData(): Promise<void> {
  const holdFilter = {
    OR: [
      { contactEmail: { endsWith: TEST_EMAIL_DOMAIN } },
      { user: { email: { endsWith: TEST_EMAIL_DOMAIN } } },
      { organization: { name: { in: [ORG_A_NAME, ORG_B_NAME] } } },
      { vehicleClass: { slug: { startsWith: TEST_SLUG_PREFIX } } },
    ],
  };

  const tripFilter = {
    OR: [
      { contactEmail: { endsWith: TEST_EMAIL_DOMAIN } },
      { user: { email: { endsWith: TEST_EMAIL_DOMAIN } } },
      { organization: { name: { in: [ORG_A_NAME, ORG_B_NAME] } } },
      { vehicleClassSlug: { startsWith: TEST_SLUG_PREFIX } },
    ],
  };

  await prisma.receipt.deleteMany({
    where: {
      OR: [
        { trip: tripFilter },
        {
          payment: { idempotencyKey: { startsWith: TEST_IDEMPOTENCY_PREFIX } },
        },
      ],
    },
  });

  await prisma.payment.deleteMany({
    where: {
      OR: [
        { idempotencyKey: { startsWith: TEST_IDEMPOTENCY_PREFIX } },
        { bookingHold: holdFilter },
        { trip: tripFilter },
      ],
    },
  });

  await prisma.trip.deleteMany({ where: tripFilter });
  await prisma.bookingHold.deleteMany({ where: holdFilter });

  await prisma.organizationMember.deleteMany({
    where: {
      OR: [
        { invitedEmail: { endsWith: TEST_EMAIL_DOMAIN } },
        { organization: { name: { in: [ORG_A_NAME, ORG_B_NAME] } } },
      ],
    },
  });

  await prisma.organization.deleteMany({
    where: { name: { in: [ORG_A_NAME, ORG_B_NAME] } },
  });

  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_DOMAIN } },
  });

  await prisma.vehicleModel.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });

  await prisma.vehicleClass.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
}

async function seedTestFixtures(): Promise<void> {
  const verifiedAt = new Date(BASE_NOW_MS - 86_400_000);

  const createUser = async (
    localPart: string,
    fullName: string,
  ): Promise<TestUserFixture> => {
    const email = `${localPart}${TEST_EMAIL_DOMAIN}`;
    const user = await prisma.user.create({
      data: {
        email,
        fullName,
        phone: "+201000000100",
        emailVerifiedAt: verifiedAt,
        tokenVersion: 0,
      },
      select: { id: true, email: true, fullName: true, tokenVersion: true },
    });
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      cookie: makeAuthCookie(user),
    };
  };

  personalUserA = await createUser("personal-a", "Tarek Personal");
  personalUserB = await createUser("personal-b", "Mona Other");
  corpActiveMember = await createUser("corp-active", "Omar Active");
  corpDisabledMember = await createUser("corp-disabled", "Rami Disabled");
  corpPendingMember = await createUser("corp-pending", "Salma Pending");
  corpOtherOrgMember = await createUser("corp-other-org", "Nadia OrgB");

  const orgA = await prisma.organization.create({
    data: { name: ORG_A_NAME, taxId: "900-001-001" },
    select: { id: true },
  });
  const orgB = await prisma.organization.create({
    data: { name: ORG_B_NAME, taxId: "900-002-002" },
    select: { id: true },
  });
  corpOrgAId = orgA.id;
  corpOrgBId = orgB.id;

  await prisma.organizationMember.createMany({
    data: [
      {
        organizationId: corpOrgAId,
        userId: corpActiveMember.id,
        invitedEmail: corpActiveMember.email,
        displayName: "Omar Active",
        role: "employee",
        status: "active",
        joinedAt: verifiedAt,
      },
      {
        organizationId: corpOrgAId,
        userId: corpDisabledMember.id,
        invitedEmail: corpDisabledMember.email,
        displayName: "Rami Disabled",
        role: "employee",
        status: "disabled",
        joinedAt: verifiedAt,
      },
      {
        organizationId: corpOrgAId,
        userId: corpPendingMember.id,
        invitedEmail: corpPendingMember.email,
        displayName: "Salma Pending",
        role: "employee",
        status: "pending",
        invitedAt: verifiedAt,
      },
      {
        organizationId: corpOrgBId,
        userId: corpOtherOrgMember.id,
        invitedEmail: corpOtherOrgMember.email,
        displayName: "Nadia OrgB",
        role: "admin",
        status: "active",
        joinedAt: verifiedAt,
      },
    ],
  });

  const singleClass = await prisma.vehicleClass.create({
    data: {
      slug: `${TEST_SLUG_PREFIX}single-unit`,
      nameEn: "BE-004 Single Unit Class",
      nameAr: "فئة وحدة واحدة",
      nameFr: "Catégorie unité unique",
      maxPassengers: 4,
      maxLuggage: 3,
      baseFareCents: 11000,
      hourlyRateCents: 5500,
      currency: "USD",
      isActive: true,
      sortOrder: 90,
    },
    select: { id: true },
  });
  singleUnitClassId = singleClass.id;

  const singleModel = await prisma.vehicleModel.create({
    data: {
      vehicleClassId: singleUnitClassId,
      slug: `${TEST_SLUG_PREFIX}single-model`,
      displayName: "BE-004 Unique Sedan",
      priceDeltaCents: 1500,
      isAvailable: true,
    },
    select: { id: true },
  });
  singleUnitModelId = singleModel.id;
}

function buildHoldPayload(overrides: Record<string, unknown> = {}) {
  return {
    service: "pointToPoint",
    timing: "scheduled",
    pickupLocation: "Cairo Airport",
    dropoffLocation: "Zamalek",
    scheduledAt: SCHEDULED_AT,
    passengers: 2,
    luggage: 1,
    vehicleClassId: "executive-sedan",
    vehicleModelId: "mercedes-e-class",
    scope: "personal",
    contactName: "Tarek Personal",
    contactEmail: `tarek${TEST_EMAIL_DOMAIN}`,
    contactPhone: "+201005551234",
    isAirportPickup: true,
    flightNumber: "ms778",
    ...overrides,
  };
}

beforeAll(async () => {
  await cleanupTestData();
  await ensureCanonicalCatalog();
});

beforeEach(async () => {
  currentNowMs = BASE_NOW_MS;
  await cleanupTestData();
  await seedTestFixtures();
});

afterAll(async () => {
  await cleanupTestData();
  await disconnectPrisma();
});

describe("BE-004 Expiring Holds & Atomic Prepaid Checkout", () => {
  describe("Hold Lifecycle & Availability Impact", () => {
    it("creates scheduled and onDemand holds with server-computed fare and deterministic TTL, stripping tampered amounts", async () => {
      const routeFactor = computeRouteFactorCents("Cairo Airport", "Zamalek");
      const expectedScheduledFare = 8500 + routeFactor + 1500;
      const expectedOnDemandFare = 8500 + routeFactor + ON_DEMAND_PREMIUM_CENTS;

      const scheduledRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            quotedFareCents: 1,
            fareCents: 1,
            amountCents: 1,
            status: "consumed",
          }),
        );

      expect(scheduledRes.status).toBe(201);
      expect(scheduledRes.body.status).toBe("success");
      expect(scheduledRes.body.data.guestHoldToken).toBeNull();
      expect(scheduledRes.body.data.hold).toMatchObject({
        scope: "personal",
        organizationId: null,
        status: "active",
        service: "pointToPoint",
        timing: "scheduled",
        quotedFareCents: expectedScheduledFare,
        currency: "USD",
        passengerName: "Tarek Personal",
        isAirportPickup: true,
        flightNumber: "MS778",
        expiresAt: new Date(BASE_NOW_MS + DEFAULT_HOLD_TTL_MS).toISOString(),
        expiresInMs: DEFAULT_HOLD_TTL_MS,
      });

      const onDemandRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            timing: "onDemand",
            scheduledAt: null,
            vehicleModelId: null,
            isAirportPickup: false,
            flightNumber: null,
          }),
        );

      expect(onDemandRes.status).toBe(201);
      expect(onDemandRes.body.data.hold).toMatchObject({
        timing: "onDemand",
        status: "active",
        quotedFareCents: expectedOnDemandFare,
        vehicleModel: null,
      });
    });

    it("rejects onDemand hold with vehicleModelId with 422 MODEL_NOT_ALLOWED_FOR_ON_DEMAND", async () => {
      const res = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            timing: "onDemand",
            scheduledAt: null,
            vehicleModelId: "mercedes-e-class",
          }),
        );

      expect(res.status).toBe(422);
      expect(res.body.status).toBe("fail");
      expect(res.body.data.code).toBe("MODEL_NOT_ALLOWED_FOR_ON_DEMAND");
      expect(res.body.data.fields.vehicleModelId).toBeDefined();

      const count = await prisma.bookingHold.count({
        where: { userId: personalUserA.id },
      });
      expect(count).toBe(0);
    });

    it("reduces availability while held, rejects overlapping holds, restores availability on release, and blocks unauthorized access/release", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            vehicleClassId: singleUnitClassId,
            vehicleModelId: singleUnitModelId,
          }),
        );

      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      // Search reflects zero remaining units for the single-unit test class
      const searchHeldRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
        });

      expect(searchHeldRes.status).toBe(200);
      const heldClass = searchHeldRes.body.data.classes.find(
        (c: { id: string }) => c.id === singleUnitClassId,
      );
      expect(heldClass.available).toBe(false);
      expect(heldClass.availableUnits).toBe(0);

      // Overlapping hold request fails with 409 VEHICLE_UNAVAILABLE
      const conflictHoldRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserB.cookie)
        .send(
          buildHoldPayload({
            vehicleClassId: singleUnitClassId,
            vehicleModelId: singleUnitModelId,
            scheduledAt: "2028-07-10T13:00:00.000Z",
            contactEmail: `mona${TEST_EMAIL_DOMAIN}`,
          }),
        );

      expect(conflictHoldRes.status).toBe(409);
      expect(conflictHoldRes.body.data.code).toBe("VEHICLE_UNAVAILABLE");

      // Owner can read the hold; another user is forbidden
      const ownerGetRes = await request(testApp)
        .get(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(ownerGetRes.status).toBe(200);
      expect(ownerGetRes.body.data.hold.id).toBe(holdId);

      const otherGetRes = await request(testApp)
        .get(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserB.cookie);
      expect(otherGetRes.status).toBe(403);
      expect(otherGetRes.body.data.code).toBe("HOLD_FORBIDDEN");

      // Another user cannot release someone else's hold
      const otherReleaseRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserB.cookie);
      expect(otherReleaseRes.status).toBe(403);
      expect(otherReleaseRes.body.data.code).toBe("HOLD_FORBIDDEN");

      // Owner releases the hold -> immediately restores availability
      const releaseRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseRes.status).toBe(200);
      expect(releaseRes.body.data.status).toBe("released");

      const searchAfterRelease = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
        });

      const restoredClass = searchAfterRelease.body.data.classes.find(
        (c: { id: string }) => c.id === singleUnitClassId,
      );
      expect(restoredClass.available).toBe(true);
      expect(restoredClass.availableUnits).toBe(1);

      // Re-holding now succeeds
      const newHoldRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserB.cookie)
        .send(
          buildHoldPayload({
            vehicleClassId: singleUnitClassId,
            vehicleModelId: singleUnitModelId,
            contactEmail: `mona${TEST_EMAIL_DOMAIN}`,
          }),
        );
      expect(newHoldRes.status).toBe(201);
    });

    it("supports guest hold lifecycle with HMAC guestHoldToken and rejects missing or invalid tokens", async () => {
      const createRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .send(
          buildHoldPayload({
            contactName: "Guest Traveler",
            contactEmail: `guest${TEST_EMAIL_DOMAIN}`,
          }),
        );

      expect(createRes.status).toBe(201);
      const holdId = createRes.body.data.hold.id as string;
      const guestHoldToken = createRes.body.data.guestHoldToken as string;
      expect(guestHoldToken).toBeTruthy();

      const missingTokenGet = await request(testApp).get(
        `/api/v1/booking/holds/${holdId}`,
      );
      expect(missingTokenGet.status).toBe(403);

      const badTokenDelete = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("X-Hold-Token", "0".repeat(guestHoldToken.length));
      expect(badTokenDelete.status).toBe(403);

      const validGet = await request(testApp)
        .get(`/api/v1/booking/holds/${holdId}`)
        .set("X-Hold-Token", guestHoldToken);
      expect(validGet.status).toBe(200);
      expect(validGet.body.data.hold.id).toBe(holdId);

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("X-Hold-Token", guestHoldToken)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}guest-pay-1`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.data.paymentStatus).toBe("paid");
      expect(checkoutRes.body.data.trip.scope).toBe("personal");
    });
  });

  describe("Atomic Checkout Happy Paths (Personal & Corporate)", () => {
    it("atomically consumes personal hold, creates 1 trip (MSR), 1 payment (succeeded), and 1 receipt (RCP) via /payments and ignores tampered amounts", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());

      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const quotedFareCents = holdRes.body.data.hold.quotedFareCents as number;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}personal-pay-1`)
        .send({
          holdId,
          amountCents: 100,
          fareCents: 100,
          paymentMethod: {
            type: "card",
            brand: "visa",
            last4: "4242",
          },
        });

      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.status).toBe("success");
      const data = checkoutRes.body.data;
      expect(data.idempotentReplay).toBe(false);
      expect(data.paymentStatus).toBe("paid");
      expect(data.bookingReference).toMatch(/^MSR-\d{8}-\d{4}$/);
      expect(data.trip).toMatchObject({
        scope: "personal",
        organizationId: null,
        requesterMemberId: null,
        status: "booked",
        paymentStatus: "paid",
        fareCents: quotedFareCents,
        currency: "USD",
      });
      expect(data.payment).toMatchObject({
        status: "succeeded",
        amountCents: quotedFareCents,
        currency: "USD",
        card: { brand: "visa", last4: "4242" },
      });
      expect(data.receipt.receiptReference).toMatch(/^RCP-\d{6}-\d{4}$/);
      expect(data.receipt.amountCents).toBe(quotedFareCents);

      const holdInDb = await prisma.bookingHold.findUnique({
        where: { id: holdId },
        select: { status: true, vehicleClassId: true, vehicleModelId: true },
      });
      expect(holdInDb?.status).toBe("consumed");

      const tripInDb = await prisma.trip.findUnique({
        where: { id: data.trip.id },
        select: { vehicleClassId: true, vehicleModelId: true },
      });
      expect(tripInDb).toEqual({
        vehicleClassId: holdInDb?.vehicleClassId,
        vehicleModelId: holdInDb?.vehicleModelId,
      });

      // Releasing an already-consumed hold returns 409 HOLD_ALREADY_CONSUMED
      const releaseConsumedRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseConsumedRes.status).toBe(409);
      expect(releaseConsumedRes.body.data.code).toBe("HOLD_ALREADY_CONSUMED");
    });

    it("creates a scoped corporate trip and receipt for an active corporate member via /checkout alias", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", corpActiveMember.cookie)
        .send(
          buildHoldPayload({
            scope: "corporate",
            organizationId: corpOrgAId,
            contactName: corpActiveMember.fullName,
            contactEmail: corpActiveMember.email,
          }),
        );

      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/checkout")
        .set("Cookie", corpActiveMember.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}corp-pay-1`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.data.trip).toMatchObject({
        scope: "corporate",
        organizationId: corpOrgAId,
        requesterNameSnapshot: "Omar Active",
        status: "booked",
        paymentStatus: "paid",
      });
      expect(checkoutRes.body.data.trip.requesterMemberId).toBeTruthy();
      expect(checkoutRes.body.data.receipt.snapshot.organizationName).toBe(
        ORG_A_NAME,
      );
    });
  });

  describe("Corporate Authorization & Cross-Tenant IDOR Prevention", () => {
    it("rejects unauthenticated, non-member, disabled, pending, and cross-tenant corporate hold requests with zero DB rows", async () => {
      const unauthRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .send(
          buildHoldPayload({
            scope: "corporate",
            organizationId: corpOrgAId,
          }),
        );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.body.data.code).toBe("UNAUTHORIZED");

      for (const actor of [
        personalUserA,
        corpDisabledMember,
        corpPendingMember,
        corpOtherOrgMember,
      ]) {
        const res = await request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", actor.cookie)
          .send(
            buildHoldPayload({
              scope: "corporate",
              organizationId: corpOrgAId,
              contactEmail: actor.email,
            }),
          );
        expect(res.status).toBe(403);
        expect(res.body.data.code).toBe("CORPORATE_MEMBERSHIP_REQUIRED");
      }

      const holdsCount = await prisma.bookingHold.count({
        where: { organizationId: corpOrgAId },
      });
      expect(holdsCount).toBe(0);
    });

    it("rejects corporate checkout if membership was disabled between hold creation and checkout", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", corpActiveMember.cookie)
        .send(
          buildHoldPayload({
            scope: "corporate",
            organizationId: corpOrgAId,
            contactEmail: corpActiveMember.email,
          }),
        );
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      // Disable member before checkout
      await prisma.organizationMember.updateMany({
        where: {
          organizationId: corpOrgAId,
          userId: corpActiveMember.id,
        },
        data: { status: "disabled" },
      });

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", corpActiveMember.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}disabled-checkout`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(403);
      expect(checkoutRes.body.data.code).toBe("CORPORATE_MEMBERSHIP_REQUIRED");

      const [tripsCount, paymentsCount, receiptsCount, holdRow] =
        await Promise.all([
          prisma.trip.count({ where: { bookingHoldId: holdId } }),
          prisma.payment.count({ where: { bookingHoldId: holdId } }),
          prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
          prisma.bookingHold.findUnique({
            where: { id: holdId },
            select: { status: true },
          }),
        ]);

      expect(tripsCount).toBe(0);
      expect(paymentsCount).toBe(0);
      expect(receiptsCount).toBe(0);
      expect(holdRow?.status).toBe("active");
    });

    it("prevents User B from checking out User A's hold", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdId = holdRes.body.data.hold.id as string;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserB.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}idor-checkout`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(403);
      expect(checkoutRes.body.data.code).toBe("HOLD_FORBIDDEN");
    });
  });

  describe("Expired Hold Rejection", () => {
    it("rejects checkout of an expired hold with 410 HOLD_EXPIRED, marks hold expired, and creates zero trips/payments/receipts", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      // Advance clock past hold expiration
      currentNowMs = BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + 1000;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}expired-pay`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(410);
      expect(checkoutRes.body.data.code).toBe("HOLD_EXPIRED");

      const [holdRow, tripsCount, paymentsCount, receiptsCount] =
        await Promise.all([
          prisma.bookingHold.findUnique({
            where: { id: holdId },
            select: { status: true },
          }),
          prisma.trip.count({ where: { bookingHoldId: holdId } }),
          prisma.payment.count({ where: { bookingHoldId: holdId } }),
          prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
        ]);

      expect(holdRow?.status).toBe("expired");
      expect(tripsCount).toBe(0);
      expect(paymentsCount).toBe(0);
      expect(receiptsCount).toBe(0);
    });
  });

  describe("Idempotency-Key Replay & Conflict", () => {
    it("rejects missing, malformed, or mismatched Idempotency-Key with 400 VALIDATION_ERROR", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdId = holdRes.body.data.hold.id as string;

      const missingRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .send({ holdId });
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.data.code).toBe("VALIDATION_ERROR");

      const shortRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", "short")
        .send({ holdId });
      expect(shortRes.status).toBe(400);
      expect(shortRes.body.data.code).toBe("VALIDATION_ERROR");

      const mismatchRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}header-key-1`)
        .send({
          holdId,
          idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}body-key-2`,
        });
      expect(mismatchRes.status).toBe(400);
      expect(mismatchRes.body.data.code).toBe("VALIDATION_ERROR");
    });

    it("replays identical successful checkout on repeated Idempotency-Key and returns 409 IDEMPOTENCY_CONFLICT on reuse with different hold, actor, or card", async () => {
      const holdARes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdAId = holdARes.body.data.hold.id as string;

      const holdBRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload({ vehicleModelId: "bmw-5-series" }));
      const holdBId = holdBRes.body.data.hold.id as string;

      const key = `${TEST_IDEMPOTENCY_PREFIX}replay-key-01`;
      const firstRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({
          holdId: holdAId,
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
        });
      expect(firstRes.status).toBe(201);
      expect(firstRes.body.data.idempotentReplay).toBe(false);

      const replayRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({
          holdId: holdAId,
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
        });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.data.idempotentReplay).toBe(true);
      expect(replayRes.body.data.trip.reference).toBe(
        firstRes.body.data.trip.reference,
      );
      expect(replayRes.body.data.payment.id).toBe(
        firstRes.body.data.payment.id,
      );
      expect(replayRes.body.data.receipt.receiptReference).toBe(
        firstRes.body.data.receipt.receiptReference,
      );

      // Different hold -> 409 IDEMPOTENCY_CONFLICT
      const diffHoldRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({ holdId: holdBId });
      expect(diffHoldRes.status).toBe(409);
      expect(diffHoldRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      // Different actor -> 409 IDEMPOTENCY_CONFLICT
      const diffActorRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserB.cookie)
        .set("Idempotency-Key", key)
        .send({ holdId: holdAId });
      expect(diffActorRes.status).toBe(409);
      expect(diffActorRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      // Different card metadata -> 409 IDEMPOTENCY_CONFLICT
      const diffPayloadRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({
          holdId: holdAId,
          paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
        });
      expect(diffPayloadRes.status).toBe(409);
      expect(diffPayloadRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdAId } }),
        prisma.payment.count({ where: { bookingHoldId: holdAId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdAId } } }),
      ]);
      expect(tripsCount).toBe(1);
      expect(paymentsCount).toBe(1);
      expect(receiptsCount).toBe(1);
    });
  });

  describe("Concurrency / Race Condition Protection", () => {
    it("allows exactly 1 success and 1 409 when two checkouts race on the same hold with different idempotency keys", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const [res1, res2] = await Promise.all([
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}race-checkout-1`)
          .send({ holdId }),
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}race-checkout-2`)
          .send({ holdId }),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const conflictRes = res1.status === 409 ? res1 : res2;
      expect(conflictRes.body.data.code).toBe("HOLD_ALREADY_CONSUMED");

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      ]);
      expect(tripsCount).toBe(1);
      expect(paymentsCount).toBe(1);
      expect(receiptsCount).toBe(1);
    });

    it("serializes two simultaneous checkouts with the same Idempotency-Key into 1 creation and 1 replay", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdId = holdRes.body.data.hold.id as string;
      const sharedKey = `${TEST_IDEMPOTENCY_PREFIX}race-same-key`;

      const [res1, res2] = await Promise.all([
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", sharedKey)
          .send({ holdId }),
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", sharedKey)
          .send({ holdId }),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 201]);
      expect(res1.body.data.trip.reference).toBe(res2.body.data.trip.reference);

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      ]);
      expect(tripsCount).toBe(1);
      expect(paymentsCount).toBe(1);
      expect(receiptsCount).toBe(1);
    });

    it("allows exactly 1 success and 1 409 when two holds race for the last remaining unit", async () => {
      const [res1, res2] = await Promise.all([
        request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", personalUserA.cookie)
          .send(
            buildHoldPayload({
              vehicleClassId: singleUnitClassId,
              vehicleModelId: singleUnitModelId,
              contactEmail: `race1${TEST_EMAIL_DOMAIN}`,
            }),
          ),
        request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", personalUserB.cookie)
          .send(
            buildHoldPayload({
              vehicleClassId: singleUnitClassId,
              vehicleModelId: singleUnitModelId,
              contactEmail: `race2${TEST_EMAIL_DOMAIN}`,
            }),
          ),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const conflictRes = res1.status === 409 ? res1 : res2;
      expect(conflictRes.body.data.code).toBe("VEHICLE_UNAVAILABLE");

      const activeHoldsCount = await prisma.bookingHold.count({
        where: {
          vehicleClassId: singleUnitClassId,
          status: "active",
        },
      });
      expect(activeHoldsCount).toBe(1);
    });
  });

  describe("Payment Decline, Cancellation & Data Safety", () => {
    it("records failed/cancelled attempts with tripId=null, creates zero trips/receipts, permits retry, and never stores raw PAN/CVV", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const rawPan = "4111111111114242";
      const rawCvv = "987";

      const failedRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}declined-1`)
        .send({
          holdId,
          simulateOutcome: "failure",
          cardNumber: rawPan,
          cvv: rawCvv,
          paymentMethod: {
            type: "card",
            brand: "visa",
            last4: "4242",
          },
        });

      expect(failedRes.status).toBe(402);
      expect(failedRes.body.status).toBe("fail");
      expect(failedRes.body.data.code).toBe("PAYMENT_FAILED");

      const cancelledRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}cancelled-1`)
        .send({
          holdId,
          simulateOutcome: "cancellation",
        });

      expect(cancelledRes.status).toBe(409);
      expect(cancelledRes.body.status).toBe("fail");
      expect(cancelledRes.body.data.code).toBe("PAYMENT_CANCELLED");

      const [midTrips, midReceipts, midPayments] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
        prisma.payment.findMany({
          where: { bookingHoldId: holdId },
          orderBy: { createdAt: "asc" },
          select: { status: true, tripId: true, providerReference: true },
        }),
      ]);

      expect(midTrips).toBe(0);
      expect(midReceipts).toBe(0);
      expect(midPayments).toHaveLength(2);
      expect(midPayments.map((p) => p.status)).toEqual(["failed", "cancelled"]);
      expect(midPayments.every((p) => p.tripId === null)).toBe(true);

      // Hold remains active so retry with new Idempotency-Key succeeds
      const retrySuccessRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}retry-success-1`)
        .send({
          holdId,
          simulateOutcome: "success",
          cardNumber: rawPan,
          cvv: rawCvv,
          paymentMethod: {
            type: "card",
            brand: "visa",
            last4: "4242",
          },
        });

      expect(retrySuccessRes.status).toBe(201);
      expect(retrySuccessRes.body.data.paymentStatus).toBe("paid");

      const [allPayments, finalTrip, finalReceipt] = await Promise.all([
        prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
        prisma.trip.findUnique({ where: { bookingHoldId: holdId } }),
        prisma.receipt.findFirst({
          where: { trip: { bookingHoldId: holdId } },
        }),
      ]);

      expect(allPayments).toHaveLength(3);
      const serializedDb = JSON.stringify({
        allPayments,
        finalTrip,
        finalReceipt,
      });
      expect(serializedDb).not.toContain(rawPan);
      expect(serializedDb).not.toContain(`"${rawCvv}"`);
      expect(serializedDb).not.toContain("cardNumber");
      expect(serializedDb).not.toContain("cvv");

      const snapshot = finalReceipt?.snapshotJson as Record<string, unknown>;
      expect(snapshot.cardBrand).toBe("visa");
      expect(snapshot.cardLast4).toBe("4242");
    });
  });
});
