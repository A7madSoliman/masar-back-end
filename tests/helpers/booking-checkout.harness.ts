import request from "supertest";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { createApp } from "../../src/app.js";
import { env } from "../../src/config/env.js";
import { disconnectPrisma, prisma } from "../../src/config/prisma.js";
import { DEFAULT_HOLD_TTL_MS } from "../../src/services/booking-checkout.service.js";
import type {
  PaymentChargeRequest,
  PaymentChargeResult,
  PaymentGateway,
} from "../../src/services/payment-gateway.service.js";
import { signAuthToken } from "../../src/utils/jwt.js";

export const BASE_NOW_MS = Date.parse("2028-07-10T09:00:00.000Z");
export const bookingClock = { nowMs: BASE_NOW_MS };

export const SCHEDULED_AT = "2028-07-10T12:00:00.000Z";
export const TEST_EMAIL_DOMAIN = "@be004-test.example";
export const TEST_SLUG_PREFIX = "be004-test-";
export const TEST_IDEMPOTENCY_PREFIX = "be004-test-";
export const TEST_TRIP_COUNTER_SCOPE = "trip:20280710";
export const TEST_RECEIPT_COUNTER_SCOPE = "receipt:202807";
export const ORG_A_NAME = "BE-004 Test Corp A";
export const ORG_B_NAME = "BE-004 Test Corp B";

export const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  booking: {
    now: () => new Date(bookingClock.nowMs),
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

export interface TestUserFixture {
  id: string;
  email: string;
  fullName: string;
  cookie: string;
}

export const classIdBySlug = new Map<string, string>();
export const modelIdBySlug = new Map<string, string>();

export let personalUserA: TestUserFixture;
export let personalUserB: TestUserFixture;
export let corpActiveMember: TestUserFixture;
export let corpDisabledMember: TestUserFixture;
export let corpPendingMember: TestUserFixture;
export let corpOtherOrgMember: TestUserFixture;
export let corpOrgAId: string;
export let corpOrgBId: string;
export let singleUnitClassId: string;
export let singleUnitModelId: string;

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
        userId: null,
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

export function buildHoldPayload(overrides: Record<string, unknown> = {}) {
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

export function createCustomBookingApp(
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
      now: () => new Date(bookingClock.nowMs),
      holdTtlMs: options.holdTtlMs ?? DEFAULT_HOLD_TTL_MS,
      maxActiveHoldsPerActor: options.maxActiveHoldsPerActor,
      paymentGateway: options.paymentGateway,
      allowPaymentSimulation: true,
    },
  });
}

export function createScriptedGateway(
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

export function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

export function createGatedGateway(): {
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

export async function setReferenceCounter(
  scope: string,
  value: number,
): Promise<void> {
  await prisma.referenceCounter.upsert({
    where: { scope },
    update: { value },
    create: { scope, value },
  });
}

export async function createHoldViaApi(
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

export async function checkoutViaApi(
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

export function registerBookingCheckoutLifecycle(): void {
  beforeAll(async () => {
    await cleanupTestData();
    await ensureCanonicalCatalog();
  });

  beforeEach(async () => {
    bookingClock.nowMs = BASE_NOW_MS;
    await cleanupTestData();
    await seedTestFixtures();
  });

  afterAll(async () => {
    await cleanupTestData();
    await disconnectPrisma();
  });
}
