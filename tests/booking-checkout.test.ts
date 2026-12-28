import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import {
  buildCheckoutRequestFingerprint,
  DEFAULT_HOLD_TTL_MS,
  IN_FLIGHT_HOLD_GRACE_MS,
  MAX_ACTIVE_HOLDS_PER_ACTOR,
  resolveCheckoutP2002Error,
} from "../src/services/booking-checkout.service.js";
import type {
  PaymentChargeRequest,
  PaymentChargeResult,
  PaymentGateway,
  PaymentMethodInput,
} from "../src/services/payment-gateway.service.js";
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
const TEST_TRIP_COUNTER_SCOPE = "trip:20280710";
const TEST_RECEIPT_COUNTER_SCOPE = "receipt:202807";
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

  await prisma.referenceCounter.deleteMany({
    where: {
      scope: { in: [TEST_TRIP_COUNTER_SCOPE, TEST_RECEIPT_COUNTER_SCOPE] },
    },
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

function createCustomBookingApp(
  options: {
    paymentGateway?: PaymentGateway;
    holdTtlMs?: number;
    maxActiveHoldsPerActor?: number;
    enableRateLimit?: boolean;
    trustProxy?: number;
    rateLimit?: {
      windowMs?: number;
      baselineLimit?: number;
      bookingHoldLimit?: number;
      bookingPaymentLimit?: number;
    };
  } = {},
) {
  return createApp({
    nodeEnv: "test",
    frontendOrigin: "http://localhost:3000",
    enableRateLimit: options.enableRateLimit ?? false,
    trustProxy: options.trustProxy,
    rateLimit: options.rateLimit,
    booking: {
      now: () => new Date(currentNowMs),
      holdTtlMs: options.holdTtlMs ?? DEFAULT_HOLD_TTL_MS,
      maxActiveHoldsPerActor: options.maxActiveHoldsPerActor,
      paymentGateway: options.paymentGateway,
      allowPaymentSimulation: true,
    },
  });
}

function createScriptedGateway(
  handler: (
    request: PaymentChargeRequest,
  ) => Promise<PaymentChargeResult> | PaymentChargeResult,
): { gateway: PaymentGateway; calls: PaymentChargeRequest[] } {
  const calls: PaymentChargeRequest[] = [];
  return {
    calls,
    gateway: {
      async charge(request) {
        calls.push(request);
        return handler(request);
      },
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createGatedGateway(): {
  gateway: PaymentGateway;
  calls: PaymentChargeRequest[];
  entered: Promise<void>;
  release: () => void;
} {
  const calls: PaymentChargeRequest[] = [];
  const entered = createDeferred<void>();
  const gate = createDeferred<void>();
  return {
    calls,
    entered: entered.promise,
    release: () => gate.resolve(),
    gateway: {
      async charge(request) {
        calls.push(request);
        entered.resolve();
        await gate.promise;
        return {
          status: "succeeded",
          provider: "gated-gateway",
          providerReference: `gated_${calls.length}`,
          card: { brand: "visa", last4: "4242" },
        };
      },
    },
  };
}

async function setReferenceCounter(
  scope: string,
  value: number,
): Promise<void> {
  await prisma.referenceCounter.upsert({
    where: { scope },
    update: { value },
    create: { scope, value },
  });
}

async function createHoldViaApi(
  app: ReturnType<typeof createApp>,
  overrides: Record<string, unknown> = {},
  cookie?: string,
) {
  const req = request(app).post("/api/v1/booking/holds");
  if (cookie) {
    req.set("Cookie", cookie);
  }
  return req.send(buildHoldPayload(overrides));
}

async function checkoutViaApi(
  app: ReturnType<typeof createApp>,
  holdId: string,
  idempotencyKey: string,
  options: {
    cookie?: string;
    body?: Record<string, unknown>;
    path?: "/api/v1/booking/payments" | "/api/v1/booking/checkout";
  } = {},
) {
  const req = request(app)
    .post(options.path ?? "/api/v1/booking/payments")
    .set("Idempotency-Key", idempotencyKey);
  if (options.cookie) {
    req.set("Cookie", options.cookie);
  }
  return req.send({ holdId, ...options.body });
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
      expect(otherGetRes.status).toBe(404);
      expect(otherGetRes.body.data.code).toBe("HOLD_NOT_FOUND");

      // Another user cannot release someone else's hold
      const otherReleaseRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserB.cookie);
      expect(otherReleaseRes.status).toBe(404);
      expect(otherReleaseRes.body.data.code).toBe("HOLD_NOT_FOUND");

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
      expect(missingTokenGet.status).toBe(404);
      expect(missingTokenGet.body.data.code).toBe("HOLD_NOT_FOUND");

      const badTokenDelete = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("X-Hold-Token", "0".repeat(guestHoldToken.length));
      expect(badTokenDelete.status).toBe(404);
      expect(badTokenDelete.body.data.code).toBe("HOLD_NOT_FOUND");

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

      expect(checkoutRes.status).toBe(404);
      expect(checkoutRes.body.data.code).toBe("HOLD_NOT_FOUND");

      const [paymentsCount, tripsCount] = await Promise.all([
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
      ]);
      expect(paymentsCount).toBe(0);
      expect(tripsCount).toBe(0);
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
      // The loser either sees the winner's in-flight pending payment while the
      // gateway call is running, or the already-consumed hold after finalization.
      expect(["PAYMENT_IN_PROGRESS", "HOLD_ALREADY_CONSUMED"]).toContain(
        conflictRes.body.data.code,
      );

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      ]);
      expect(tripsCount).toBe(1);
      expect(paymentsCount).toBe(1);
      expect(receiptsCount).toBe(1);
    });

    it("serializes two simultaneous checkouts with the same Idempotency-Key into 1 creation and either 1 replay or an in-flight 409 retried into a replay", async () => {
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
      const winner = res1.status === 201 ? res1 : res2;

      if (statuses[0] === 200) {
        expect(statuses).toEqual([200, 201]);
        expect(res1.body.data.trip.reference).toBe(
          res2.body.data.trip.reference,
        );
      } else {
        // While Stage 2/3 is in flight the duplicate request gets an immediate
        // 409 PAYMENT_IN_PROGRESS; retrying after finalization returns a 200 replay.
        expect(statuses).toEqual([201, 409]);
        const conflictRes = res1.status === 409 ? res1 : res2;
        expect(conflictRes.body.data.code).toBe("PAYMENT_IN_PROGRESS");

        const replayRes = await request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", sharedKey)
          .send({ holdId });
        expect(replayRes.status).toBe(200);
        expect(replayRes.body.data.idempotentReplay).toBe(true);
        expect(replayRes.body.data.trip.reference).toBe(
          winner.body.data.trip.reference,
        );
      }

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

  describe("Staged Checkout, Request Fingerprints & Reconciliation", () => {
    it("persists a pending payment intent in Stage 1, calls the gateway outside the transaction exactly once, and finalizes atomically", async () => {
      const observed: Array<{
        status: string;
        provider: string;
        fingerprint: string | null;
        tripId: string | null;
        trips: number;
      }> = [];
      const { gateway, calls } = createScriptedGateway(
        async (chargeRequest) => {
          const rows = await prisma.payment.findMany({
            where: { bookingHoldId: chargeRequest.holdId },
            select: {
              status: true,
              provider: true,
              requestFingerprint: true,
              tripId: true,
            },
          });
          const trips = await prisma.trip.count({
            where: { bookingHoldId: chargeRequest.holdId },
          });
          const row = rows[0];
          observed.push({
            status: row?.status ?? "missing",
            provider: row?.provider ?? "missing",
            fingerprint: row?.requestFingerprint ?? null,
            tripId: row?.tripId ?? null,
            trips,
          });
          return {
            status: "succeeded",
            provider: "test-gateway",
            providerReference: "test_ref_stage1",
            card: { brand: "mastercard", last4: "5454" },
          };
        },
      );
      const app = createCustomBookingApp({ paymentGateway: gateway });
      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const res = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}stage1`,
        { cookie: personalUserA.cookie },
      );

      expect(res.status).toBe(201);
      expect(calls).toHaveLength(1);
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({
        status: "pending",
        provider: "pending",
        tripId: null,
        trips: 0,
      });
      expect(observed[0]?.fingerprint).toMatch(/^[0-9a-f]{64}$/);

      const paymentRow = await prisma.payment.findFirst({
        where: { bookingHoldId: holdId },
      });
      expect(paymentRow).toMatchObject({
        status: "succeeded",
        provider: "test-gateway",
        providerReference: "test_ref_stage1",
        tripId: res.body.data.trip.id,
      });
      expect(paymentRow?.requestFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(res.body.data.payment).toMatchObject({
        provider: "test-gateway",
        card: { brand: "mastercard", last4: "5454" },
      });

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      ]);
      expect([tripsCount, paymentsCount, receiptsCount]).toEqual([1, 1, 1]);
    });

    it("returns immediate 409 PAYMENT_IN_PROGRESS for in-flight duplicate same-key and different-key requests, then 200 replay after finalization", async () => {
      const gated = createGatedGateway();
      const app = createCustomBookingApp({ paymentGateway: gated.gateway });
      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const sharedKey = `${TEST_IDEMPOTENCY_PREFIX}inflight-key`;

      const firstPromise = request(app)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", sharedKey)
        .send({ holdId })
        .then((res) => res);

      await gated.entered;

      const duplicateSameKey = await checkoutViaApi(app, holdId, sharedKey, {
        cookie: personalUserA.cookie,
      });
      expect(duplicateSameKey.status).toBe(409);
      expect(duplicateSameKey.body.data.code).toBe("PAYMENT_IN_PROGRESS");

      const duplicateOtherKey = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}inflight-other`,
        { cookie: personalUserA.cookie },
      );
      expect(duplicateOtherKey.status).toBe(409);
      expect(duplicateOtherKey.body.data.code).toBe("PAYMENT_IN_PROGRESS");

      const releaseWhilePending = await request(app)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseWhilePending.status).toBe(409);
      expect(releaseWhilePending.body.data.code).toBe("PAYMENT_IN_PROGRESS");

      gated.release();
      const firstRes = await firstPromise;
      expect(firstRes.status).toBe(201);
      expect(firstRes.body.data.idempotentReplay).toBe(false);

      const replayRes = await checkoutViaApi(app, holdId, sharedKey, {
        cookie: personalUserA.cookie,
      });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.data.idempotentReplay).toBe(true);
      expect(replayRes.body.data.trip.reference).toBe(
        firstRes.body.data.trip.reference,
      );

      const afterConsumed = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}after-consumed`,
        { cookie: personalUserA.cookie },
      );
      expect(afterConsumed.status).toBe(409);
      expect(afterConsumed.body.data.code).toBe("HOLD_ALREADY_CONSUMED");

      expect(gated.calls).toHaveLength(1);
    });

    it("rejects concurrent checkouts that reuse the same Idempotency-Key on different holds with 409 IDEMPOTENCY_CONFLICT", async () => {
      const gated = createGatedGateway();
      const app = createCustomBookingApp({ paymentGateway: gated.gateway });
      const holdARes = await createHoldViaApi(
        app,
        { vehicleModelId: "mercedes-e-class" },
        personalUserA.cookie,
      );
      const holdBRes = await createHoldViaApi(
        app,
        { vehicleModelId: "bmw-5-series" },
        personalUserA.cookie,
      );
      expect(holdARes.status).toBe(201);
      expect(holdBRes.status).toBe(201);
      const holdAId = holdARes.body.data.hold.id as string;
      const holdBId = holdBRes.body.data.hold.id as string;
      const sharedKey = `${TEST_IDEMPOTENCY_PREFIX}cross-hold-same-key`;

      const firstPromise = request(app)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", sharedKey)
        .send({ holdId: holdAId })
        .then((res) => res);

      await gated.entered;

      const conflictingRes = await checkoutViaApi(app, holdBId, sharedKey, {
        cookie: personalUserA.cookie,
      });
      expect(conflictingRes.status).toBe(409);
      expect(conflictingRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      gated.release();
      const firstRes = await firstPromise;
      expect(firstRes.status).toBe(201);
      expect(gated.calls).toHaveLength(1);

      const [paymentsWithKey, holdBTrips, holdBStatus] = await Promise.all([
        prisma.payment.count({ where: { idempotencyKey: sharedKey } }),
        prisma.trip.count({ where: { bookingHoldId: holdBId } }),
        prisma.bookingHold.findUnique({
          where: { id: holdBId },
          select: { status: true },
        }),
      ]);
      expect(paymentsWithKey).toBe(1);
      expect(holdBTrips).toBe(0);
      expect(holdBStatus?.status).toBe("active");
    });

    it("returns 502 and keeps a pending payment without re-charging when the gateway throws", async () => {
      const { gateway, calls } = createScriptedGateway(() => {
        throw new Error("Simulated PSP timeout");
      });
      const app = createCustomBookingApp({ paymentGateway: gateway });
      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const key = `${TEST_IDEMPOTENCY_PREFIX}gateway-throws`;

      const res = await checkoutViaApi(app, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(res.status).toBe(502);
      expect(res.body.status).toBe("error");
      expect(res.body.code).toBe("PAYMENT_GATEWAY_UNAVAILABLE");

      const [payments, tripsCount, receiptsCount, holdRow] = await Promise.all([
        prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
        prisma.bookingHold.findUnique({
          where: { id: holdId },
          select: { status: true },
        }),
      ]);
      expect(payments).toHaveLength(1);
      expect(payments[0]).toMatchObject({
        status: "pending",
        provider: "pending",
        providerReference: null,
        tripId: null,
        amountCents: holdRes.body.data.hold.quotedFareCents,
      });
      expect(payments[0]?.requestFingerprint).toBe(
        buildCheckoutRequestFingerprint({ holdId, idempotencyKey: key }),
      );
      expect(tripsCount).toBe(0);
      expect(receiptsCount).toBe(0);
      expect(holdRow?.status).toBe("active");

      const retrySame = await checkoutViaApi(app, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(retrySame.status).toBe(409);
      expect(retrySame.body.data.code).toBe("PAYMENT_IN_PROGRESS");

      const retryOther = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}gateway-throws-2`,
        { cookie: personalUserA.cookie },
      );
      expect(retryOther.status).toBe(409);
      expect(retryOther.body.data.code).toBe("PAYMENT_IN_PROGRESS");

      const releaseRes = await request(app)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseRes.status).toBe(409);
      expect(releaseRes.body.data.code).toBe("PAYMENT_IN_PROGRESS");
      expect(calls).toHaveLength(1);
    });

    it("returns reachable 503 CHECKOUT_REFERENCE_EXHAUSTED on trip counter overflow and retains the captured pending payment without re-charging", async () => {
      await setReferenceCounter(TEST_TRIP_COUNTER_SCOPE, 9999);
      const { gateway, calls } = createScriptedGateway(() => ({
        status: "succeeded",
        provider: "test-gateway",
        providerReference: "test_capture_overflow",
        card: { brand: "visa", last4: "4242" },
      }));
      const app = createCustomBookingApp({ paymentGateway: gateway });
      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const key = `${TEST_IDEMPOTENCY_PREFIX}overflow-trip`;

      const res = await checkoutViaApi(app, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(res.status).toBe(503);
      expect(res.body.status).toBe("error");
      expect(res.body.code).toBe("CHECKOUT_REFERENCE_EXHAUSTED");
      expect(calls).toHaveLength(1);

      const [paymentRow, tripCount, receiptCount, holdRow, counterRows] =
        await Promise.all([
          prisma.payment.findFirst({ where: { bookingHoldId: holdId } }),
          prisma.trip.count({ where: { bookingHoldId: holdId } }),
          prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
          prisma.bookingHold.findUnique({
            where: { id: holdId },
            select: { status: true },
          }),
          prisma.referenceCounter.findMany({
            where: {
              scope: {
                in: [TEST_TRIP_COUNTER_SCOPE, TEST_RECEIPT_COUNTER_SCOPE],
              },
            },
            orderBy: { scope: "asc" },
          }),
        ]);

      expect(paymentRow).toMatchObject({
        status: "pending",
        provider: "test-gateway",
        providerReference: "test_capture_overflow",
        tripId: null,
      });
      expect(tripCount).toBe(0);
      expect(receiptCount).toBe(0);
      expect(holdRow?.status).toBe("active");
      expect(
        counterRows.map((row) => ({ scope: row.scope, value: row.value })),
      ).toEqual([{ scope: TEST_TRIP_COUNTER_SCOPE, value: 9999 }]);

      const retrySame = await checkoutViaApi(app, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(retrySame.status).toBe(409);
      expect(retrySame.body.data.code).toBe("PAYMENT_IN_PROGRESS");
      expect(calls).toHaveLength(1);
    });

    it("rolls back the trip counter increment when receipt reference allocation overflows", async () => {
      await setReferenceCounter(TEST_TRIP_COUNTER_SCOPE, 5);
      await setReferenceCounter(TEST_RECEIPT_COUNTER_SCOPE, 9999);
      const { gateway, calls } = createScriptedGateway(() => ({
        status: "succeeded",
        provider: "test-gateway",
        providerReference: "test_capture_receipt_overflow",
        card: null,
      }));
      const app = createCustomBookingApp({ paymentGateway: gateway });
      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const res = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}overflow-receipt`,
        { cookie: personalUserA.cookie },
      );
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("CHECKOUT_REFERENCE_EXHAUSTED");
      expect(calls).toHaveLength(1);

      const [counterRows, paymentRow, tripCount] = await Promise.all([
        prisma.referenceCounter.findMany({
          where: {
            scope: {
              in: [TEST_TRIP_COUNTER_SCOPE, TEST_RECEIPT_COUNTER_SCOPE],
            },
          },
          orderBy: { scope: "asc" },
        }),
        prisma.payment.findFirst({ where: { bookingHoldId: holdId } }),
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
      ]);
      expect(
        counterRows.map((row) => ({ scope: row.scope, value: row.value })),
      ).toEqual([
        { scope: TEST_RECEIPT_COUNTER_SCOPE, value: 9999 },
        { scope: TEST_TRIP_COUNTER_SCOPE, value: 5 },
      ]);
      expect(paymentRow).toMatchObject({
        status: "pending",
        provider: "test-gateway",
        providerReference: "test_capture_receipt_overflow",
        tripId: null,
      });
      expect(tripCount).toBe(0);
    });

    it("recomputes time after the Stage-3 lock, refuses confirmation if the hold expired during a slow charge, and keeps the captured pending payment", async () => {
      const { gateway, calls } = createScriptedGateway(() => {
        currentNowMs =
          BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + IN_FLIGHT_HOLD_GRACE_MS + 5_000;
        return {
          status: "succeeded",
          provider: "test-gateway",
          providerReference: "test_late_capture",
          card: null,
        };
      });
      const app = createCustomBookingApp({ paymentGateway: gateway });
      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const key = `${TEST_IDEMPOTENCY_PREFIX}expired-during-charge`;

      const res = await checkoutViaApi(app, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(res.status).toBe(409);
      expect(res.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");
      expect(calls).toHaveLength(1);

      const [holdRow, payments, tripsCount, receiptsCount] = await Promise.all([
        prisma.bookingHold.findUnique({
          where: { id: holdId },
          select: { status: true },
        }),
        prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      ]);
      expect(holdRow?.status).toBe("expired");
      expect(payments).toHaveLength(1);
      expect(payments[0]).toMatchObject({
        status: "pending",
        provider: "test-gateway",
        providerReference: "test_late_capture",
        tripId: null,
      });
      expect(tripsCount).toBe(0);
      expect(receiptsCount).toBe(0);

      const retryRes = await checkoutViaApi(app, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(retryRes.status).toBe(409);
      expect(retryRes.body.data.code).toBe("PAYMENT_IN_PROGRESS");
      expect(calls).toHaveLength(1);
    });

    it("never shortens hold expiry during Stage-1 grace extension and extends short remaining TTL for the in-flight capture", async () => {
      const observedExpiries: Array<number | undefined> = [];
      const declineGateway = createScriptedGateway(async (chargeRequest) => {
        const row = await prisma.bookingHold.findUnique({
          where: { id: chargeRequest.holdId },
          select: { expiresAt: true },
        });
        observedExpiries.push(row?.expiresAt.getTime());
        return {
          status: "failed",
          provider: "test-gateway",
          providerReference: `decline_${observedExpiries.length}`,
          card: null,
          failureMessage: "Card declined",
        };
      });

      // Scenario A: 8-minute hold checked out immediately; expiry must remain
      // T+8m rather than being shortened to now + 2m grace.
      const longHoldApp = createCustomBookingApp({
        paymentGateway: declineGateway.gateway,
        holdTtlMs: 8 * 60 * 1000,
      });
      const longHoldRes = await createHoldViaApi(
        longHoldApp,
        {},
        personalUserA.cookie,
      );
      expect(longHoldRes.status).toBe(201);
      const longHoldId = longHoldRes.body.data.hold.id as string;
      currentNowMs = BASE_NOW_MS + 10_000;

      const declinedLong = await checkoutViaApi(
        longHoldApp,
        longHoldId,
        `${TEST_IDEMPOTENCY_PREFIX}grace-long`,
        { cookie: personalUserA.cookie },
      );
      expect(declinedLong.status).toBe(402);
      expect(declinedLong.body.data.code).toBe("PAYMENT_FAILED");

      const originalLongExpiry = BASE_NOW_MS + 8 * 60 * 1000;
      expect(observedExpiries[0]).toBe(originalLongExpiry);
      const longHoldAfter = await prisma.bookingHold.findUnique({
        where: { id: longHoldId },
        select: { status: true, expiresAt: true },
      });
      expect(longHoldAfter).toEqual({
        status: "active",
        expiresAt: new Date(originalLongExpiry),
      });
      const longPayment = await prisma.payment.findFirst({
        where: { bookingHoldId: longHoldId },
      });
      expect(longPayment).toMatchObject({
        status: "failed",
        provider: "test-gateway",
        providerReference: "decline_1",
      });

      const releaseLong = await request(longHoldApp)
        .delete(`/api/v1/booking/holds/${longHoldId}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseLong.status).toBe(200);

      // Scenario B: 10-minute hold with 1 minute left at checkout; expiry
      // extends to stage1Now + grace and stays extended after a decline.
      currentNowMs = BASE_NOW_MS;
      const shortHoldApp = createCustomBookingApp({
        paymentGateway: declineGateway.gateway,
        holdTtlMs: DEFAULT_HOLD_TTL_MS,
      });
      const shortHoldRes = await createHoldViaApi(
        shortHoldApp,
        {},
        personalUserA.cookie,
      );
      expect(shortHoldRes.status).toBe(201);
      const shortHoldId = shortHoldRes.body.data.hold.id as string;
      currentNowMs = BASE_NOW_MS + 9 * 60 * 1000;

      const declinedShort = await checkoutViaApi(
        shortHoldApp,
        shortHoldId,
        `${TEST_IDEMPOTENCY_PREFIX}grace-short`,
        { cookie: personalUserA.cookie },
      );
      expect(declinedShort.status).toBe(402);
      expect(declinedShort.body.data.code).toBe("PAYMENT_FAILED");

      const extendedExpiry =
        BASE_NOW_MS + 9 * 60 * 1000 + IN_FLIGHT_HOLD_GRACE_MS;
      expect(observedExpiries[1]).toBe(extendedExpiry);
      const shortHoldAfter = await prisma.bookingHold.findUnique({
        where: { id: shortHoldId },
        select: { status: true, expiresAt: true },
      });
      expect(shortHoldAfter).toEqual({
        status: "active",
        expiresAt: new Date(extendedExpiry),
      });

      // Past the original expiry but within the grace extension: still active.
      currentNowMs = BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + 30_000;
      const holdView = await request(shortHoldApp)
        .get(`/api/v1/booking/holds/${shortHoldId}`)
        .set("Cookie", personalUserA.cookie);
      expect(holdView.status).toBe(200);
      expect(holdView.body.data.hold.status).toBe("active");
      expect(holdView.body.data.hold.expiresAt).toBe(
        new Date(extendedExpiry).toISOString(),
      );
      expect(declineGateway.calls).toHaveLength(2);
    });

    it("caps repeated Stage-1 grace extensions at createdAt + holdTtlMs + IN_FLIGHT_HOLD_GRACE_MS across declined/cancelled retries", async () => {
      const scriptedGateway = createScriptedGateway((chargeRequest) => ({
        status:
          chargeRequest.simulateOutcome === "cancellation"
            ? "cancelled"
            : "failed",
        provider: "test-gateway",
        providerReference: `cap_grace_${chargeRequest.idempotencyKey}`,
        card: null,
        failureMessage:
          chargeRequest.simulateOutcome === "cancellation"
            ? "Cancelled"
            : "Declined",
      }));
      const app = createCustomBookingApp({
        paymentGateway: scriptedGateway.gateway,
        holdTtlMs: DEFAULT_HOLD_TTL_MS,
      });

      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const maxGraceCeilingMs =
        BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + IN_FLIGHT_HOLD_GRACE_MS;

      // Attempt 1 at T+9m: extends from T+10m to T+11m.
      currentNowMs = BASE_NOW_MS + 9 * 60 * 1000;
      const attempt1 = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}grace-cap-1`,
        { cookie: personalUserA.cookie, body: { simulateOutcome: "failure" } },
      );
      expect(attempt1.status).toBe(402);

      // Attempt 2 at T+10m30s: reaches ceiling T+12m (never T+12m30s).
      currentNowMs = BASE_NOW_MS + 10 * 60 * 1000 + 30_000;
      const attempt2 = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}grace-cap-2`,
        { cookie: personalUserA.cookie, body: { simulateOutcome: "failure" } },
      );
      expect(attempt2.status).toBe(402);

      const holdAfterAttempt2 = await prisma.bookingHold.findUnique({
        where: { id: holdId },
        select: { expiresAt: true },
      });
      expect(holdAfterAttempt2?.expiresAt.getTime()).toBe(maxGraceCeilingMs);

      // Attempt 3 at T+11m30s: still strictly capped at T+12m (never T+13m30s).
      currentNowMs = BASE_NOW_MS + 11 * 60 * 1000 + 30_000;
      const attempt3 = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}grace-cap-3`,
        {
          cookie: personalUserA.cookie,
          body: { simulateOutcome: "cancellation" },
        },
      );
      expect(attempt3.status).toBe(409);
      expect(attempt3.body.data.code).toBe("PAYMENT_CANCELLED");

      const holdAfterAttempt3 = await prisma.bookingHold.findUnique({
        where: { id: holdId },
        select: { status: true, expiresAt: true },
      });
      expect(holdAfterAttempt3).toEqual({
        status: "active",
        expiresAt: new Date(maxGraceCeilingMs),
      });

      // Past T+12m ceiling: hold expires cleanly without calling the gateway.
      currentNowMs = maxGraceCeilingMs + 1000;
      const attempt4 = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}grace-cap-4`,
        { cookie: personalUserA.cookie },
      );
      expect(attempt4.status).toBe(410);
      expect(attempt4.body.data.code).toBe("HOLD_EXPIRED");
      expect(scriptedGateway.calls).toHaveLength(3);
    });

    it("emits sanitized reconciliation and gateway error logs without card/token/PII leakage on 502, slow-capture 410, and Stage-3 overflow", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const secretToken = "tok_ultra_secret_never_log_987654";

      try {
        // 1. Stage-2 gateway throw -> 502 with sanitized payment_gateway_error log.
        const throwingGateway = createScriptedGateway(() => {
          throw new Error("Simulated upstream gateway timeout");
        });
        const throwingApp = createCustomBookingApp({
          paymentGateway: throwingGateway.gateway,
        });
        const hold1Res = await createHoldViaApi(
          throwingApp,
          {},
          personalUserA.cookie,
        );
        const hold1Id = hold1Res.body.data.hold.id as string;

        const res502 = await checkoutViaApi(
          throwingApp,
          hold1Id,
          `${TEST_IDEMPOTENCY_PREFIX}log-502`,
          {
            cookie: personalUserA.cookie,
            body: {
              paymentMethod: {
                type: "card",
                brand: "visa",
                last4: "4242",
                token: secretToken,
              },
            },
          },
        );
        expect(res502.status).toBe(502);

        const payment1 = await prisma.payment.findFirst({
          where: { bookingHoldId: hold1Id },
          select: { id: true },
        });
        const gatewayErrorEntry = errorSpy.mock.calls.find(
          (args) =>
            typeof args[1] === "object" &&
            args[1] !== null &&
            (args[1] as Record<string, unknown>).event ===
              "payment_gateway_error",
        );
        expect(gatewayErrorEntry).toBeDefined();
        expect(gatewayErrorEntry?.[1]).toMatchObject({
          event: "payment_gateway_error",
          paymentId: payment1?.id,
          holdId: hold1Id,
          errorName: "Error",
          errorMessage: "Simulated upstream gateway timeout",
        });

        // 2. Stage-3 slow capture expiry -> 409 PAYMENT_RECONCILIATION_PENDING with payment_reconciliation_required log.
        errorSpy.mockClear();
        const slowGateway = createScriptedGateway(() => {
          currentNowMs =
            BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + IN_FLIGHT_HOLD_GRACE_MS + 5_000;
          return {
            status: "succeeded",
            provider: "test-gateway",
            providerReference: "test_log_late_capture",
            card: { brand: "visa", last4: "4242" },
          };
        });
        const slowApp = createCustomBookingApp({
          paymentGateway: slowGateway.gateway,
        });
        const hold2Res = await createHoldViaApi(
          slowApp,
          { vehicleModelId: "bmw-5-series" },
          personalUserA.cookie,
        );
        const hold2Id = hold2Res.body.data.hold.id as string;

        const res409 = await checkoutViaApi(
          slowApp,
          hold2Id,
          `${TEST_IDEMPOTENCY_PREFIX}log-409-reconcile`,
          {
            cookie: personalUserA.cookie,
            body: {
              paymentMethod: {
                type: "card",
                brand: "visa",
                last4: "4242",
                token: secretToken,
              },
            },
          },
        );
        expect(res409.status).toBe(409);
        expect(res409.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");

        const payment2 = await prisma.payment.findFirst({
          where: { bookingHoldId: hold2Id },
          select: { id: true },
        });
        const lateCaptureLog = errorSpy.mock.calls.find(
          (args) =>
            typeof args[1] === "object" &&
            args[1] !== null &&
            (args[1] as Record<string, unknown>).event ===
              "payment_reconciliation_required",
        );
        expect(lateCaptureLog).toBeDefined();
        expect(lateCaptureLog?.[1]).toMatchObject({
          event: "payment_reconciliation_required",
          paymentId: payment2?.id,
          holdId: hold2Id,
          provider: "test-gateway",
          providerReference: "test_log_late_capture",
          amountCents: hold2Res.body.data.hold.quotedFareCents,
          currency: "USD",
          reason: "hold_expired_during_capture",
          metadataPersisted: true,
        });

        // 3. Stage-3 reference overflow -> 503 with payment_reconciliation_required log.
        errorSpy.mockClear();
        currentNowMs = BASE_NOW_MS;
        await setReferenceCounter(TEST_TRIP_COUNTER_SCOPE, 9999);
        const overflowGateway = createScriptedGateway(() => ({
          status: "succeeded",
          provider: "test-gateway",
          providerReference: "test_log_overflow_capture",
          card: { brand: "visa", last4: "4242" },
        }));
        const overflowApp = createCustomBookingApp({
          paymentGateway: overflowGateway.gateway,
        });
        const hold3Res = await createHoldViaApi(
          overflowApp,
          { vehicleClassId: "luxury-sedan", vehicleModelId: "bmw-7-series" },
          personalUserA.cookie,
        );
        const hold3Id = hold3Res.body.data.hold.id as string;

        const res503 = await checkoutViaApi(
          overflowApp,
          hold3Id,
          `${TEST_IDEMPOTENCY_PREFIX}log-503`,
          {
            cookie: personalUserA.cookie,
            body: {
              paymentMethod: {
                type: "card",
                brand: "visa",
                last4: "4242",
                token: secretToken,
              },
            },
          },
        );
        expect(res503.status).toBe(503);

        const payment3 = await prisma.payment.findFirst({
          where: { bookingHoldId: hold3Id },
          select: { id: true },
        });
        const overflowLog = errorSpy.mock.calls.find(
          (args) =>
            typeof args[1] === "object" &&
            args[1] !== null &&
            (args[1] as Record<string, unknown>).event ===
              "payment_reconciliation_required",
        );
        expect(overflowLog).toBeDefined();
        expect(overflowLog?.[1]).toMatchObject({
          event: "payment_reconciliation_required",
          paymentId: payment3?.id,
          holdId: hold3Id,
          provider: "test-gateway",
          providerReference: "test_log_overflow_capture",
          amountCents: hold3Res.body.data.hold.quotedFareCents,
          currency: "USD",
          reason: "CHECKOUT_REFERENCE_EXHAUSTED",
          metadataPersisted: true,
        });

        const allSerializedLogs = JSON.stringify(errorSpy.mock.calls);
        expect(allSerializedLogs).not.toContain(secretToken);
        expect(allSerializedLogs).not.toContain("4242");
        expect(allSerializedLogs).not.toContain(personalUserA.email);
      } finally {
        errorSpy.mockRestore();
      }
    });

    it("serializes Stage-3 finalization on vehicle_classes FOR UPDATE and re-evaluates expiry after the class lock to prevent single-unit oversell", async () => {
      const gated = createGatedGateway();
      const app = createCustomBookingApp({ paymentGateway: gated.gateway });

      const holdARes = await createHoldViaApi(
        app,
        {
          vehicleClassId: singleUnitClassId,
          vehicleModelId: singleUnitModelId,
        },
        personalUserA.cookie,
      );
      expect(holdARes.status).toBe(201);
      const holdAId = holdARes.body.data.hold.id as string;
      const holdAExpiresAtMs = Date.parse(
        holdARes.body.data.hold.expiresAt as string,
      );

      const checkoutPromise = request(app)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}stage3-class-lock`)
        .send({ holdId: holdAId })
        .then((res) => res);

      await gated.entered;

      const classLocked = createDeferred<void>();
      const releaseClassLock = createDeferred<void>();
      let blockerTxId: string | null = null;

      // Hold the vehicle_classes row lock (simulating a concurrent createHold)
      // while releasing Stage 3 so Stage 3 blocks on vehicle_classes FOR UPDATE.
      const blockerTx = prisma.$transaction(
        async (tx) => {
          const txRows = await tx.$queryRaw<Array<{ txid: string }>>`
            SELECT pg_current_xact_id()::text AS txid
          `;
          blockerTxId = txRows[0]?.txid ?? null;
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM vehicle_classes WHERE id = ${singleUnitClassId}::uuid FOR UPDATE
          `;
          classLocked.resolve();
          await releaseClassLock.promise;
        },
        { maxWait: 5000, timeout: 10000 },
      );

      try {
        await classLocked.promise;
        gated.release();

        // Wait deterministically until Stage 3 is blocked on blockerTx's row lock.
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && blockerTxId !== null) {
          const waitingRows = await prisma.$queryRaw<
            Array<{ waiting: number }>
          >`
            SELECT COUNT(*)::int AS waiting
            FROM pg_locks
            WHERE granted = false
              AND locktype = 'transactionid'
              AND transactionid::text = ${blockerTxId}
          `;
          if ((waitingRows[0]?.waiting ?? 0) > 0) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }

        // Advance clock past holdA expiry while Stage 3 is waiting on vehicle_classes.
        currentNowMs = holdAExpiresAtMs + 1000;
      } finally {
        releaseClassLock.resolve();
        await blockerTx;
      }

      const checkoutRes = await checkoutPromise;
      expect(checkoutRes.status).toBe(409);
      expect(checkoutRes.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");

      // Because Stage 3 refused to confirm past expiry after acquiring the class
      // lock, personalUserB can cleanly claim the single unit with zero oversell.
      const holdBRes = await createHoldViaApi(
        app,
        {
          vehicleClassId: singleUnitClassId,
          vehicleModelId: singleUnitModelId,
          contactEmail: personalUserB.email,
        },
        personalUserB.cookie,
      );
      expect(holdBRes.status).toBe(201);

      const [activeTrips, activeHolds] = await Promise.all([
        prisma.trip.count({
          where: {
            vehicleClassId: singleUnitClassId,
            status: { in: ["booked", "inProgress"] },
          },
        }),
        prisma.bookingHold.count({
          where: {
            vehicleClassId: singleUnitClassId,
            status: "active",
            expiresAt: { gt: new Date(currentNowMs) },
          },
        }),
      ]);
      expect(activeTrips).toBe(0);
      expect(activeHolds).toBe(1);
    });

    it("returns 409 PAYMENT_RECONCILIATION_PENDING, persists providerReference, and logs hold_released_during_capture when a hold is released mid-capture", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const { gateway, calls } = createScriptedGateway(
          async (chargeRequest) => {
            await prisma.bookingHold.update({
              where: { id: chargeRequest.holdId },
              data: { status: "released" },
            });
            return {
              status: "succeeded",
              provider: "test-gateway",
              providerReference: "test_released_during_capture",
              card: { brand: "visa", last4: "4242" },
            };
          },
        );
        const app = createCustomBookingApp({ paymentGateway: gateway });
        const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
        expect(holdRes.status).toBe(201);
        const holdId = holdRes.body.data.hold.id as string;

        const res = await checkoutViaApi(
          app,
          holdId,
          `${TEST_IDEMPOTENCY_PREFIX}released-during-charge`,
          { cookie: personalUserA.cookie },
        );
        expect(res.status).toBe(409);
        expect(res.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");
        expect(calls).toHaveLength(1);

        const [holdRow, payments, tripCount] = await Promise.all([
          prisma.bookingHold.findUnique({
            where: { id: holdId },
            select: { status: true },
          }),
          prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
          prisma.trip.count({ where: { bookingHoldId: holdId } }),
        ]);
        expect(holdRow?.status).toBe("released");
        expect(payments).toHaveLength(1);
        expect(payments[0]).toMatchObject({
          status: "pending",
          provider: "test-gateway",
          providerReference: "test_released_during_capture",
          tripId: null,
        });
        expect(tripCount).toBe(0);

        const reconcileLog = errorSpy.mock.calls.find(
          (args) =>
            typeof args[1] === "object" &&
            args[1] !== null &&
            (args[1] as Record<string, unknown>).event ===
              "payment_reconciliation_required",
        );
        expect(reconcileLog).toBeDefined();
        expect(reconcileLog?.[1]).toMatchObject({
          event: "payment_reconciliation_required",
          paymentId: payments[0]?.id,
          holdId,
          provider: "test-gateway",
          providerReference: "test_released_during_capture",
          reason: "hold_released_during_capture",
          metadataPersisted: true,
        });
      } finally {
        errorSpy.mockRestore();
      }
    });

    it("validates Idempotency-Key replay payloads with a stored request fingerprint and falls back safely for legacy null rows", async () => {
      const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
      const holdId = holdRes.body.data.hold.id as string;
      const key = `${TEST_IDEMPOTENCY_PREFIX}fingerprint-replay`;
      const token = "tok_opaque_secret_value_123";
      const paymentMethod: PaymentMethodInput = {
        type: "card",
        brand: "visa",
        last4: "4242",
        token,
      };

      const firstRes = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body: { paymentMethod, simulateOutcome: "success" },
      });
      expect(firstRes.status).toBe(201);

      const expectedFingerprint = buildCheckoutRequestFingerprint({
        holdId,
        idempotencyKey: key,
        paymentMethod,
        simulateOutcome: "success",
      });
      expect(expectedFingerprint).not.toBe(
        buildCheckoutRequestFingerprint({
          holdId,
          idempotencyKey: key,
          paymentMethod: { ...paymentMethod, token: "tok_other_value_456" },
          simulateOutcome: "success",
        }),
      );

      const paymentRow = await prisma.payment.findFirst({
        where: { bookingHoldId: holdId },
      });
      expect(paymentRow?.requestFingerprint).toBe(expectedFingerprint);
      expect(JSON.stringify(paymentRow)).not.toContain(token);

      const identicalReplay = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body: { paymentMethod, simulateOutcome: "success" },
      });
      expect(identicalReplay.status).toBe(200);
      expect(identicalReplay.body.data.idempotentReplay).toBe(true);

      const omittedPayload = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(omittedPayload.status).toBe(409);
      expect(omittedPayload.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      const changedToken = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { ...paymentMethod, token: "tok_other_value_456" },
          simulateOutcome: "success",
        },
      });
      expect(changedToken.status).toBe(409);
      expect(changedToken.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      const changedOutcome = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body: { paymentMethod, simulateOutcome: "failure" },
      });
      expect(changedOutcome.status).toBe(409);
      expect(changedOutcome.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      const changedCard = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
          simulateOutcome: "success",
        },
      });
      expect(changedCard.status).toBe(409);
      expect(changedCard.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      // Legacy/seeded rows without a fingerprint fall back to safe card metadata.
      await prisma.payment.update({
        where: { id: paymentRow!.id },
        data: { requestFingerprint: null },
      });
      const legacyReplay = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: {
            type: "card",
            brand: "visa",
            last4: "4242",
            token: "tok_other_value_456",
          },
          simulateOutcome: "failure",
        },
      });
      expect(legacyReplay.status).toBe(200);
      expect(legacyReplay.body.data.idempotentReplay).toBe(true);

      const legacyMismatch = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
        },
      });
      expect(legacyMismatch.status).toBe(409);
      expect(legacyMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");
    });

    it("returns a uniform 409 IDEMPOTENCY_CONFLICT message for cross-actor replays regardless of whether holdId matches", async () => {
      const holdARes = await createHoldViaApi(
        testApp,
        { vehicleModelId: "mercedes-e-class" },
        personalUserA.cookie,
      );
      const holdBRes = await createHoldViaApi(
        testApp,
        { vehicleModelId: "bmw-5-series" },
        personalUserB.cookie,
      );
      expect(holdARes.status).toBe(201);
      expect(holdBRes.status).toBe(201);
      const holdAId = holdARes.body.data.hold.id as string;
      const holdBId = holdBRes.body.data.hold.id as string;
      const key = `${TEST_IDEMPOTENCY_PREFIX}uniform-oracle`;

      const ownerCheckout = await checkoutViaApi(testApp, holdAId, key, {
        cookie: personalUserA.cookie,
      });
      expect(ownerCheckout.status).toBe(201);

      const attackerSameHold = await checkoutViaApi(testApp, holdAId, key, {
        cookie: personalUserB.cookie,
      });
      const attackerDifferentHold = await checkoutViaApi(
        testApp,
        holdBId,
        key,
        { cookie: personalUserB.cookie },
      );

      expect(attackerSameHold.status).toBe(409);
      expect(attackerDifferentHold.status).toBe(409);
      expect(attackerSameHold.body).toEqual(attackerDifferentHold.body);
      expect(attackerSameHold.body.data.code).toBe("IDEMPOTENCY_CONFLICT");
    });

    it("rejects mismatched replay payloads with 409 IDEMPOTENCY_CONFLICT for failed, cancelled, and in-flight pending payments", async () => {
      const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      // 1. Failed payment fingerprint mismatch
      const failedKey = `${TEST_IDEMPOTENCY_PREFIX}fp-failed`;
      const failedOriginal = await checkoutViaApi(testApp, holdId, failedKey, {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
          simulateOutcome: "failure",
        },
      });
      expect(failedOriginal.status).toBe(402);

      const failedIdenticalReplay = await checkoutViaApi(
        testApp,
        holdId,
        failedKey,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: { type: "card", brand: "visa", last4: "4242" },
            simulateOutcome: "failure",
          },
        },
      );
      expect(failedIdenticalReplay.status).toBe(402);

      const failedMismatch = await checkoutViaApi(testApp, holdId, failedKey, {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
          simulateOutcome: "failure",
        },
      });
      expect(failedMismatch.status).toBe(409);
      expect(failedMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      // 2. Cancelled payment fingerprint mismatch
      const cancelledKey = `${TEST_IDEMPOTENCY_PREFIX}fp-cancelled`;
      const cancelledOriginal = await checkoutViaApi(
        testApp,
        holdId,
        cancelledKey,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: { type: "card", brand: "visa", last4: "4242" },
            simulateOutcome: "cancellation",
          },
        },
      );
      expect(cancelledOriginal.status).toBe(409);
      expect(cancelledOriginal.body.data.code).toBe("PAYMENT_CANCELLED");

      const cancelledMismatch = await checkoutViaApi(
        testApp,
        holdId,
        cancelledKey,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: { type: "card", brand: "amex", last4: "3782" },
            simulateOutcome: "cancellation",
          },
        },
      );
      expect(cancelledMismatch.status).toBe(409);
      expect(cancelledMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      // 3. In-flight pending payment fingerprint mismatch
      const gated = createGatedGateway();
      const gatedApp = createCustomBookingApp({
        paymentGateway: gated.gateway,
      });
      const pendingKey = `${TEST_IDEMPOTENCY_PREFIX}fp-pending`;
      const inFlightPromise = request(gatedApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", pendingKey)
        .send({
          holdId,
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
        })
        .then((res) => res);

      await gated.entered;

      const pendingMismatch = await checkoutViaApi(
        gatedApp,
        holdId,
        pendingKey,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
          },
        },
      );
      expect(pendingMismatch.status).toBe(409);
      expect(pendingMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      const pendingIdentical = await checkoutViaApi(
        gatedApp,
        holdId,
        pendingKey,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: { type: "card", brand: "visa", last4: "4242" },
          },
        },
      );
      expect(pendingIdentical.status).toBe(409);
      expect(pendingIdentical.body.data.code).toBe("PAYMENT_IN_PROGRESS");

      gated.release();
      const completed = await inFlightPromise;
      expect(completed.status).toBe(201);
      expect(gated.calls).toHaveLength(1);
    });

    it("enforces the one-pending-payment-per-hold unique index and maps P2002 races to PAYMENT_IN_PROGRESS and IDEMPOTENCY_CONFLICT", async () => {
      const holdARes = await createHoldViaApi(
        testApp,
        { vehicleModelId: "mercedes-e-class" },
        personalUserA.cookie,
      );
      const holdBRes = await createHoldViaApi(
        testApp,
        { vehicleModelId: "bmw-5-series" },
        personalUserA.cookie,
      );
      expect(holdARes.status).toBe(201);
      expect(holdBRes.status).toBe(201);
      const holdAId = holdARes.body.data.hold.id as string;
      const holdBId = holdBRes.body.data.hold.id as string;
      const firstKey = `${TEST_IDEMPOTENCY_PREFIX}p2002-pending-a`;

      const pendingA = await prisma.payment.create({
        data: {
          bookingHoldId: holdAId,
          idempotencyKey: firstKey,
          amountCents: 5000,
          currency: "USD",
          status: "pending",
          provider: "pending",
          requestFingerprint: "a".repeat(64),
        },
        select: { id: true },
      });

      let pendingError: unknown;
      try {
        await prisma.payment.create({
          data: {
            bookingHoldId: holdAId,
            idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}p2002-pending-b`,
            amountCents: 5000,
            currency: "USD",
            status: "pending",
            provider: "pending",
            requestFingerprint: "b".repeat(64),
          },
        });
      } catch (err) {
        pendingError = err;
      }
      expect(pendingError).toBeDefined();
      expect(resolveCheckoutP2002Error(pendingError)).toMatchObject({
        statusCode: 409,
        code: "PAYMENT_IN_PROGRESS",
      });

      let keyError: unknown;
      try {
        await prisma.payment.create({
          data: {
            bookingHoldId: holdBId,
            idempotencyKey: firstKey,
            amountCents: 5000,
            currency: "USD",
            status: "pending",
            provider: "pending",
            requestFingerprint: "c".repeat(64),
          },
        });
      } catch (err) {
        keyError = err;
      }
      expect(keyError).toBeDefined();
      expect(resolveCheckoutP2002Error(keyError)).toMatchObject({
        statusCode: 409,
        code: "IDEMPOTENCY_CONFLICT",
      });
      expect(
        resolveCheckoutP2002Error(new Error("not a Prisma error")),
      ).toBeNull();
      expect(await prisma.payment.count({ where: { id: pendingA.id } })).toBe(
        1,
      );
    });
  });

  describe("Hold Authorization Privacy & Active Hold Cap", () => {
    it("returns indistinguishable 404 HOLD_NOT_FOUND for nonexistent, unauthorized-user, and unauthenticated-guest hold access", async () => {
      const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const guestHoldRes = await createHoldViaApi(testApp, {
        timing: "onDemand",
        scheduledAt: null,
        vehicleModelId: null,
        isAirportPickup: false,
        flightNumber: null,
        contactName: "Guest Privacy",
        contactEmail: `guest.privacy${TEST_EMAIL_DOMAIN}`,
      });
      expect(guestHoldRes.status).toBe(201);
      const guestHoldId = guestHoldRes.body.data.hold.id as string;
      const missingId = "00000000-0000-4000-8000-000000000000";
      const expectedNotFoundBody = {
        status: "fail",
        data: { code: "HOLD_NOT_FOUND", message: "Booking hold was not found" },
      };

      const responses = await Promise.all([
        request(testApp)
          .get(`/api/v1/booking/holds/${missingId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp)
          .get(`/api/v1/booking/holds/${holdId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp)
          .delete(`/api/v1/booking/holds/${missingId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp)
          .delete(`/api/v1/booking/holds/${holdId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp).get(`/api/v1/booking/holds/${guestHoldId}`),
        request(testApp).delete(`/api/v1/booking/holds/${guestHoldId}`),
      ]);
      for (const res of responses) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual(expectedNotFoundBody);
      }
      expect(
        new Set(responses.map((res) => JSON.stringify(res.body))).size,
      ).toBe(1);

      const checkoutRes = await checkoutViaApi(
        testApp,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}privacy-checkout`,
        { cookie: personalUserB.cookie },
      );
      expect(checkoutRes.status).toBe(404);
      expect(checkoutRes.body).toEqual(expectedNotFoundBody);
      expect(
        await prisma.payment.count({ where: { bookingHoldId: holdId } }),
      ).toBe(0);
      const guestRow = await prisma.bookingHold.findUnique({
        where: { id: guestHoldId },
        select: { status: true },
      });
      expect(guestRow?.status).toBe("active");
    });

    it("caps active holds at MAX_ACTIVE_HOLDS_PER_ACTOR (5) for authenticated users and ignores released or expired holds", async () => {
      expect(MAX_ACTIVE_HOLDS_PER_ACTOR).toBe(5);
      const heldIds: string[] = [];
      for (let index = 0; index < MAX_ACTIVE_HOLDS_PER_ACTOR; index += 1) {
        const res = await createHoldViaApi(
          testApp,
          {
            scheduledAt: `2028-07-${String(11 + index).padStart(2, "0")}T12:00:00.000Z`,
            contactEmail: `cap-user-${index}${TEST_EMAIL_DOMAIN}`,
          },
          personalUserA.cookie,
        );
        expect(res.status).toBe(201);
        heldIds.push(res.body.data.hold.id as string);
      }

      const sixth = await createHoldViaApi(
        testApp,
        { scheduledAt: "2028-07-16T12:00:00.000Z" },
        personalUserA.cookie,
      );
      expect(sixth.status).toBe(429);
      expect(sixth.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
      expect(
        await prisma.bookingHold.count({
          where: { userId: personalUserA.id, status: "active" },
        }),
      ).toBe(5);

      const releaseRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${heldIds[0]}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseRes.status).toBe(200);
      const afterRelease = await createHoldViaApi(
        testApp,
        { scheduledAt: "2028-07-16T12:00:00.000Z" },
        personalUserA.cookie,
      );
      expect(afterRelease.status).toBe(201);

      currentNowMs = BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + 1000;
      const afterExpiry = await createHoldViaApi(
        testApp,
        { scheduledAt: "2028-07-17T12:00:00.000Z" },
        personalUserA.cookie,
      );
      expect(afterExpiry.status).toBe(201);
    });

    it("supports configurable maxActiveHoldsPerActor and keys guest caps by normalized contactEmail", async () => {
      const cappedApp = createCustomBookingApp({
        maxActiveHoldsPerActor: 2,
      });
      const guestEmail = `guest.cap${TEST_EMAIL_DOMAIN}`;

      const firstGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-11T12:00:00.000Z",
        contactEmail: guestEmail.toUpperCase(),
      });
      expect(firstGuest.status).toBe(201);
      expect(firstGuest.body.data.hold.contactEmail).toBe(guestEmail);
      const secondGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-12T12:00:00.000Z",
        contactEmail: guestEmail,
      });
      expect(secondGuest.status).toBe(201);
      const thirdGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-13T12:00:00.000Z",
        contactEmail: `  ${guestEmail.toUpperCase()}  `,
      });
      expect(thirdGuest.status).toBe(429);
      expect(thirdGuest.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
      const otherGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-13T12:00:00.000Z",
        contactEmail: `other.guest${TEST_EMAIL_DOMAIN}`,
      });
      expect(otherGuest.status).toBe(201);

      const firstUserHold = await createHoldViaApi(
        cappedApp,
        {
          scheduledAt: "2028-07-11T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
          contactEmail: `cap-a${TEST_EMAIL_DOMAIN}`,
        },
        personalUserA.cookie,
      );
      expect(firstUserHold.status).toBe(201);
      const secondUserHold = await createHoldViaApi(
        cappedApp,
        {
          scheduledAt: "2028-07-12T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
          contactEmail: `cap-b${TEST_EMAIL_DOMAIN}`,
        },
        personalUserA.cookie,
      );
      expect(secondUserHold.status).toBe(201);
      const thirdUserHold = await createHoldViaApi(
        cappedApp,
        {
          scheduledAt: "2028-07-13T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
          contactEmail: `cap-c${TEST_EMAIL_DOMAIN}`,
        },
        personalUserA.cookie,
      );
      expect(thirdUserHold.status).toBe(429);
      expect(thirdUserHold.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
    });

    it("enforces maxActiveHoldsPerActor atomically across 5 concurrent createHold requests via per-actor advisory locking", async () => {
      const cappedApp = createCustomBookingApp({
        maxActiveHoldsPerActor: 2,
      });

      const responses = await Promise.all(
        [0, 1, 2, 3, 4].map((index) =>
          createHoldViaApi(
            cappedApp,
            {
              scheduledAt: `2028-07-${String(20 + index).padStart(2, "0")}T12:00:00.000Z`,
              contactEmail: `concurrent-cap-${index}${TEST_EMAIL_DOMAIN}`,
            },
            personalUserA.cookie,
          ),
        ),
      );

      const statuses = responses.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 201, 429, 429, 429]);

      for (const res of responses.filter((item) => item.status === 429)) {
        expect(res.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
      }

      const activeHoldsCount = await prisma.bookingHold.count({
        where: { userId: personalUserA.id, status: "active" },
      });
      expect(activeHoldsCount).toBe(2);
    });
  });

  describe("Deterministic Reference Counters", () => {
    it("allocates sequential deterministic trip and receipt references atomically across concurrent checkouts", async () => {
      const holdARes = await createHoldViaApi(
        testApp,
        { vehicleModelId: "mercedes-e-class" },
        personalUserA.cookie,
      );
      const holdBRes = await createHoldViaApi(
        testApp,
        { vehicleModelId: "bmw-5-series" },
        personalUserA.cookie,
      );
      expect(holdARes.status).toBe(201);
      expect(holdBRes.status).toBe(201);
      const holdAId = holdARes.body.data.hold.id as string;
      const holdBId = holdBRes.body.data.hold.id as string;

      const [resA, resB] = await Promise.all([
        checkoutViaApi(testApp, holdAId, `${TEST_IDEMPOTENCY_PREFIX}refs-a`, {
          cookie: personalUserA.cookie,
        }),
        checkoutViaApi(testApp, holdBId, `${TEST_IDEMPOTENCY_PREFIX}refs-b`, {
          cookie: personalUserA.cookie,
        }),
      ]);
      expect(resA.status).toBe(201);
      expect(resB.status).toBe(201);

      const allocated = [resA.body.data, resB.body.data].map((data) => ({
        trip: data.trip.reference as string,
        receipt: data.receipt.receiptReference as string,
      }));
      expect(allocated.map((item) => item.trip).sort()).toEqual([
        "MSR-20280710-0001",
        "MSR-20280710-0002",
      ]);
      expect(allocated.map((item) => item.receipt).sort()).toEqual([
        "RCP-202807-0001",
        "RCP-202807-0002",
      ]);
      for (const item of allocated) {
        expect(item.trip.slice(-4)).toBe(item.receipt.slice(-4));
      }

      const counterRows = await prisma.referenceCounter.findMany({
        where: {
          scope: { in: [TEST_TRIP_COUNTER_SCOPE, TEST_RECEIPT_COUNTER_SCOPE] },
        },
        orderBy: { scope: "asc" },
      });
      expect(
        counterRows.map((row) => ({ scope: row.scope, value: row.value })),
      ).toEqual([
        { scope: TEST_RECEIPT_COUNTER_SCOPE, value: 2 },
        { scope: TEST_TRIP_COUNTER_SCOPE, value: 2 },
      ]);
    });
  });

  describe("Booking Schedule Time Rules", () => {
    it("rejects past scheduledAt for search/revalidate/hold and ignores client scheduledAt for onDemand", async () => {
      const pastScheduledAt = "2028-07-10T08:00:00.000Z";

      const searchPast = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: pastScheduledAt,
          passengers: 2,
          luggage: 1,
        });
      expect(searchPast.status).toBe(422);
      expect(searchPast.body.data.code).toBe("SCHEDULED_AT_IN_PAST");
      expect(searchPast.body.data.fields.scheduledAt).toBeDefined();

      const revalidatePast = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: pastScheduledAt,
          passengers: 2,
          luggage: 1,
          vehicleClassId: "executive-sedan",
          vehicleModelId: "mercedes-e-class",
        });
      expect(revalidatePast.status).toBe(422);
      expect(revalidatePast.body.data.code).toBe("SCHEDULED_AT_IN_PAST");

      const holdPast = await createHoldViaApi(
        testApp,
        { scheduledAt: pastScheduledAt },
        personalUserA.cookie,
      );
      expect(holdPast.status).toBe(422);
      expect(holdPast.body.data.code).toBe("SCHEDULED_AT_IN_PAST");
      expect(
        await prisma.bookingHold.count({ where: { userId: personalUserA.id } }),
      ).toBe(0);

      const skewScheduledAt = new Date(
        BASE_NOW_MS - 2 * 60 * 1000,
      ).toISOString();
      const searchWithinSkew = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: skewScheduledAt,
          passengers: 2,
          luggage: 1,
        });
      expect(searchWithinSkew.status).toBe(200);
      const holdWithinSkew = await createHoldViaApi(
        testApp,
        { scheduledAt: skewScheduledAt, vehicleModelId: "bmw-5-series" },
        personalUserA.cookie,
      );
      expect(holdWithinSkew.status).toBe(201);
      expect(holdWithinSkew.body.data.hold.scheduledAt).toBe(skewScheduledAt);

      const onDemandSearch = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "onDemand",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: "2030-01-01T00:00:00.000Z",
          passengers: 2,
          luggage: 1,
        });
      expect(onDemandSearch.status).toBe(200);
      expect(onDemandSearch.body.data.scheduledAt).toBe(
        new Date(BASE_NOW_MS).toISOString(),
      );

      const onDemandHold = await createHoldViaApi(
        testApp,
        {
          timing: "onDemand",
          scheduledAt: "2030-01-01T00:00:00.000Z",
          vehicleClassId: "luxury-sedan",
          vehicleModelId: null,
          isAirportPickup: false,
          flightNumber: null,
        },
        personalUserA.cookie,
      );
      expect(onDemandHold.status).toBe(201);
      expect(onDemandHold.body.data.hold.timing).toBe("onDemand");
      expect(onDemandHold.body.data.hold.scheduledAt).toBe(
        new Date(BASE_NOW_MS).toISOString(),
      );
    });
  });

  describe("Booking Rate Limiting", () => {
    it("enforces dedicated hold and payment limiters and shares the payment bucket across /payments and /checkout", async () => {
      const limitedApp = createCustomBookingApp({
        enableRateLimit: true,
        rateLimit: {
          windowMs: 60_000,
          baselineLimit: 500,
          bookingHoldLimit: 2,
          bookingPaymentLimit: 2,
        },
      });

      for (let index = 0; index < 2; index += 1) {
        const res = await createHoldViaApi(
          limitedApp,
          {
            scheduledAt: `2028-07-${String(11 + index).padStart(2, "0")}T12:00:00.000Z`,
            vehicleModelId: "bmw-5-series",
          },
          personalUserA.cookie,
        );
        expect(res.status).toBe(201);
      }
      const holdLimited = await createHoldViaApi(
        limitedApp,
        {
          scheduledAt: "2028-07-15T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
        },
        personalUserA.cookie,
      );
      expect(holdLimited.status).toBe(429);
      expect(holdLimited.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      for (let index = 0; index < 2; index += 1) {
        const invalidPayment = await request(limitedApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}limit-${index}`)
          .send({});
        expect(invalidPayment.status).toBe(400);
        expect(invalidPayment.body.data.code).toBe("VALIDATION_ERROR");
      }
      const checkoutLimited = await request(limitedApp)
        .post("/api/v1/booking/checkout")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}limit-checkout`)
        .send({});
      expect(checkoutLimited.status).toBe(429);
      expect(checkoutLimited.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      const paymentsLimited = await request(limitedApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}limit-third`)
        .send({});
      expect(paymentsLimited.status).toBe(429);
      expect(paymentsLimited.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      // Search is not part of the hold/payment buckets.
      const searchRes = await request(limitedApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: "2028-07-16T12:00:00.000Z",
          passengers: 2,
          luggage: 1,
        });
      expect(searchRes.status).toBe(200);
    });

    it("keys booking limiters by IPv6 /56 subnet so rotating addresses in one subnet share a bucket while another subnet is unaffected", async () => {
      const limitedApp = createCustomBookingApp({
        enableRateLimit: true,
        trustProxy: 1,
        rateLimit: {
          windowMs: 60_000,
          baselineLimit: 500,
          bookingHoldLimit: 2,
        },
      });
      const sendHold = (ip: string) =>
        request(limitedApp)
          .post("/api/v1/booking/holds")
          .set("X-Forwarded-For", ip)
          .send({});

      expect((await sendHold("2001:db8:abcd:1200::1")).status).toBe(400);
      expect((await sendHold("2001:db8:abcd:1200::2")).status).toBe(400);

      const thirdSameSubnet = await sendHold("2001:db8:abcd:12ff::9");
      expect(thirdSameSubnet.status).toBe(429);
      expect(thirdSameSubnet.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      const otherSubnet = await sendHold("2001:db8:1300::1");
      expect(otherSubnet.status).toBe(400);
      expect(otherSubnet.body.data.code).toBe("VALIDATION_ERROR");
    });
  });
});
