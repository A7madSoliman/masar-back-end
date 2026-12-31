import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import type {
  BookingService,
  BookingTiming,
  PricingKind,
  TripLifecycleStatus,
  TripScope,
} from "../src/generated/prisma/enums.js";
import { hashPassword, verifyPassword } from "../src/utils/crypto.js";
import { signAuthToken } from "../src/utils/jwt.js";

const TEST_EMAIL_DOMAIN = "@be005-test.example";
const TEST_IDEMPOTENCY_PREFIX = "be005-test-";
const TEST_REF_PREFIX = "MSR-202805";
const TEST_RECEIPT_PREFIX = "RCP-202805";
const TEST_ORG_NAME = "BE-005 Test Corp";
const DEFAULT_PASSWORD = "Password123!";

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
});

interface TestUserFixture {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  cookie: string;
  tokenVersion: number;
}

interface SeedTripOptions {
  reference: string;
  receiptReference: string;
  idempotencyKey: string;
  scope: TripScope;
  userId: string;
  organizationId?: string | null;
  requesterMemberId?: string | null;
  requesterNameSnapshot?: string | null;
  service?: BookingService;
  timing?: BookingTiming;
  status: TripLifecycleStatus;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours?: number | null;
  scheduledAt: string;
  bookedAt: string;
  vehicleClassSlug?: string;
  vehicleClassNameSnapshot?: string;
  vehicleModelSnapshot?: string | null;
  pricingKind?: PricingKind;
  fareCents: number;
  passengerName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  cardBrand?: string;
  cardLast4?: string;
}

function buildCookieHeader(userId: string, tokenVersion = 0): string {
  const token = signAuthToken(
    { sub: userId, tokenVersion },
    { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN },
  );
  return `${env.COOKIE_NAME}=${token}`;
}

function getSetCookieHeaders(res: request.Response): string[] {
  const header = res.headers["set-cookie"];
  if (!header) {
    return [];
  }
  return Array.isArray(header) ? header : [header];
}

function extractAuthCookieValue(res: request.Response): string {
  const setCookies = getSetCookieHeaders(res);
  const authCookie = setCookies.find((item) =>
    item.startsWith(`${env.COOKIE_NAME}=`),
  );
  if (!authCookie) {
    throw new Error(`Expected ${env.COOKIE_NAME} Set-Cookie header`);
  }
  const pair = authCookie.split(";")[0];
  if (!pair) {
    throw new Error("Malformed Set-Cookie header");
  }
  return pair;
}

async function cleanupTestData(): Promise<void> {
  await prisma.receipt.deleteMany({
    where: {
      receiptReference: { startsWith: TEST_RECEIPT_PREFIX },
    },
  });

  await prisma.payment.deleteMany({
    where: {
      idempotencyKey: { startsWith: TEST_IDEMPOTENCY_PREFIX },
    },
  });

  await prisma.trip.deleteMany({
    where: {
      reference: { startsWith: TEST_REF_PREFIX },
    },
  });

  await prisma.organizationMember.deleteMany({
    where: {
      organization: { name: TEST_ORG_NAME },
    },
  });

  await prisma.organization.deleteMany({
    where: { name: TEST_ORG_NAME },
  });

  await prisma.verificationToken.deleteMany({
    where: {
      email: { endsWith: TEST_EMAIL_DOMAIN },
    },
  });

  await prisma.user.deleteMany({
    where: {
      email: { endsWith: TEST_EMAIL_DOMAIN },
    },
  });
}

async function createTestUser(options: {
  emailLocal: string;
  fullName: string;
  phone?: string | null;
  password?: string | null;
  emailVerified?: boolean;
  googleSub?: string | null;
  tokenVersion?: number;
}): Promise<TestUserFixture> {
  const email = `${options.emailLocal}${TEST_EMAIL_DOMAIN}`.toLowerCase();
  const passwordHash =
    options.password === null
      ? null
      : await hashPassword(options.password ?? DEFAULT_PASSWORD, "test");

  const user = await prisma.user.create({
    data: {
      email,
      fullName: options.fullName,
      phone: options.phone === undefined ? "+201001110001" : options.phone,
      passwordHash,
      googleSub: options.googleSub ?? null,
      emailVerifiedAt:
        options.emailVerified === false
          ? null
          : new Date("2028-05-01T08:00:00Z"),
      tokenVersion: options.tokenVersion ?? 0,
    },
    select: {
      id: true,
      email: true,
      fullName: true,
      phone: true,
      tokenVersion: true,
    },
  });

  return {
    ...user,
    cookie: buildCookieHeader(user.id, user.tokenVersion),
  };
}

async function seedPaidTrip(options: SeedTripOptions) {
  const bookedAt = new Date(options.bookedAt);
  const scheduledAt = new Date(options.scheduledAt);
  const cardBrand = options.cardBrand ?? "visa";
  const cardLast4 = options.cardLast4 ?? "4242";

  const trip = await prisma.trip.create({
    data: {
      reference: options.reference,
      scope: options.scope,
      userId: options.userId,
      organizationId: options.organizationId ?? null,
      requesterMemberId: options.requesterMemberId ?? null,
      requesterNameSnapshot: options.requesterNameSnapshot ?? null,
      service: options.service ?? "pointToPoint",
      timing: options.timing ?? "scheduled",
      status: options.status,
      paymentStatus: "paid",
      pickupLocation: options.pickupLocation,
      dropoffLocation: options.dropoffLocation,
      hours: options.hours ?? null,
      scheduledAt,
      bookedAt,
      vehicleClassSlug: options.vehicleClassSlug ?? "executive-sedan",
      vehicleClassNameSnapshot:
        options.vehicleClassNameSnapshot ?? "Executive Sedan",
      vehicleModelSnapshot:
        options.vehicleModelSnapshot === undefined
          ? "Mercedes-Benz E-Class"
          : options.vehicleModelSnapshot,
      pricingKind: options.pricingKind ?? "customQuote",
      fareCents: options.fareCents,
      currency: "USD",
      contactName: options.contactName,
      contactEmail: options.contactEmail,
      contactPhone: options.contactPhone,
      passengerName: options.passengerName,
      isAirportPickup: false,
      flightNumber: null,
    },
  });

  const payment = await prisma.payment.create({
    data: {
      tripId: trip.id,
      bookingHoldId: null,
      idempotencyKey: options.idempotencyKey,
      amountCents: options.fareCents,
      currency: "USD",
      status: "succeeded",
      provider: "simulated",
      providerReference: `sim_${options.reference}`,
      paidAt: bookedAt,
    },
  });

  const receipt = await prisma.receipt.create({
    data: {
      tripId: trip.id,
      paymentId: payment.id,
      receiptReference: options.receiptReference,
      amountCents: options.fareCents,
      currency: "USD",
      issuedAt: bookedAt,
      snapshotJson: {
        tripReference: options.reference,
        receiptReference: options.receiptReference,
        scope: options.scope,
        passengerName: options.passengerName,
        contactName: options.contactName,
        pickupLocation: options.pickupLocation,
        dropoffLocation: options.dropoffLocation,
        scheduledAt: options.scheduledAt,
        bookedAt: options.bookedAt,
        vehicleClass: options.vehicleClassNameSnapshot ?? "Executive Sedan",
        vehicleModel:
          options.vehicleModelSnapshot === undefined
            ? "Mercedes-Benz E-Class"
            : options.vehicleModelSnapshot,
        amountCents: options.fareCents,
        currency: "USD",
        paymentStatus: "paid",
        provider: "simulated",
        providerReference: `sim_${options.reference}`,
        providerSecret: "sk_test_internal_do_not_leak",
        cardBrand,
        cardLast4,
      },
    },
  });

  return { trip, payment, receipt };
}

async function seedAccountFixtures() {
  const userA = await createTestUser({
    emailLocal: "user-a",
    fullName: "Tarek El-Masry",
    phone: "+201005551111",
  });
  const userB = await createTestUser({
    emailLocal: "user-b",
    fullName: "Nadia Hassan",
    phone: "+201005552222",
  });
  const org = await prisma.organization.create({
    data: {
      name: TEST_ORG_NAME,
      taxId: "999-888-777",
    },
  });
  const memberA = await prisma.organizationMember.create({
    data: {
      organizationId: org.id,
      userId: userA.id,
      invitedEmail: userA.email,
      displayName: userA.fullName,
      role: "admin",
      status: "active",
      joinedAt: new Date("2028-05-01T09:00:00Z"),
    },
  });
  const memberB = await prisma.organizationMember.create({
    data: {
      organizationId: org.id,
      userId: userB.id,
      invitedEmail: userB.email,
      displayName: userB.fullName,
      role: "employee",
      status: "active",
      joinedAt: new Date("2028-05-01T09:15:00Z"),
    },
  });

  // 5 personal trips for User A (2 booked, 1 inProgress, 1 completed, 1 cancelled)
  const aBookedLater = await seedPaidTrip({
    reference: "MSR-20280501-0001",
    receiptReference: "RCP-202805-0001",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}a-1`,
    scope: "personal",
    userId: userA.id,
    status: "booked",
    pickupLocation: "Zamalek",
    dropoffLocation: "New Cairo",
    scheduledAt: "2028-05-20T10:00:00.000Z",
    bookedAt: "2028-05-10T09:00:00.000Z",
    vehicleClassSlug: "luxury-sedan",
    vehicleClassNameSnapshot: "Luxury Sedan",
    vehicleModelSnapshot: null,
    timing: "onDemand",
    fareCents: 13000,
    passengerName: userA.fullName,
    contactName: userA.fullName,
    contactEmail: userA.email,
    contactPhone: "+201005551111",
    cardBrand: "mastercard",
    cardLast4: "5555",
  });

  const aBookedSooner = await seedPaidTrip({
    reference: "MSR-20280501-0002",
    receiptReference: "RCP-202805-0002",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}a-2`,
    scope: "personal",
    userId: userA.id,
    status: "booked",
    pickupLocation: "Cairo International Airport",
    dropoffLocation: "Four Seasons Nile Plaza",
    scheduledAt: "2028-05-15T14:30:00.000Z",
    bookedAt: "2028-05-12T08:00:00.000Z",
    fareCents: 18000,
    passengerName: userA.fullName,
    contactName: userA.fullName,
    contactEmail: userA.email,
    contactPhone: "+201005551111",
    cardBrand: "visa",
    cardLast4: "4242",
  });

  const aInProgress = await seedPaidTrip({
    reference: "MSR-20280501-0003",
    receiptReference: "RCP-202805-0003",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}a-3`,
    scope: "personal",
    userId: userA.id,
    service: "hourly",
    status: "inProgress",
    pickupLocation: "Heliopolis",
    dropoffLocation: "Cairo Festival City",
    hours: 4,
    scheduledAt: "2028-05-13T15:00:00.000Z",
    bookedAt: "2028-05-11T20:00:00.000Z",
    vehicleClassSlug: "executive-suv",
    vehicleClassNameSnapshot: "Executive SUV",
    vehicleModelSnapshot: "Mercedes-Benz V-Class",
    fareCents: 24000,
    passengerName: "Mona El-Masry",
    contactName: userA.fullName,
    contactEmail: userA.email,
    contactPhone: "+201005551111",
    cardBrand: "amex",
    cardLast4: "0005",
  });

  const aCompleted = await seedPaidTrip({
    reference: "MSR-20280501-0004",
    receiptReference: "RCP-202805-0004",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}a-4`,
    scope: "personal",
    userId: userA.id,
    status: "completed",
    pickupLocation: "New Cairo",
    dropoffLocation: "Giza Pyramids Plateau",
    scheduledAt: "2028-05-08T06:00:00.000Z",
    bookedAt: "2028-05-06T12:10:00.000Z",
    vehicleModelSnapshot: "BMW 5 Series",
    fareCents: 16500,
    passengerName: userA.fullName,
    contactName: userA.fullName,
    contactEmail: userA.email,
    contactPhone: "+201005551111",
  });

  const aCancelled = await seedPaidTrip({
    reference: "MSR-20280501-0005",
    receiptReference: "RCP-202805-0005",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}a-5`,
    scope: "personal",
    userId: userA.id,
    status: "cancelled",
    pickupLocation: "Maadi",
    dropoffLocation: "Smart Village",
    scheduledAt: "2028-05-05T07:30:00.000Z",
    bookedAt: "2028-05-04T10:45:00.000Z",
    vehicleClassSlug: "executive-suv",
    vehicleClassNameSnapshot: "Executive SUV",
    vehicleModelSnapshot: "Mercedes-Benz V-Class",
    fareCents: 9500,
    passengerName: "Claire Dubois",
    contactName: userA.fullName,
    contactEmail: userA.email,
    contactPhone: "+201005551111",
  });

  // Corporate trip belonging to User A (MUST stay isolated from /api/v1/account/*)
  const aCorporate = await seedPaidTrip({
    reference: "MSR-20280501-0090",
    receiptReference: "RCP-202805-0090",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}a-corp`,
    scope: "corporate",
    userId: userA.id,
    organizationId: org.id,
    requesterMemberId: memberA.id,
    requesterNameSnapshot: userA.fullName,
    status: "booked",
    pickupLocation: "Smart Village HQ",
    dropoffLocation: "Cairo International Airport",
    scheduledAt: "2028-05-14T09:00:00.000Z",
    bookedAt: "2028-05-13T09:00:00.000Z",
    fareCents: 31000,
    passengerName: "Corporate Executive",
    contactName: userA.fullName,
    contactEmail: userA.email,
    contactPhone: "+201005551111",
  });

  // Personal and corporate trips belonging to User B (IDOR targets)
  const bPersonal = await seedPaidTrip({
    reference: "MSR-20280502-0001",
    receiptReference: "RCP-202805-0201",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}b-personal`,
    scope: "personal",
    userId: userB.id,
    status: "booked",
    pickupLocation: "Garden City",
    dropoffLocation: "Alexandria Corniche",
    scheduledAt: "2028-05-19T08:00:00.000Z",
    bookedAt: "2028-05-12T18:00:00.000Z",
    fareCents: 45000,
    passengerName: userB.fullName,
    contactName: userB.fullName,
    contactEmail: userB.email,
    contactPhone: "+201005552222",
    cardBrand: "visa",
    cardLast4: "9876",
  });

  const bCorporate = await seedPaidTrip({
    reference: "MSR-20280502-0091",
    receiptReference: "RCP-202805-0291",
    idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}b-corp`,
    scope: "corporate",
    userId: userB.id,
    organizationId: org.id,
    requesterMemberId: memberB.id,
    requesterNameSnapshot: userB.fullName,
    status: "completed",
    pickupLocation: "Downtown Cairo",
    dropoffLocation: "Cairo International Airport",
    scheduledAt: "2028-05-07T08:00:00.000Z",
    bookedAt: "2028-05-06T08:00:00.000Z",
    fareCents: 19000,
    passengerName: userB.fullName,
    contactName: userB.fullName,
    contactEmail: userB.email,
    contactPhone: "+201005552222",
  });

  return {
    userA,
    userB,
    org,
    aBookedLater,
    aBookedSooner,
    aInProgress,
    aCompleted,
    aCancelled,
    aCorporate,
    bPersonal,
    bCorporate,
  };
}

describe("BE-005 Personal Account, Bookings & Individual Receipts", () => {
  beforeEach(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    await cleanupTestData();
    await disconnectPrisma();
  });

  describe("Authentication enforcement", () => {
    it("rejects every /api/v1/account/* endpoint with 401 when cookie is missing or invalid", async () => {
      const endpoints: Array<{
        method: "get" | "patch" | "post";
        path: string;
        body?: Record<string, unknown>;
      }> = [
        { method: "get", path: "/api/v1/account/overview" },
        { method: "get", path: "/api/v1/account/bookings" },
        {
          method: "get",
          path: "/api/v1/account/bookings/MSR-20280501-0001",
        },
        {
          method: "post",
          path: "/api/v1/account/bookings/MSR-20280501-0001/cancel",
        },
        { method: "get", path: "/api/v1/account/receipts" },
        { method: "get", path: "/api/v1/account/receipts/RCP-202805-0001" },
        { method: "get", path: "/api/v1/account/profile" },
        {
          method: "patch",
          path: "/api/v1/account/profile",
          body: { fullName: "Unauthorized Attempt" },
        },
        {
          method: "post",
          path: "/api/v1/account/change-password",
          body: {
            currentPassword: DEFAULT_PASSWORD,
            newPassword: "NewPassword123!",
          },
        },
      ];

      for (const endpoint of endpoints) {
        const missingCookieRes = await request(testApp)
          [endpoint.method](endpoint.path)
          .send(endpoint.body);
        expect(missingCookieRes.status).toBe(401);
        expect(missingCookieRes.body).toEqual({
          status: "fail",
          data: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });

        const invalidCookieRes = await request(testApp)
          [endpoint.method](endpoint.path)
          .set("Cookie", `${env.COOKIE_NAME}=invalid.jwt.token`)
          .send(endpoint.body);
        expect(invalidCookieRes.status).toBe(401);
        expect(invalidCookieRes.body.status).toBe("fail");
        expect(invalidCookieRes.body.data.code).toBe("UNAUTHORIZED");
      }
    });
  });

  describe("Profile read, update & mass assignment hardening", () => {
    it("returns safe profile fields, derived sign-in methods, active memberships, and personal summary", async () => {
      const { userA, org } = await seedAccountFixtures();

      const res = await request(testApp)
        .get("/api/v1/account/profile")
        .set("Cookie", userA.cookie);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("success");
      const { profile, summary } = res.body.data;

      expect(profile).toMatchObject({
        id: userA.id,
        email: userA.email,
        fullName: userA.fullName,
        phone: userA.phone,
        emailVerified: true,
        hasPassword: true,
        googleLinked: false,
        signInMethods: [
          { id: "email-password", linked: true },
          { id: "google", linked: false },
        ],
      });
      expect(profile.memberships).toHaveLength(1);
      expect(profile.memberships[0]).toMatchObject({
        organizationId: org.id,
        organizationName: TEST_ORG_NAME,
        role: "admin",
        status: "active",
      });

      expect(profile).not.toHaveProperty("passwordHash");
      expect(profile).not.toHaveProperty("password_hash");
      expect(profile).not.toHaveProperty("googleSub");
      expect(profile).not.toHaveProperty("google_sub");
      expect(profile).not.toHaveProperty("tokenVersion");
      expect(profile).not.toHaveProperty("token_version");

      expect(summary).toEqual({
        totalBookings: 5,
        upcomingBookings: 3,
        completedBookings: 1,
        cancelledBookings: 1,
      });
    });

    it("updates only the editable fullName and phone fields", async () => {
      const user = await createTestUser({
        emailLocal: "editable-fields",
        fullName: "Initial Name",
        phone: "+201001234567",
        emailVerified: false,
        tokenVersion: 2,
      });

      const patchRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({
          fullName: "Updated Name",
          phone: "+201009998888",
        });

      expect(patchRes.status).toBe(200);
      expect(patchRes.body.data.profile.fullName).toBe("Updated Name");
      expect(patchRes.body.data.profile.phone).toBe("+201009998888");
      expect(patchRes.body.data.profile.email).toBe(user.email);
      expect(patchRes.body.data.profile.emailVerified).toBe(false);

      const persisted = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(persisted.fullName).toBe("Updated Name");
      expect(persisted.phone).toBe("+201009998888");
      expect(persisted.email).toBe(user.email);
      expect(persisted.tokenVersion).toBe(2);
    });

    it("rejects email changes and other mass-assignment fields without mutating the account", async () => {
      const user = await createTestUser({
        emailLocal: "profile-email-guard",
        fullName: "Initial Name",
        phone: "+201001234567",
        emailVerified: false,
        tokenVersion: 2,
      });

      const tamperedRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({
          fullName: "Updated Name",
          phone: "+201009998888",
          email: "hacked@evil.example",
          emailVerifiedAt: "2020-01-01T00:00:00.000Z",
          tokenVersion: 99,
          role: "admin",
          passwordHash: "injected-hash",
          googleSub: "injected-google-sub",
          isActive: false,
        });

      expect(tamperedRes.status).toBe(400);
      expect(tamperedRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(tamperedRes.body.data.fields.email).toEqual([
        "Email address cannot be changed",
      ]);
      expect(tamperedRes.body.data.fields._form?.join(" ") ?? "").toContain(
        "role",
      );

      const sameEmailRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({ fullName: "Updated Name", email: user.email });

      expect(sameEmailRes.status).toBe(400);
      expect(sameEmailRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(sameEmailRes.body.data.fields.email).toEqual([
        "Email address cannot be changed",
      ]);

      const nullEmailRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({ email: null });

      expect(nullEmailRes.status).toBe(400);
      expect(nullEmailRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(nullEmailRes.body.data.fields.email).toEqual([
        "Email address cannot be changed",
      ]);

      const persisted = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(persisted.fullName).toBe("Initial Name");
      expect(persisted.phone).toBe("+201001234567");
      expect(persisted.email).toBe(user.email);
      expect(persisted.emailVerifiedAt).toBeNull();
      expect(persisted.tokenVersion).toBe(2);
      expect(persisted.googleSub).toBeNull();
      expect(
        await verifyPassword(DEFAULT_PASSWORD, persisted.passwordHash, "test"),
      ).toBe(true);
    });

    it("rejects empty/disallowed-only updates and invalid profile values with 400", async () => {
      const user = await createTestUser({
        emailLocal: "profile-invalid",
        fullName: "Valid Name",
      });

      const emptyRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({});
      expect(emptyRes.status).toBe(400);
      expect(emptyRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(emptyRes.body.data.message).toBe(
        "At least one editable profile field (fullName or phone) is required",
      );
      expect(emptyRes.body.data.fields._form).toEqual([
        "At least one editable profile field (fullName or phone) is required",
      ]);

      const disallowedOnlyRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({ email: "ignored@evil.example", role: "admin" });
      expect(disallowedOnlyRes.status).toBe(400);
      expect(disallowedOnlyRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(disallowedOnlyRes.body.data.fields.email).toEqual([
        "Email address cannot be changed",
      ]);
      expect(
        disallowedOnlyRes.body.data.fields._form?.join(" ") ?? "",
      ).toContain("role");

      const badNameRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({
          fullName: "Nadia <script>alert(1)</script>",
          phone: "+201001234567",
        });
      expect(badNameRes.status).toBe(400);
      expect(badNameRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(badNameRes.body.data.fields.fullName).toContain(
        "Full name can contain only letters, spaces, hyphens, and apostrophes",
      );

      const badValuesRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({ fullName: "A", phone: "123" });
      expect(badValuesRes.status).toBe(400);
      expect(badValuesRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(badValuesRes.body.data.fields.fullName).toBeDefined();
      expect(badValuesRes.body.data.fields.phone).toBeDefined();
    });

    it("accepts and persists leading-zero phone numbers verbatim", async () => {
      const user = await createTestUser({
        emailLocal: "leading-zero-phone",
        fullName: "Leading Zero User",
        phone: "+201001234567",
      });

      const patchRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({ phone: "01000000000" });

      expect(patchRes.status).toBe(200);
      expect(patchRes.body.data.profile.phone).toBe("01000000000");

      const persisted = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { phone: true },
      });
      expect(persisted.phone).toBe("01000000000");

      const getRes = await request(testApp)
        .get("/api/v1/account/profile")
        .set("Cookie", user.cookie);
      expect(getRes.status).toBe(200);
      expect(getRes.body.data.profile.phone).toBe("01000000000");
    });

    it("supports clearing phone to null explicitly", async () => {
      const user = await createTestUser({
        emailLocal: "profile-clear-phone",
        fullName: "Clear Phone User",
        phone: "+201001112222",
      });

      const res = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", user.cookie)
        .send({ phone: null });

      expect(res.status).toBe(200);
      expect(res.body.data.profile.phone).toBeNull();
    });
  });

  describe("Password change & immediate session revocation", () => {
    it("rejects wrong current password without mutating passwordHash or tokenVersion", async () => {
      const user = await createTestUser({
        emailLocal: "pw-wrong",
        fullName: "Password Test User",
      });

      const res = await request(testApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", user.cookie)
        .send({
          currentPassword: "WrongPassword123!",
          newPassword: "NewStrongPassword9!",
        });

      expect(res.status).toBe(400);
      expect(res.body.data.code).toBe("INVALID_CURRENT_PASSWORD");

      const persisted = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(persisted.tokenVersion).toBe(0);
      expect(
        await verifyPassword(DEFAULT_PASSWORD, persisted.passwordHash, "test"),
      ).toBe(true);
    });

    it("rejects identical, weak, and mismatched confirmation passwords with 400", async () => {
      const user = await createTestUser({
        emailLocal: "pw-validation",
        fullName: "Password Validation User",
      });

      const identicalRes = await request(testApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", user.cookie)
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: DEFAULT_PASSWORD,
        });
      expect(identicalRes.status).toBe(400);
      expect(identicalRes.body.data.code).toBe("VALIDATION_ERROR");

      const weakRes = await request(testApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", user.cookie)
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "short",
        });
      expect(weakRes.status).toBe(400);
      expect(weakRes.body.data.code).toBe("VALIDATION_ERROR");

      const mismatchRes = await request(testApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", user.cookie)
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "NewStrongPassword9!",
          confirmPassword: "DifferentPassword9!",
        });
      expect(mismatchRes.status).toBe(400);
      expect(mismatchRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(mismatchRes.body.data.fields.confirmPassword).toBeDefined();
    });

    it("handles OAuth-only users (passwordHash === null) safely with 400 PASSWORD_NOT_SET", async () => {
      const oauthUser = await createTestUser({
        emailLocal: "oauth-only",
        fullName: "Google Only User",
        password: null,
        googleSub: "be005-google-sub-12345",
      });

      const profileRes = await request(testApp)
        .get("/api/v1/account/profile")
        .set("Cookie", oauthUser.cookie);
      expect(profileRes.status).toBe(200);
      expect(profileRes.body.data.profile.hasPassword).toBe(false);
      expect(profileRes.body.data.profile.googleLinked).toBe(true);
      expect(profileRes.body.data.profile.signInMethods).toEqual([
        { id: "email-password", linked: false },
        { id: "google", linked: true },
      ]);

      const res = await request(testApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", oauthUser.cookie)
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "NewStrongPassword9!",
        });
      expect(res.status).toBe(400);
      expect(res.body.data.code).toBe("PASSWORD_NOT_SET");
    });

    it("rotates cookie, increments tokenVersion, revokes stale sessions, and updates login password", async () => {
      const user = await createTestUser({
        emailLocal: "pw-rotate",
        fullName: "Rotation User",
      });
      const staleSessionCookie = buildCookieHeader(user.id, 0);

      const changeRes = await request(testApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", user.cookie)
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "NewStrongPassword9!",
          confirmPassword: "NewStrongPassword9!",
        });

      expect(changeRes.status).toBe(200);
      expect(changeRes.body).toEqual({
        status: "success",
        data: { message: "Password updated successfully" },
      });

      const setCookies = getSetCookieHeaders(changeRes);
      const authSetCookie = setCookies.find((c) =>
        c.startsWith(`${env.COOKIE_NAME}=`),
      );
      expect(authSetCookie).toBeDefined();
      expect(authSetCookie).toContain("HttpOnly");
      expect(authSetCookie).toContain("SameSite=Lax");
      expect(authSetCookie).toContain("Path=/");

      const freshCookie = extractAuthCookieValue(changeRes);

      const persisted = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(persisted.tokenVersion).toBe(1);
      expect(
        await verifyPassword(
          "NewStrongPassword9!",
          persisted.passwordHash,
          "test",
        ),
      ).toBe(true);

      // Fresh cookie continues working.
      const freshProfileRes = await request(testApp)
        .get("/api/v1/account/profile")
        .set("Cookie", freshCookie);
      expect(freshProfileRes.status).toBe(200);

      // Previously captured cookie from another client is revoked immediately.
      const staleAccountRes = await request(testApp)
        .get("/api/v1/account/profile")
        .set("Cookie", staleSessionCookie);
      expect(staleAccountRes.status).toBe(401);
      expect(staleAccountRes.body.data.code).toBe("UNAUTHORIZED");

      const staleAuthMeRes = await request(testApp)
        .get("/api/v1/auth/me")
        .set("Cookie", staleSessionCookie);
      expect(staleAuthMeRes.status).toBe(401);

      // Revoked cookie is also rejected on mutating account routes.
      const stalePatchRes = await request(testApp)
        .patch("/api/v1/account/profile")
        .set("Cookie", staleSessionCookie)
        .send({ fullName: "Stale Mutation Attempt" });
      expect(stalePatchRes.status).toBe(401);
      expect(stalePatchRes.body.data.code).toBe("UNAUTHORIZED");

      const stalePasswordRes = await request(testApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", staleSessionCookie)
        .send({
          currentPassword: "NewStrongPassword9!",
          newPassword: "AnotherStrongPassword9!",
        });
      expect(stalePasswordRes.status).toBe(401);
      expect(stalePasswordRes.body.data.code).toBe("UNAUTHORIZED");

      // Old password fails login; new password succeeds.
      const oldLoginRes = await request(testApp)
        .post("/api/v1/auth/login")
        .send({ email: user.email, password: DEFAULT_PASSWORD });
      expect(oldLoginRes.status).toBe(401);

      const newLoginRes = await request(testApp)
        .post("/api/v1/auth/login")
        .send({ email: user.email, password: "NewStrongPassword9!" });
      expect(newLoginRes.status).toBe(200);
    });

    it("prevents concurrent double password change via atomic CAS (1x 200, 1x 409)", async () => {
      const user = await createTestUser({
        emailLocal: "pw-cas-race",
        fullName: "Concurrent Race User",
      });

      const bcryptTarget = bcrypt as unknown as {
        hash: (
          data: string | Buffer,
          saltOrRounds: string | number,
        ) => Promise<string>;
      };
      const originalHash = bcryptTarget.hash.bind(bcrypt);

      let arrived = 0;
      let releaseBarrier!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      const safetyTimer = setTimeout(() => releaseBarrier(), 5000);
      safetyTimer.unref();

      const hashSpy = vi
        .spyOn(bcryptTarget, "hash")
        .mockImplementation(async (data, saltOrRounds) => {
          arrived += 1;
          if (arrived >= 2) {
            releaseBarrier();
          }
          await barrier;
          return originalHash(data, saltOrRounds);
        });

      let responses: [request.Response, request.Response];
      try {
        responses = await Promise.all([
          request(testApp)
            .post("/api/v1/account/change-password")
            .set("Cookie", user.cookie)
            .send({
              currentPassword: DEFAULT_PASSWORD,
              newPassword: "FirstRacePassword9!",
            }),
          request(testApp)
            .post("/api/v1/account/change-password")
            .set("Cookie", user.cookie)
            .send({
              currentPassword: DEFAULT_PASSWORD,
              newPassword: "SecondRacePassword9!",
            }),
        ]);
      } finally {
        clearTimeout(safetyTimer);
        hashSpy.mockRestore();
      }

      const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const winner = responses.find((r) => r.status === 200);
      const loser = responses.find((r) => r.status === 409);
      expect(winner).toBeDefined();
      expect(loser).toBeDefined();
      expect(loser?.body.data.code).toBe("PASSWORD_CHANGED_CONCURRENTLY");

      const persisted = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(persisted.tokenVersion).toBe(1);

      const winnerCookie = extractAuthCookieValue(winner!);
      const profileRes = await request(testApp)
        .get("/api/v1/account/profile")
        .set("Cookie", winnerCookie);
      expect(profileRes.status).toBe(200);
    });

    it("rate limits POST /api/v1/account/change-password before auth with 429", async () => {
      const limitedApp = createApp({
        nodeEnv: "test",
        frontendOrigin: "http://localhost:3000",
        enableRateLimit: true,
        rateLimit: {
          windowMs: 60_000,
          baselineLimit: 100,
          authMutationLimit: 2,
        },
      });
      const user = await createTestUser({
        emailLocal: "pw-ratelimit",
        fullName: "Rate Limited User",
      });

      const unauth1 = await request(limitedApp)
        .post("/api/v1/account/change-password")
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "NewStrongPassword9!",
        });
      expect(unauth1.status).toBe(401);

      const unauth2 = await request(limitedApp)
        .post("/api/v1/account/change-password")
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "NewStrongPassword9!",
        });
      expect(unauth2.status).toBe(401);

      const unauth3 = await request(limitedApp)
        .post("/api/v1/account/change-password")
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "NewStrongPassword9!",
        });
      expect(unauth3.status).toBe(429);
      expect(unauth3.body.status).toBe("fail");
      expect(unauth3.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      const auth4 = await request(limitedApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", user.cookie)
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "NewStrongPassword9!",
        });
      expect(auth4.status).toBe(429);
      expect(auth4.body.data.code).toBe("RATE_LIMIT_EXCEEDED");
    });

    it("sets the Secure attribute on rotated auth cookie in production mode", async () => {
      const prodApp = createApp({
        nodeEnv: "production",
        frontendOrigin: "http://localhost:3000",
        enableRateLimit: false,
      });
      const user = await createTestUser({
        emailLocal: "pw-prod-cookie",
        fullName: "Production Cookie User",
      });

      const res = await request(prodApp)
        .post("/api/v1/account/change-password")
        .set("Cookie", user.cookie)
        .send({
          currentPassword: DEFAULT_PASSWORD,
          newPassword: "ProdStrongPassword9!",
        });

      expect(res.status).toBe(200);
      const authSetCookie = getSetCookieHeaders(res).find((c) =>
        c.startsWith(`${env.COOKIE_NAME}=`),
      );
      expect(authSetCookie).toBeDefined();
      expect(authSetCookie).toContain("Secure");
      expect(authSetCookie).toContain("HttpOnly");
      expect(authSetCookie).toContain("SameSite=Lax");
      expect(authSetCookie).toContain("Path=/");
    });
  });

  describe("Overview, bookings listing, pagination & filtering", () => {
    it("returns accurate KPIs, earliest booked trip, and top 3 recent personal bookings only", async () => {
      const { userA, aBookedSooner, aInProgress, aBookedLater } =
        await seedAccountFixtures();

      const res = await request(testApp)
        .get("/api/v1/account/overview")
        .set("Cookie", userA.cookie);

      expect(res.status).toBe(200);
      expect(res.body.data.summary).toEqual({
        totalBookings: 5,
        upcomingBookings: 3, // 2 booked + 1 inProgress
        completedBookings: 1,
        cancelledBookings: 1,
      });

      expect(res.body.data.nextUpcomingBooking.reference).toBe(
        aBookedSooner.trip.reference,
      );
      expect(res.body.data.nextUpcomingBooking.fareCents).toBe(18000);
      expect(res.body.data.nextUpcomingBooking.currency).toBe("USD");

      const recentRefs = res.body.data.recentBookings.map(
        (b: { reference: string }) => b.reference,
      );
      expect(recentRefs).toEqual([
        aBookedSooner.trip.reference,
        aInProgress.trip.reference,
        aBookedLater.trip.reference,
      ]);
    });

    it("returns zero KPIs and null nextUpcomingBooking for users with no personal bookings", async () => {
      const freshUser = await createTestUser({
        emailLocal: "no-bookings",
        fullName: "Fresh Customer",
      });

      const res = await request(testApp)
        .get("/api/v1/account/overview")
        .set("Cookie", freshUser.cookie);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        summary: {
          totalBookings: 0,
          upcomingBookings: 0,
          completedBookings: 0,
          cancelledBookings: 0,
        },
        nextUpcomingBooking: null,
        recentBookings: [],
      });
    });

    it("supports pagination, status filtering, search across fields, sorting, and rejects invalid limits", async () => {
      const {
        userA,
        aBookedSooner,
        aInProgress,
        aBookedLater,
        aCompleted,
        aCancelled,
      } = await seedAccountFixtures();

      // Page 1, limit 2 (default sort bookedAt_desc)
      const page1Res = await request(testApp)
        .get("/api/v1/account/bookings?page=1&limit=2")
        .set("Cookie", userA.cookie);
      expect(page1Res.status).toBe(200);
      expect(page1Res.body.data.pagination).toEqual({
        page: 1,
        limit: 2,
        total: 5,
        totalPages: 3,
      });
      expect(
        page1Res.body.data.bookings.map(
          (b: { reference: string }) => b.reference,
        ),
      ).toEqual([aBookedSooner.trip.reference, aInProgress.trip.reference]);

      // Page 3, limit 2
      const page3Res = await request(testApp)
        .get("/api/v1/account/bookings?page=3&limit=2")
        .set("Cookie", userA.cookie);
      expect(page3Res.status).toBe(200);
      expect(
        page3Res.body.data.bookings.map(
          (b: { reference: string }) => b.reference,
        ),
      ).toEqual([aCancelled.trip.reference]);

      // Status filter
      const bookedFilterRes = await request(testApp)
        .get("/api/v1/account/bookings?status=booked&sort=scheduledAt_asc")
        .set("Cookie", userA.cookie);
      expect(bookedFilterRes.status).toBe(200);
      expect(
        bookedFilterRes.body.data.bookings.map(
          (b: { reference: string }) => b.reference,
        ),
      ).toEqual([aBookedSooner.trip.reference, aBookedLater.trip.reference]);

      // Sort bookedAt_asc
      const ascRes = await request(testApp)
        .get("/api/v1/account/bookings?sort=bookedAt_asc&limit=2")
        .set("Cookie", userA.cookie);
      expect(ascRes.status).toBe(200);
      expect(
        ascRes.body.data.bookings.map(
          (b: { reference: string }) => b.reference,
        ),
      ).toEqual([aCancelled.trip.reference, aCompleted.trip.reference]);

      // Case-insensitive search across reference, receiptReference, passengerName, pickup/dropoff
      const searchQueries = [
        { q: "rcp-202805-0003", expected: aInProgress.trip.reference },
        { q: "claire dubois", expected: aCancelled.trip.reference },
        { q: "pyramids", expected: aCompleted.trip.reference },
        { q: "zamalek", expected: aBookedLater.trip.reference },
        { q: "msr-20280501-0002", expected: aBookedSooner.trip.reference },
      ];
      for (const item of searchQueries) {
        const searchRes = await request(testApp)
          .get(`/api/v1/account/bookings?search=${encodeURIComponent(item.q)}`)
          .set("Cookie", userA.cookie);
        expect(searchRes.status).toBe(200);
        expect(searchRes.body.data.pagination.total).toBe(1);
        expect(searchRes.body.data.bookings[0].reference).toBe(item.expected);
      }

      // Invalid pagination parameters
      const limitTooBigRes = await request(testApp)
        .get("/api/v1/account/bookings?limit=51")
        .set("Cookie", userA.cookie);
      expect(limitTooBigRes.status).toBe(400);
      expect(limitTooBigRes.body.data.code).toBe("VALIDATION_ERROR");

      const limitZeroRes = await request(testApp)
        .get("/api/v1/account/bookings?limit=0")
        .set("Cookie", userA.cookie);
      expect(limitZeroRes.status).toBe(400);

      const pageZeroRes = await request(testApp)
        .get("/api/v1/account/bookings?page=0")
        .set("Cookie", userA.cookie);
      expect(pageZeroRes.status).toBe(400);
    });

    it("fetches booking detail by both MSR reference and UUID with receipt and safe card metadata", async () => {
      const { userA, aBookedSooner } = await seedAccountFixtures();

      const byRefRes = await request(testApp)
        .get(`/api/v1/account/bookings/${aBookedSooner.trip.reference}`)
        .set("Cookie", userA.cookie);
      expect(byRefRes.status).toBe(200);
      expect(byRefRes.body.data.booking.id).toBe(aBookedSooner.trip.id);
      expect(byRefRes.body.data.booking.fareCents).toBe(18000);
      expect(byRefRes.body.data.booking.currency).toBe("USD");
      expect(byRefRes.body.data.booking.payment).toMatchObject({
        status: "succeeded",
        paymentStatus: "paid",
        provider: "simulated",
        cardBrand: "visa",
        cardLast4: "4242",
      });
      expect(byRefRes.body.data.receipt.receiptReference).toBe(
        aBookedSooner.receipt.receiptReference,
      );

      const byUuidRes = await request(testApp)
        .get(`/api/v1/account/bookings/${aBookedSooner.trip.id}`)
        .set("Cookie", userA.cookie);
      expect(byUuidRes.status).toBe(200);
      expect(byUuidRes.body.data.booking.reference).toBe(
        aBookedSooner.trip.reference,
      );

      const badParamRes = await request(testApp)
        .get("/api/v1/account/bookings/not-a-valid-ref")
        .set("Cookie", userA.cookie);
      expect(badParamRes.status).toBe(400);
      expect(badParamRes.body.data.code).toBe("VALIDATION_ERROR");

      const byRefSerialized = JSON.stringify(byRefRes.body);
      expect(byRefSerialized).not.toContain("providerReference");
      expect(byRefSerialized).not.toContain("sim_");
      expect(byRefSerialized).not.toContain("sk_test_internal_do_not_leak");
      expect(byRefRes.body.data.receipt.snapshot).toMatchObject({
        tripReference: aBookedSooner.trip.reference,
        receiptReference: aBookedSooner.receipt.receiptReference,
        scope: "personal",
        cardBrand: "visa",
        cardLast4: "4242",
      });
    });

    it("breaks equal bookedAt ties deterministically by reference", async () => {
      const user = await createTestUser({
        emailLocal: "tie-break",
        fullName: "Tie Break User",
      });
      const sharedBookedAt = "2028-05-15T10:00:00.000Z";

      await seedPaidTrip({
        reference: "MSR-20280515-0001",
        receiptReference: "RCP-202805-1001",
        idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}tie-1`,
        scope: "personal",
        userId: user.id,
        status: "booked",
        pickupLocation: "Heliopolis",
        dropoffLocation: "Zamalek",
        scheduledAt: "2028-05-18T10:00:00.000Z",
        bookedAt: sharedBookedAt,
        fareCents: 11000,
        passengerName: user.fullName,
        contactName: user.fullName,
        contactEmail: user.email,
        contactPhone: "+201001110001",
      });

      await seedPaidTrip({
        reference: "MSR-20280515-0002",
        receiptReference: "RCP-202805-1002",
        idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}tie-2`,
        scope: "personal",
        userId: user.id,
        status: "booked",
        pickupLocation: "Maadi",
        dropoffLocation: "New Cairo",
        scheduledAt: "2028-05-19T10:00:00.000Z",
        bookedAt: sharedBookedAt,
        fareCents: 12000,
        passengerName: user.fullName,
        contactName: user.fullName,
        contactEmail: user.email,
        contactPhone: "+201001110001",
      });

      const descRes = await request(testApp)
        .get("/api/v1/account/bookings?sort=bookedAt_desc")
        .set("Cookie", user.cookie);
      expect(descRes.status).toBe(200);
      expect(
        descRes.body.data.bookings.map(
          (b: { reference: string }) => b.reference,
        ),
      ).toEqual(["MSR-20280515-0002", "MSR-20280515-0001"]);

      const ascRes = await request(testApp)
        .get("/api/v1/account/bookings?sort=bookedAt_asc")
        .set("Cookie", user.cookie);
      expect(ascRes.status).toBe(200);
      expect(
        ascRes.body.data.bookings.map(
          (b: { reference: string }) => b.reference,
        ),
      ).toEqual(["MSR-20280515-0001", "MSR-20280515-0002"]);
    });
  });

  describe("Symbols-only search and strict query enforcement", () => {
    it("returns zero rows for symbols-only searches while whitespace-only search stays unfiltered", async () => {
      const { userA } = await seedAccountFixtures();
      const symbolsOnlyQueries = ["-", "---", "!!!", "%", "_", ".", "@"];

      for (const search of symbolsOnlyQueries) {
        const bookingsRes = await request(testApp)
          .get("/api/v1/account/bookings")
          .query({ search })
          .set("Cookie", userA.cookie);
        expect(bookingsRes.status, `bookings search=${search}`).toBe(200);
        expect(bookingsRes.body.data.bookings).toEqual([]);
        expect(bookingsRes.body.data.pagination).toEqual({
          page: 1,
          limit: 10,
          total: 0,
          totalPages: 0,
        });

        const receiptsRes = await request(testApp)
          .get("/api/v1/account/receipts")
          .query({ search })
          .set("Cookie", userA.cookie);
        expect(receiptsRes.status, `receipts search=${search}`).toBe(200);
        expect(receiptsRes.body.data.receipts).toEqual([]);
        expect(receiptsRes.body.data.pagination).toEqual({
          page: 1,
          limit: 10,
          total: 0,
          totalPages: 0,
        });
      }

      const scriptBookingsRes = await request(testApp)
        .get("/api/v1/account/bookings")
        .query({ search: "<script>" })
        .set("Cookie", userA.cookie);
      expect(scriptBookingsRes.status).toBe(200);
      expect(scriptBookingsRes.body.data.bookings).toEqual([]);
      expect(scriptBookingsRes.body.data.pagination.total).toBe(0);

      const scriptReceiptsRes = await request(testApp)
        .get("/api/v1/account/receipts")
        .query({ search: "<script>" })
        .set("Cookie", userA.cookie);
      expect(scriptReceiptsRes.status).toBe(200);
      expect(scriptReceiptsRes.body.data.receipts).toEqual([]);
      expect(scriptReceiptsRes.body.data.pagination.total).toBe(0);

      const whitespaceBookingsRes = await request(testApp)
        .get("/api/v1/account/bookings")
        .query({ search: "   " })
        .set("Cookie", userA.cookie);
      expect(whitespaceBookingsRes.status).toBe(200);
      expect(whitespaceBookingsRes.body.data.bookings).toHaveLength(5);
      expect(whitespaceBookingsRes.body.data.pagination.total).toBe(5);

      const whitespaceReceiptsRes = await request(testApp)
        .get("/api/v1/account/receipts")
        .query({ search: "   " })
        .set("Cookie", userA.cookie);
      expect(whitespaceReceiptsRes.status).toBe(200);
      expect(whitespaceReceiptsRes.body.data.receipts).toHaveLength(5);
      expect(whitespaceReceiptsRes.body.data.pagination.total).toBe(5);
    });

    it("rejects unknown query parameters on account list endpoints with 400 VALIDATION_ERROR", async () => {
      const { userA } = await seedAccountFixtures();

      const bookingsRes = await request(testApp)
        .get(
          "/api/v1/account/bookings?organizationId=00000000-0000-4000-8000-000000000000",
        )
        .set("Cookie", userA.cookie);
      expect(bookingsRes.status).toBe(400);
      expect(bookingsRes.body.data.code).toBe("VALIDATION_ERROR");

      const receiptsRes = await request(testApp)
        .get(
          "/api/v1/account/receipts?userId=00000000-0000-4000-8000-000000000000",
        )
        .set("Cookie", userA.cookie);
      expect(receiptsRes.status).toBe(400);
      expect(receiptsRes.body.data.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("Personal booking cancellation", () => {
    it("cancels a future booked personal trip, preserves paymentStatus paid, and updates list/detail/KPIs", async () => {
      const { userA, aBookedLater } = await seedAccountFixtures();

      const cancelRes = await request(testApp)
        .post(`/api/v1/account/bookings/${aBookedLater.trip.reference}/cancel`)
        .set("Cookie", userA.cookie);

      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.status).toBe("success");
      expect(cancelRes.body.data.booking).toMatchObject({
        id: aBookedLater.trip.id,
        reference: aBookedLater.trip.reference,
        status: "cancelled",
        paymentStatus: "paid",
      });
      expect(cancelRes.body.data.booking.payment).not.toBeNull();

      const persisted = await prisma.trip.findUniqueOrThrow({
        where: { id: aBookedLater.trip.id },
        select: { status: true, paymentStatus: true },
      });
      expect(persisted).toEqual({
        status: "cancelled",
        paymentStatus: "paid",
      });

      const detailRes = await request(testApp)
        .get(`/api/v1/account/bookings/${aBookedLater.trip.id}`)
        .set("Cookie", userA.cookie);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.booking.status).toBe("cancelled");
      expect(detailRes.body.data.booking.paymentStatus).toBe("paid");

      const listRes = await request(testApp)
        .get("/api/v1/account/bookings?status=cancelled")
        .set("Cookie", userA.cookie);
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.pagination.total).toBe(2);
      expect(
        listRes.body.data.bookings.map(
          (booking: { reference: string }) => booking.reference,
        ),
      ).toContain(aBookedLater.trip.reference);

      const overviewRes = await request(testApp)
        .get("/api/v1/account/overview")
        .set("Cookie", userA.cookie);
      expect(overviewRes.status).toBe(200);
      expect(overviewRes.body.data.summary).toEqual({
        totalBookings: 5,
        upcomingBookings: 2,
        completedBookings: 1,
        cancelledBookings: 2,
      });
    });

    it("returns 409 TRIP_ALREADY_CANCELLED on repeat cancellation", async () => {
      const { userA, aBookedLater } = await seedAccountFixtures();
      const path = `/api/v1/account/bookings/${aBookedLater.trip.reference}/cancel`;

      const firstRes = await request(testApp)
        .post(path)
        .set("Cookie", userA.cookie);
      expect(firstRes.status).toBe(200);

      const secondRes = await request(testApp)
        .post(path)
        .set("Cookie", userA.cookie);
      expect(secondRes.status).toBe(409);
      expect(secondRes.body.data.code).toBe("TRIP_ALREADY_CANCELLED");
    });

    it("returns 409 TRIP_NOT_CANCELLABLE for inProgress and completed trips", async () => {
      const { userA, aInProgress, aCompleted } = await seedAccountFixtures();

      for (const trip of [aInProgress.trip, aCompleted.trip]) {
        const res = await request(testApp)
          .post(`/api/v1/account/bookings/${trip.reference}/cancel`)
          .set("Cookie", userA.cookie);
        expect(res.status).toBe(409);
        expect(res.body.data.code).toBe("TRIP_NOT_CANCELLABLE");

        const persisted = await prisma.trip.findUniqueOrThrow({
          where: { id: trip.id },
          select: { status: true, paymentStatus: true },
        });
        expect(persisted).toEqual({
          status: trip.status,
          paymentStatus: "paid",
        });
      }
    });

    it("returns 409 CANCELLATION_WINDOW_CLOSED for a booked trip whose scheduledAt is in the past", async () => {
      const { userA } = await seedAccountFixtures();
      const pastTrip = await seedPaidTrip({
        reference: "MSR-20280509-0001",
        receiptReference: "RCP-202805-0901",
        idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}past-cancel`,
        scope: "personal",
        userId: userA.id,
        status: "booked",
        pickupLocation: "Zamalek",
        dropoffLocation: "New Cairo",
        scheduledAt: "2020-01-01T10:00:00.000Z",
        bookedAt: "2019-12-30T08:00:00.000Z",
        fareCents: 11000,
        passengerName: userA.fullName,
        contactName: userA.fullName,
        contactEmail: userA.email,
        contactPhone: "+201005551111",
      });

      const res = await request(testApp)
        .post(`/api/v1/account/bookings/${pastTrip.trip.reference}/cancel`)
        .set("Cookie", userA.cookie);
      expect(res.status).toBe(409);
      expect(res.body.data.code).toBe("CANCELLATION_WINDOW_CLOSED");

      const persisted = await prisma.trip.findUniqueOrThrow({
        where: { id: pastTrip.trip.id },
        select: { status: true, paymentStatus: true },
      });
      expect(persisted).toEqual({ status: "booked", paymentStatus: "paid" });
    });

    it("returns 404 BOOKING_NOT_FOUND for other-user and corporate trips without mutating them", async () => {
      const { userA, aCorporate, bPersonal } = await seedAccountFixtures();

      const otherUserRes = await request(testApp)
        .post(`/api/v1/account/bookings/${bPersonal.trip.reference}/cancel`)
        .set("Cookie", userA.cookie);
      expect(otherUserRes.status).toBe(404);
      expect(otherUserRes.body.data.code).toBe("BOOKING_NOT_FOUND");
      expect(JSON.stringify(otherUserRes.body)).not.toContain("Garden City");

      const corporateRes = await request(testApp)
        .post(`/api/v1/account/bookings/${aCorporate.trip.reference}/cancel`)
        .set("Cookie", userA.cookie);
      expect(corporateRes.status).toBe(404);
      expect(corporateRes.body.data.code).toBe("BOOKING_NOT_FOUND");

      const missingRes = await request(testApp)
        .post("/api/v1/account/bookings/MSR-20991231-9999/cancel")
        .set("Cookie", userA.cookie);
      expect(missingRes.status).toBe(404);
      expect(missingRes.body.data.code).toBe("BOOKING_NOT_FOUND");

      const [otherPersisted, corporatePersisted] = await Promise.all([
        prisma.trip.findUniqueOrThrow({
          where: { id: bPersonal.trip.id },
          select: { status: true, paymentStatus: true },
        }),
        prisma.trip.findUniqueOrThrow({
          where: { id: aCorporate.trip.id },
          select: { status: true, paymentStatus: true },
        }),
      ]);
      expect(otherPersisted).toEqual({
        status: "booked",
        paymentStatus: "paid",
      });
      expect(corporatePersisted).toEqual({
        status: "booked",
        paymentStatus: "paid",
      });
    });

    it("serializes concurrent double-cancel into one 200 and one 409 TRIP_ALREADY_CANCELLED", async () => {
      const { userA, aBookedLater } = await seedAccountFixtures();
      const path = `/api/v1/account/bookings/${aBookedLater.trip.reference}/cancel`;

      const responses = await Promise.all([
        request(testApp).post(path).set("Cookie", userA.cookie),
        request(testApp).post(path).set("Cookie", userA.cookie),
      ]);

      const statuses = responses.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const winner = responses.find((res) => res.status === 200);
      const loser = responses.find((res) => res.status === 409);
      expect(winner?.body.data.booking.status).toBe("cancelled");
      expect(winner?.body.data.booking.paymentStatus).toBe("paid");
      expect(loser?.body.data.code).toBe("TRIP_ALREADY_CANCELLED");

      const persisted = await prisma.trip.findUniqueOrThrow({
        where: { id: aBookedLater.trip.id },
        select: { status: true, paymentStatus: true },
      });
      expect(persisted).toEqual({ status: "cancelled", paymentStatus: "paid" });
    });
  });

  describe("Individual receipts & cross-user / cross-scope IDOR protection", () => {
    it("lists and fetches own personal receipts by RCP reference and UUID with PCI-safe card info", async () => {
      const { userA, aBookedSooner } = await seedAccountFixtures();

      const listRes = await request(testApp)
        .get("/api/v1/account/receipts?page=1&limit=2")
        .set("Cookie", userA.cookie);

      expect(listRes.status).toBe(200);
      expect(listRes.body.data.pagination).toEqual({
        page: 1,
        limit: 2,
        total: 5,
        totalPages: 3,
      });
      expect(listRes.body.data.receipts[0].receiptReference).toBe(
        aBookedSooner.receipt.receiptReference,
      );
      expect(listRes.body.data.receipts[0].amountCents).toBe(18000);
      expect(listRes.body.data.receipts[0].currency).toBe("USD");
      expect(listRes.body.data.receipts[0].payment).toMatchObject({
        paymentStatus: "paid",
        cardBrand: "visa",
        cardLast4: "4242",
      });
      expect(listRes.body.data.receipts[0].payment).not.toHaveProperty(
        "providerReference",
      );
      expect(listRes.body.data.receipts[0]).not.toHaveProperty("snapshot");
      expect(listRes.body.data.receipts[0].trip).not.toHaveProperty(
        "contactEmail",
      );
      expect(listRes.body.data.receipts[0].trip).not.toHaveProperty(
        "contactPhone",
      );
      const listSerialized = JSON.stringify(listRes.body);
      expect(listSerialized).not.toContain("providerReference");
      expect(listSerialized).not.toContain("sim_");
      expect(listSerialized).not.toContain("sk_test_internal_do_not_leak");

      const byRefRes = await request(testApp)
        .get(
          `/api/v1/account/receipts/${aBookedSooner.receipt.receiptReference}`,
        )
        .set("Cookie", userA.cookie);
      expect(byRefRes.status).toBe(200);
      expect(byRefRes.body.data.receipt.id).toBe(aBookedSooner.receipt.id);
      expect(byRefRes.body.data.receipt.trip.reference).toBe(
        aBookedSooner.trip.reference,
      );
      expect(byRefRes.body.data.receipt.snapshot).toMatchObject({
        tripReference: aBookedSooner.trip.reference,
        receiptReference: aBookedSooner.receipt.receiptReference,
        scope: "personal",
        amountCents: 18000,
        currency: "USD",
        paymentStatus: "paid",
        provider: "simulated",
        cardBrand: "visa",
        cardLast4: "4242",
      });
      const detailSerialized = JSON.stringify(byRefRes.body);
      expect(detailSerialized).not.toContain("providerReference");
      expect(detailSerialized).not.toContain("sim_");
      expect(detailSerialized).not.toContain("sk_test_internal_do_not_leak");

      const byUuidRes = await request(testApp)
        .get(`/api/v1/account/receipts/${aBookedSooner.receipt.id}`)
        .set("Cookie", userA.cookie);
      expect(byUuidRes.status).toBe(200);
      expect(byUuidRes.body.data.receipt.receiptReference).toBe(
        aBookedSooner.receipt.receiptReference,
      );

      const searchRes = await request(testApp)
        .get("/api/v1/account/receipts?search=pyramids")
        .set("Cookie", userA.cookie);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.pagination.total).toBe(1);

      const invalidLimitRes = await request(testApp)
        .get("/api/v1/account/receipts?limit=100")
        .set("Cookie", userA.cookie);
      expect(invalidLimitRes.status).toBe(400);

      const invalidIdRes = await request(testApp)
        .get("/api/v1/account/receipts/invalid-id")
        .set("Cookie", userA.cookie);
      expect(invalidIdRes.status).toBe(400);
    });

    it("denies User A access to User B's personal trips and receipts with 404 (no data leak)", async () => {
      const { userA, bPersonal } = await seedAccountFixtures();

      const targets = [
        `/api/v1/account/bookings/${bPersonal.trip.reference}`,
        `/api/v1/account/bookings/${bPersonal.trip.id}`,
        `/api/v1/account/receipts/${bPersonal.receipt.receiptReference}`,
        `/api/v1/account/receipts/${bPersonal.receipt.id}`,
      ];

      for (const path of targets) {
        const res = await request(testApp)
          .get(path)
          .set("Cookie", userA.cookie);
        expect(res.status).toBe(404);
        expect(res.body.status).toBe("fail");
        expect(JSON.stringify(res.body)).not.toContain(
          bPersonal.trip.reference,
        );
        expect(JSON.stringify(res.body)).not.toContain(
          bPersonal.receipt.receiptReference,
        );
        expect(JSON.stringify(res.body)).not.toContain("Garden City");
      }
    });

    it("enforces personal scope boundary: corporate trips/receipts (even User A's own) return 404 and never appear in lists", async () => {
      const { userA, aCorporate, bCorporate } = await seedAccountFixtures();

      const forbiddenCorporatePaths = [
        `/api/v1/account/bookings/${aCorporate.trip.reference}`,
        `/api/v1/account/bookings/${aCorporate.trip.id}`,
        `/api/v1/account/receipts/${aCorporate.receipt.receiptReference}`,
        `/api/v1/account/receipts/${aCorporate.receipt.id}`,
        `/api/v1/account/bookings/${bCorporate.trip.reference}`,
        `/api/v1/account/receipts/${bCorporate.receipt.receiptReference}`,
      ];

      for (const path of forbiddenCorporatePaths) {
        const res = await request(testApp)
          .get(path)
          .set("Cookie", userA.cookie);
        expect(res.status).toBe(404);
        expect(res.body.status).toBe("fail");
        expect(JSON.stringify(res.body)).not.toContain("Smart Village HQ");
      }

      const bookingsRes = await request(testApp)
        .get("/api/v1/account/bookings?search=Smart%20Village%20HQ")
        .set("Cookie", userA.cookie);
      expect(bookingsRes.status).toBe(200);
      expect(bookingsRes.body.data.pagination.total).toBe(0);

      const receiptsRes = await request(testApp)
        .get("/api/v1/account/receipts?search=RCP-202805-0090")
        .set("Cookie", userA.cookie);
      expect(receiptsRes.status).toBe(200);
      expect(receiptsRes.body.data.pagination.total).toBe(0);
    });
  });
});
