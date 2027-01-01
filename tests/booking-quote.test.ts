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
import { seedCatalog } from "../prisma/seed-catalog.js";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import { computeRouteFactorCents } from "../src/services/pricing.service.js";
import { signAuthToken } from "../src/utils/jwt.js";

const ON_DEMAND_PREMIUM_CENTS = 1500;

const FIXED_NOW = new Date("2028-06-15T08:00:00.000Z");
const SCHEDULED_AT = "2028-06-15T10:00:00.000Z";
const TEST_EMAIL_DOMAIN = "@be003-test.example";
const TEST_SLUG_PREFIX = "be003-test-";
const TEST_TRIP_REF_PREFIX = "MSR-20990101-";

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  booking: {
    now: () => FIXED_NOW,
  },
});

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

const classIdBySlug = new Map<string, string>();
const modelIdBySlug = new Map<string, string>();

async function ensureCanonicalCatalog(): Promise<void> {
  const { classIdBySlug: seededClasses } = await seedCatalog(prisma);
  for (const [slug, id] of seededClasses) {
    classIdBySlug.set(slug, id);
  }
  const models = await prisma.vehicleModel.findMany({
    where: { slug: { in: CANONICAL_MODELS.map((m) => m.slug) } },
    select: { id: true, slug: true },
  });
  for (const model of models) {
    modelIdBySlug.set(model.slug, model.id);
  }
}

async function cleanupTestData(): Promise<void> {
  await prisma.bookingHold.deleteMany({
    where: {
      OR: [
        { contactEmail: { endsWith: TEST_EMAIL_DOMAIN } },
        { vehicleClass: { slug: { startsWith: TEST_SLUG_PREFIX } } },
      ],
    },
  });
  await prisma.trip.deleteMany({
    where: {
      OR: [
        { reference: { startsWith: TEST_TRIP_REF_PREFIX } },
        { contactEmail: { endsWith: TEST_EMAIL_DOMAIN } },
      ],
    },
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

async function createTestHold(overrides: {
  vehicleClassId: string;
  vehicleModelId?: string | null;
  service?: "pointToPoint" | "hourly";
  timing?: "scheduled" | "onDemand";
  hours?: number | null;
  scheduledAt: Date;
  status?: "active" | "consumed" | "expired" | "released";
  expiresAt: Date;
}) {
  return prisma.bookingHold.create({
    data: {
      service: overrides.service ?? "pointToPoint",
      timing: overrides.timing ?? "scheduled",
      pickupLocation: "Cairo International Airport",
      dropoffLocation:
        overrides.service === "hourly" ? null : "Four Seasons Nile Plaza",
      hours: overrides.hours ?? null,
      scheduledAt: overrides.scheduledAt,
      passengersCount: 2,
      luggageCount: 1,
      vehicleClassId: overrides.vehicleClassId,
      vehicleModelId: overrides.vehicleModelId ?? null,
      pricingKind: "customQuote",
      quotedFareCents: 12000,
      currency: "USD",
      contactName: "BE Test Contact",
      contactEmail: `hold${TEST_EMAIL_DOMAIN}`,
      contactPhone: "+201000000001",
      passengerName: "BE Test Passenger",
      isAirportPickup: false,
      status: overrides.status ?? "active",
      expiresAt: overrides.expiresAt,
    },
  });
}

async function createTestTrip(overrides: {
  reference: string;
  userId?: string | null;
  vehicleClassId?: string;
  vehicleModelId?: string | null;
  vehicleClassSlug: string;
  vehicleClassNameSnapshot: string;
  vehicleModelSnapshot?: string | null;
  service?: "pointToPoint" | "hourly";
  timing?: "scheduled" | "onDemand";
  status?: "booked" | "inProgress" | "completed" | "cancelled";
  hours?: number | null;
  scheduledAt: Date;
}) {
  const resolvedClassId =
    overrides.vehicleClassId ?? classIdBySlug.get(overrides.vehicleClassSlug);
  const resolvedModelId =
    overrides.vehicleModelId !== undefined
      ? overrides.vehicleModelId
      : overrides.vehicleModelSnapshot
        ? CANONICAL_MODELS.find(
            (m) =>
              m.classSlug === overrides.vehicleClassSlug &&
              (m.displayName === overrides.vehicleModelSnapshot ||
                m.slug === overrides.vehicleModelSnapshot),
          )?.slug
          ? modelIdBySlug.get(
              CANONICAL_MODELS.find(
                (m) =>
                  m.classSlug === overrides.vehicleClassSlug &&
                  (m.displayName === overrides.vehicleModelSnapshot ||
                    m.slug === overrides.vehicleModelSnapshot),
              )!.slug,
            )
          : null
        : null;

  return prisma.trip.create({
    data: {
      reference: overrides.reference,
      scope: "personal",
      userId: overrides.userId ?? null,
      organizationId: null,
      service: overrides.service ?? "pointToPoint",
      timing: overrides.timing ?? "scheduled",
      status: overrides.status ?? "booked",
      paymentStatus: "paid",
      pickupLocation: "Zamalek",
      dropoffLocation: overrides.service === "hourly" ? null : "New Cairo",
      hours: overrides.hours ?? null,
      scheduledAt: overrides.scheduledAt,
      vehicleClassId: resolvedClassId ?? null,
      vehicleModelId: resolvedModelId ?? null,
      vehicleClassSlug: overrides.vehicleClassSlug,
      vehicleClassNameSnapshot: overrides.vehicleClassNameSnapshot,
      vehicleModelSnapshot: overrides.vehicleModelSnapshot ?? null,
      pricingKind: "customQuote",
      fareCents: 15000,
      currency: "USD",
      contactName: "BE Test Contact",
      contactEmail: `trip${TEST_EMAIL_DOMAIN}`,
      contactPhone: "+201000000002",
      passengerName: "BE Test Passenger",
      isAirportPickup: false,
    },
  });
}

beforeAll(async () => {
  await cleanupTestData();
  await ensureCanonicalCatalog();
});

beforeEach(async () => {
  await cleanupTestData();
});

afterAll(async () => {
  await cleanupTestData();
  await disconnectPrisma();
});

describe("BE-003 Fleet Catalog, Availability & Quote Engine", () => {
  describe("GET /api/v1/booking/fleet-capacity", () => {
    it("returns the active fleet capacity envelope and excludes inactive classes", async () => {
      const activeClass = await prisma.vehicleClass.create({
        data: {
          slug: `${TEST_SLUG_PREFIX}capacity-active`,
          nameEn: "Active Capacity Class",
          nameAr: "فئة سعة نشطة",
          nameFr: "Classe de capacité active",
          maxPassengers: 9,
          maxLuggage: 8,
          baseFareCents: 20000,
          hourlyRateCents: 9000,
          isActive: true,
          sortOrder: 98,
        },
        select: { id: true },
      });
      const inactiveClass = await prisma.vehicleClass.create({
        data: {
          slug: `${TEST_SLUG_PREFIX}capacity-inactive`,
          nameEn: "Inactive Capacity Class",
          nameAr: "فئة سعة غير نشطة",
          nameFr: "Classe de capacité inactive",
          maxPassengers: 100,
          maxLuggage: 100,
          baseFareCents: 30000,
          hourlyRateCents: 12000,
          isActive: false,
          sortOrder: 99,
        },
        select: { id: true },
      });

      try {
        const res = await request(testApp).get(
          "/api/v1/booking/fleet-capacity",
        );

        expect(res.status).toBe(200);
        expect(res.body.status).toBe("success");
        expect(res.headers["cache-control"]).toBe(
          "public, max-age=0, s-maxage=30, stale-while-revalidate=60",
        );
        expect(res.body.data).toMatchObject({
          maxPassengers: 9,
          maxLuggage: 8,
        });

        const capacityClass = res.body.data.classes.find(
          (item: { slug: string }) =>
            item.slug === `${TEST_SLUG_PREFIX}capacity-active`,
        );
        expect(capacityClass).toMatchObject({
          maxPassengers: 9,
          maxLuggage: 8,
        });
        expect(
          res.body.data.classes.some(
            (item: { slug: string }) =>
              item.slug === `${TEST_SLUG_PREFIX}capacity-inactive`,
          ),
        ).toBe(false);
      } finally {
        await prisma.vehicleClass.deleteMany({
          where: { id: { in: [activeClass.id, inactiveClass.id] } },
        });
      }
    });
  });

  describe("POST /api/v1/booking/search", () => {
    it("returns active classes and models with deterministic server-calculated fares for pointToPoint + scheduled", async () => {
      const routeFactor = computeRouteFactorCents("Cairo Airport", "Zamalek");

      const res = await request(testApp).post("/api/v1/booking/search").send({
        service: "pointToPoint",
        timing: "scheduled",
        pickupLocation: "Cairo Airport",
        dropoffLocation: "Zamalek",
        scheduledAt: SCHEDULED_AT,
        passengers: 2,
        luggage: 2,
      });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("success");
      expect(res.body.data).toMatchObject({
        resultStatus: "ready",
        emptyReason: null,
        pricingKind: "customQuote",
        packageId: null,
        currency: "USD",
        service: "pointToPoint",
        timing: "scheduled",
        scheduledAt: SCHEDULED_AT,
        quoteGeneratedAt: FIXED_NOW.toISOString(),
      });

      const classes = res.body.data.classes;
      expect(classes).toHaveLength(3);
      expect(classes[0]).toMatchObject({
        slug: "executive-sedan",
        maxPassengers: 3,
        maxLuggage: 2,
        eligibleForCapacity: true,
        available: true,
        availableUnits: 2,
        fareCents: 8500 + routeFactor,
        currency: "USD",
        pricingKind: "customQuote",
        fareBreakdown: {
          baseCents: 8500,
          routeFactorCents: routeFactor,
          packageSupplementCents: 0,
          onDemandPremiumCents: 0,
          modelDeltaCents: 0,
          totalCents: 8500 + routeFactor,
        },
      });
      expect(classes[0].models).toHaveLength(2);
      expect(classes[0].models[0]).toMatchObject({
        slug: "bmw-5-series",
        priceDeltaCents: 1000,
        fareCents: 8500 + routeFactor + 1000,
        available: true,
      });
      expect(classes[0].models[1]).toMatchObject({
        slug: "mercedes-e-class",
        priceDeltaCents: 1500,
        fareCents: 8500 + routeFactor + 1500,
        available: true,
      });
    });

    it("rejects identical point-to-point pickup and dropoff locations with a field error", async () => {
      const res = await request(testApp).post("/api/v1/booking/search").send({
        service: "pointToPoint",
        timing: "scheduled",
        pickupLocation: "Cairo Airport",
        dropoffLocation: "  cairo   airport ",
        scheduledAt: SCHEDULED_AT,
        passengers: 2,
        luggage: 1,
      });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe("fail");
      expect(res.body.data.code).toBe("VALIDATION_ERROR");
      expect(res.body.data.fields.dropoffLocation).toContain(
        "Pickup and dropoff locations must be different",
      );
    });

    it("enforces class-only mode for pointToPoint + onDemand and defaults scheduledAt to server UTC now", async () => {
      const routeFactor = computeRouteFactorCents("Maadi", "Smart Village");

      const res = await request(testApp).post("/api/v1/booking/search").send({
        service: "pointToPoint",
        timing: "onDemand",
        pickupLocation: "Maadi",
        dropoffLocation: "Smart Village",
        passengers: 1,
        luggage: 0,
      });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("success");
      expect(res.body.data.timing).toBe("onDemand");
      expect(res.body.data.scheduledAt).toBe(FIXED_NOW.toISOString());

      const classes = res.body.data.classes;
      expect(classes).toHaveLength(3);
      for (const item of classes) {
        expect(item.models).toEqual([]);
      }
      expect(classes[0].fareCents).toBe(
        8500 + routeFactor + ON_DEMAND_PREMIUM_CENTS,
      );
      expect(classes[0].fareBreakdown.onDemandPremiumCents).toBe(
        ON_DEMAND_PREMIUM_CENTS,
      );
    });

    it("scales hourly quotes linearly with hours for scheduled and onDemand bookings", async () => {
      const res2h = await request(testApp).post("/api/v1/booking/search").send({
        service: "hourly",
        timing: "scheduled",
        pickupLocation: "New Cairo",
        dropoffLocation: null,
        hours: 2,
        scheduledAt: SCHEDULED_AT,
        passengers: 2,
        luggage: 1,
      });
      const res4h = await request(testApp).post("/api/v1/booking/search").send({
        service: "hourly",
        timing: "onDemand",
        pickupLocation: "New Cairo",
        hours: 4,
        passengers: 2,
        luggage: 1,
      });

      expect(res2h.status).toBe(200);
      expect(res4h.status).toBe(200);
      expect(res2h.body.data.classes[0].fareCents).toBe(4500 * 2);
      expect(res2h.body.data.classes[0].models[0].fareCents).toBe(
        4500 * 2 + 1000,
      );
      expect(res4h.body.data.classes[0].fareCents).toBe(
        4500 * 4 + ON_DEMAND_PREMIUM_CENTS,
      );
      expect(res4h.body.data.classes[0].models).toEqual([]);
    });

    it("rejects missing, zero, negative, and non-integer hours on hourly search with 400 JSend fail", async () => {
      for (const invalidHours of [undefined, null, 0, -2, 1.5]) {
        const res = await request(testApp).post("/api/v1/booking/search").send({
          service: "hourly",
          timing: "scheduled",
          pickupLocation: "New Cairo",
          hours: invalidHours,
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
        });
        expect(res.status).toBe(400);
        expect(res.body.status).toBe("fail");
        expect(res.body.data.code).toBe("VALIDATION_ERROR");
        expect(res.body.data.fields.hours).toBeDefined();
      }
    });

    it("returns exact fixed package fares for pointToPoint and rejects packageId on hourly", async () => {
      const packageRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Downtown Cairo",
          dropoffLocation: "Giza Pyramids",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          packageId: "pyramids",
        });

      expect(packageRes.status).toBe(200);
      expect(packageRes.body.data.pricingKind).toBe("fixedPackage");
      expect(packageRes.body.data.packageId).toBe("pyramids");
      expect(packageRes.body.data.classes[0].fareCents).toBe(12000);
      expect(packageRes.body.data.classes[1].fareCents).toBe(17500);
      expect(packageRes.body.data.classes[2].fareCents).toBe(19000);

      const hourlyPackageRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "hourly",
          timing: "scheduled",
          pickupLocation: "Downtown Cairo",
          hours: 3,
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          packageId: "pyramids",
        });

      expect(hourlyPackageRes.status).toBe(400);
      expect(hourlyPackageRes.body.status).toBe("fail");
      expect(hourlyPackageRes.body.data.code).toBe("VALIDATION_ERROR");
      expect(hourlyPackageRes.body.data.fields.packageId).toBeDefined();
    });

    it("reflects live DB package price changes in search/revalidate and rejects missing or inactive packages", async () => {
      const original = await prisma.mobilityPackage.findUniqueOrThrow({
        where: { slug: "ramses" },
      });
      try {
        await prisma.mobilityPackage.update({
          where: { slug: "ramses" },
          data: { baseFareCents: 9700 },
        });
        const searchRes = await request(testApp)
          .post("/api/v1/booking/search")
          .send({
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Ramses Hotel",
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: 1,
            packageId: "ramses",
          });
        expect(searchRes.status).toBe(200);
        expect(searchRes.body.data.classes[0].fareCents).toBe(9700);
        expect(searchRes.body.data.classes[1].fareCents).toBe(9700 + 5500);

        const revalidateRes = await request(testApp)
          .post("/api/v1/booking/revalidate")
          .send({
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Ramses Hotel",
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: 1,
            packageId: "ramses",
            vehicleClassId: "executive-sedan",
            expectedFareCents: 8500,
          });
        expect(revalidateRes.status).toBe(200);
        expect(revalidateRes.body.data.revalidationStatus).toBe("priceChanged");
        expect(revalidateRes.body.data.fareCents).toBe(9700);
        expect(revalidateRes.body.data.fareDeltaCents).toBe(1200);

        await prisma.mobilityPackage.update({
          where: { slug: "ramses" },
          data: { isActive: false },
        });
        const inactiveRes = await request(testApp)
          .post("/api/v1/booking/search")
          .send({
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Ramses Hotel",
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: 1,
            packageId: "ramses",
          });
        expect(inactiveRes.status).toBe(409);
        expect(inactiveRes.body.data.code).toBe("PACKAGE_INACTIVE");

        const missingRes = await request(testApp)
          .post("/api/v1/booking/search")
          .send({
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Unknown Route",
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: 1,
            packageId: "does-not-exist",
          });
        expect(missingRes.status).toBe(404);
        expect(missingRes.body.data.code).toBe("PACKAGE_NOT_FOUND");
      } finally {
        await prisma.mobilityPackage.update({
          where: { slug: "ramses" },
          data: {
            baseFareCents: original.baseFareCents,
            isActive: original.isActive,
          },
        });
      }
    });

    it("returns all active classes with accurate eligibleForCapacity flags, luggage-only overflow, and capacity emptyReason", async () => {
      const suvOnlyRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Heliopolis",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });

      expect(suvOnlyRes.status).toBe(200);
      expect(suvOnlyRes.body.data.resultStatus).toBe("ready");
      expect(suvOnlyRes.body.data.emptyReason).toBeNull();
      expect(suvOnlyRes.body.data.classes).toHaveLength(3);
      expect(
        suvOnlyRes.body.data.classes.map((item: { slug: string }) => item.slug),
      ).toEqual(["executive-sedan", "luxury-sedan", "executive-suv"]);
      expect(suvOnlyRes.body.data.classes[0]).toMatchObject({
        slug: "executive-sedan",
        maxPassengers: 3,
        maxLuggage: 2,
        eligibleForCapacity: false,
        available: false,
        availableUnits: 0,
      });
      expect(
        suvOnlyRes.body.data.classes[0].models.every(
          (model: { available: boolean }) => !model.available,
        ),
      ).toBe(true);
      expect(suvOnlyRes.body.data.classes[1]).toMatchObject({
        slug: "luxury-sedan",
        maxPassengers: 3,
        maxLuggage: 3,
        eligibleForCapacity: false,
        available: false,
        availableUnits: 0,
      });
      expect(
        suvOnlyRes.body.data.classes[1].models.every(
          (model: { available: boolean }) => !model.available,
        ),
      ).toBe(true);
      expect(suvOnlyRes.body.data.classes[2]).toMatchObject({
        slug: "executive-suv",
        maxPassengers: 6,
        maxLuggage: 5,
        eligibleForCapacity: true,
        available: true,
        availableUnits: 2,
      });

      const luggageOverflowRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Heliopolis",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 4,
        });

      expect(luggageOverflowRes.status).toBe(200);
      expect(luggageOverflowRes.body.data.resultStatus).toBe("ready");
      expect(luggageOverflowRes.body.data.emptyReason).toBeNull();
      expect(luggageOverflowRes.body.data.classes).toHaveLength(3);
      expect(luggageOverflowRes.body.data.classes[0]).toMatchObject({
        slug: "executive-sedan",
        eligibleForCapacity: false,
        available: false,
        availableUnits: 0,
      });
      expect(luggageOverflowRes.body.data.classes[1]).toMatchObject({
        slug: "luxury-sedan",
        eligibleForCapacity: false,
        available: false,
        availableUnits: 0,
      });
      expect(luggageOverflowRes.body.data.classes[2]).toMatchObject({
        slug: "executive-suv",
        eligibleForCapacity: true,
        available: true,
        availableUnits: 2,
      });

      const noneRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Heliopolis",
          scheduledAt: SCHEDULED_AT,
          passengers: 9,
          luggage: 2,
        });

      expect(noneRes.status).toBe(200);
      expect(noneRes.body.data.resultStatus).toBe("empty");
      expect(noneRes.body.data.emptyReason).toBe("capacity");
      expect(noneRes.body.data.classes).toHaveLength(3);
      for (const item of noneRes.body.data.classes) {
        expect(item.eligibleForCapacity).toBe(false);
        expect(item.available).toBe(false);
        expect(item.availableUnits).toBe(0);
        expect(
          item.models.every(
            (model: { available: boolean }) => !model.available,
          ),
        ).toBe(true);
      }
    });

    it("excludes inactive vehicle classes and unavailable catalog models from search results", async () => {
      const inactiveClass = await prisma.vehicleClass.create({
        data: {
          slug: `${TEST_SLUG_PREFIX}inactive-class`,
          nameEn: "Inactive Class",
          nameAr: "فئة غير نشطة",
          nameFr: "Catégorie inactive",
          maxPassengers: 4,
          maxLuggage: 3,
          baseFareCents: 10000,
          hourlyRateCents: 5000,
          isActive: false,
          sortOrder: 99,
        },
      });
      const activeClass = await prisma.vehicleClass.create({
        data: {
          slug: `${TEST_SLUG_PREFIX}active-class`,
          nameEn: "Test Active Class",
          nameAr: "فئة نشطة",
          nameFr: "Catégorie active",
          maxPassengers: 10,
          maxLuggage: 10,
          baseFareCents: 20000,
          hourlyRateCents: 9000,
          isActive: true,
          sortOrder: 100,
        },
      });
      await prisma.vehicleModel.createMany({
        data: [
          {
            vehicleClassId: activeClass.id,
            slug: `${TEST_SLUG_PREFIX}available-model`,
            displayName: "Available Test Van",
            priceDeltaCents: 1000,
            isAvailable: true,
          },
          {
            vehicleClassId: activeClass.id,
            slug: `${TEST_SLUG_PREFIX}unavailable-model`,
            displayName: "Unavailable Test Van",
            priceDeltaCents: 500,
            isAvailable: false,
          },
        ],
      });

      const res = await request(testApp).post("/api/v1/booking/search").send({
        service: "pointToPoint",
        timing: "scheduled",
        pickupLocation: "Cairo Airport",
        dropoffLocation: "Zamalek",
        scheduledAt: SCHEDULED_AT,
        passengers: 2,
        luggage: 1,
      });

      expect(res.status).toBe(200);
      const slugs = res.body.data.classes.map(
        (item: { slug: string }) => item.slug,
      );
      expect(slugs).not.toContain(inactiveClass.slug);
      const testClass = res.body.data.classes.find(
        (item: { slug: string }) => item.slug === activeClass.slug,
      );
      expect(testClass).toBeDefined();
      expect(testClass.availableUnits).toBe(1);
      expect(testClass.models).toHaveLength(1);
      expect(testClass.models[0].slug).toBe(
        `${TEST_SLUG_PREFIX}available-model`,
      );
    });

    it("detects overlapping active holds and trips while ignoring expired/released/consumed holds and completed/cancelled trips", async () => {
      const suvId = classIdBySlug.get("executive-suv")!;
      const vClassId = modelIdBySlug.get("mercedes-v-class")!;
      const escaladeId = modelIdBySlug.get("cadillac-escalade")!;

      // Non-blocking records overlapping the exact requested window
      await createTestHold({
        vehicleClassId: suvId,
        vehicleModelId: vClassId,
        scheduledAt: new Date("2028-06-15T10:00:00.000Z"),
        status: "active",
        expiresAt: new Date(FIXED_NOW.getTime() - 1000), // expired by clock
      });
      await createTestHold({
        vehicleClassId: suvId,
        vehicleModelId: vClassId,
        scheduledAt: new Date("2028-06-15T10:00:00.000Z"),
        status: "released",
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });
      await createTestHold({
        vehicleClassId: suvId,
        vehicleModelId: escaladeId,
        scheduledAt: new Date("2028-06-15T10:00:00.000Z"),
        status: "consumed",
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });
      await createTestTrip({
        reference: `${TEST_TRIP_REF_PREFIX}0001`,
        vehicleClassSlug: "executive-suv",
        vehicleClassNameSnapshot: "Executive SUV",
        vehicleModelSnapshot: "Mercedes-Benz V-Class",
        status: "completed",
        scheduledAt: new Date("2028-06-15T10:00:00.000Z"),
      });
      await createTestTrip({
        reference: `${TEST_TRIP_REF_PREFIX}0002`,
        vehicleClassSlug: "executive-suv",
        vehicleClassNameSnapshot: "Executive SUV",
        vehicleModelSnapshot: "Cadillac Escalade",
        status: "cancelled",
        scheduledAt: new Date("2028-06-15T10:00:00.000Z"),
      });
      // Non-overlapping active hold starting right when requested 2h window ends (12:00)
      await createTestHold({
        vehicleClassId: suvId,
        vehicleModelId: vClassId,
        scheduledAt: new Date("2028-06-15T12:00:00.000Z"),
        status: "active",
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });

      const baselineRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });

      expect(baselineRes.status).toBe(200);
      expect(baselineRes.body.data.resultStatus).toBe("ready");
      const baselineSuv = baselineRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(baselineSuv).toMatchObject({
        eligibleForCapacity: true,
        available: true,
        availableUnits: 2,
      });

      // Now add 1 active non-expired overlapping hold on V-Class
      await createTestHold({
        vehicleClassId: suvId,
        vehicleModelId: vClassId,
        scheduledAt: new Date("2028-06-15T11:00:00.000Z"),
        status: "active",
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });

      const partialRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });

      expect(partialRes.status).toBe(200);
      expect(partialRes.body.data.resultStatus).toBe("ready");
      const partialSuv = partialRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(partialSuv).toMatchObject({
        eligibleForCapacity: true,
        available: true,
        availableUnits: 1,
      });
      const vClassModel = partialSuv.models.find(
        (m: { slug: string }) => m.slug === "mercedes-v-class",
      );
      const escaladeModel = partialSuv.models.find(
        (m: { slug: string }) => m.slug === "cadillac-escalade",
      );
      expect(vClassModel.available).toBe(false);
      expect(escaladeModel.available).toBe(true);

      // Now occupy the remaining unit with an overlapping inProgress hourly trip
      await createTestTrip({
        reference: `${TEST_TRIP_REF_PREFIX}0003`,
        vehicleClassSlug: "executive-suv",
        vehicleClassNameSnapshot: "Executive SUV",
        vehicleModelSnapshot: "Cadillac Escalade",
        service: "hourly",
        hours: 4,
        status: "inProgress",
        scheduledAt: new Date("2028-06-15T07:00:00.000Z"), // covers 07:00..11:00 -> overlaps 10:00..12:00
      });

      const exhaustedRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });

      expect(exhaustedRes.status).toBe(200);
      expect(exhaustedRes.body.data.resultStatus).toBe("empty");
      expect(exhaustedRes.body.data.emptyReason).toBe("availability");
      expect(exhaustedRes.body.data.classes).toHaveLength(3);
      const exhaustedSedan = exhaustedRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-sedan",
      );
      const exhaustedSuv = exhaustedRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(exhaustedSedan).toMatchObject({
        eligibleForCapacity: false,
        available: false,
        availableUnits: 0,
      });
      expect(exhaustedSuv).toMatchObject({
        eligibleForCapacity: true,
        available: false,
        availableUnits: 0,
      });
    });

    it("releases fleet availability after cancelling a booked personal trip via the account endpoint", async () => {
      const user = await prisma.user.create({
        data: {
          email: `cancel-owner${TEST_EMAIL_DOMAIN}`,
          fullName: "Cancel Owner",
          phone: "+201000000003",
          emailVerifiedAt: new Date("2028-06-01T08:00:00.000Z"),
        },
        select: { id: true },
      });

      const trip = await createTestTrip({
        reference: `${TEST_TRIP_REF_PREFIX}0100`,
        userId: user.id,
        vehicleClassSlug: "executive-suv",
        vehicleClassNameSnapshot: "Executive SUV",
        vehicleModelSnapshot: "Mercedes-Benz V-Class",
        status: "booked",
        scheduledAt: new Date("2028-06-15T10:00:00.000Z"),
      });

      const searchPayload = {
        service: "pointToPoint",
        timing: "scheduled",
        pickupLocation: "Cairo Airport",
        dropoffLocation: "Zamalek",
        scheduledAt: SCHEDULED_AT,
        passengers: 5,
        luggage: 4,
      };

      const beforeRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send(searchPayload);
      expect(beforeRes.status).toBe(200);
      const beforeSuv = beforeRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(beforeSuv.availableUnits).toBe(1);

      const token = signAuthToken(
        { sub: user.id, tokenVersion: 0 },
        { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN },
      );
      const cancelRes = await request(testApp)
        .post(`/api/v1/account/bookings/${trip.reference}/cancel`)
        .set("Cookie", `${env.COOKIE_NAME}=${token}`);
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.data.booking.status).toBe("cancelled");
      expect(cancelRes.body.data.booking.paymentStatus).toBe("paid");

      const afterRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send(searchPayload);
      expect(afterRes.status).toBe(200);
      const afterSuv = afterRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(afterSuv.availableUnits).toBe(2);
      expect(
        afterSuv.models.every(
          (model: { available: boolean }) => model.available,
        ),
      ).toBe(true);
    });
  });

  describe("POST /api/v1/booking/revalidate", () => {
    it("revalidates valid class (UUID and slug) and scheduled model selections without creating any hold", async () => {
      const sedanId = classIdBySlug.get("executive-sedan")!;
      const eClassId = modelIdBySlug.get("mercedes-e-class")!;
      const routeFactor = computeRouteFactorCents("Cairo Airport", "Zamalek");
      const expectedClassFare = 8500 + routeFactor;
      const expectedModelFare = expectedClassFare + 1500;

      const bySlugRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          vehicleClassId: "executive-sedan",
          expectedFareCents: expectedClassFare,
        });

      expect(bySlugRes.status).toBe(200);
      expect(bySlugRes.body.status).toBe("success");
      expect(bySlugRes.body.data).toMatchObject({
        revalidationStatus: "valid",
        available: true,
        priceChanged: false,
        previousFareCents: expectedClassFare,
        fareDeltaCents: 0,
        fareCents: expectedClassFare,
        currency: "USD",
        pricingKind: "customQuote",
        vehicleModel: null,
      });

      const byUuidWithModelRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          vehicleClassId: sedanId,
          vehicleModelId: eClassId,
          expectedFareCents: expectedModelFare,
        });

      expect(byUuidWithModelRes.status).toBe(200);
      expect(byUuidWithModelRes.body.data).toMatchObject({
        revalidationStatus: "valid",
        available: true,
        priceChanged: false,
        fareCents: expectedModelFare,
        vehicleModel: {
          id: eClassId,
          slug: "mercedes-e-class",
          displayName: "Mercedes-Benz E-Class",
          priceDeltaCents: 1500,
        },
      });

      const holdsCount = await prisma.bookingHold.count({
        where: { contactEmail: { endsWith: TEST_EMAIL_DOMAIN } },
      });
      expect(holdsCount).toBe(0);
    });

    it("rejects vehicleModelId when timing is onDemand with 422 MODEL_NOT_ALLOWED_FOR_ON_DEMAND", async () => {
      const res = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "onDemand",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          passengers: 2,
          luggage: 1,
          vehicleClassId: "executive-sedan",
          vehicleModelId: "mercedes-e-class",
        });

      expect(res.status).toBe(422);
      expect(res.body.status).toBe("fail");
      expect(res.body.data.code).toBe("MODEL_NOT_ALLOWED_FOR_ON_DEMAND");
      expect(res.body.data.fields.vehicleModelId).toBeDefined();
    });

    it("detects stale or tampered expectedFareCents and always returns the authoritative server fare", async () => {
      const routeFactor = computeRouteFactorCents("Cairo Airport", "Zamalek");
      const authoritativeFare = 8500 + routeFactor;

      const tamperedRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          vehicleClassId: "executive-sedan",
          expectedFareCents: 1,
        });

      expect(tamperedRes.status).toBe(200);
      expect(tamperedRes.body.data).toMatchObject({
        revalidationStatus: "priceChanged",
        available: true,
        priceChanged: true,
        previousFareCents: 1,
        fareCents: authoritativeFare,
        fareDeltaCents: authoritativeFare - 1,
      });

      const higherStaleRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          vehicleClassId: "executive-sedan",
          expectedFareCents: authoritativeFare + 2500,
        });

      expect(higherStaleRes.status).toBe(200);
      expect(higherStaleRes.body.data).toMatchObject({
        revalidationStatus: "priceChanged",
        priceChanged: true,
        previousFareCents: authoritativeFare + 2500,
        fareCents: authoritativeFare,
        fareDeltaCents: -2500,
      });
    });

    it("rejects missing, mismatched, inactive, unavailable, over-capacity, and conflicted selections cleanly", async () => {
      const inactiveClass = await prisma.vehicleClass.create({
        data: {
          slug: `${TEST_SLUG_PREFIX}reval-inactive`,
          nameEn: "Inactive Reval Class",
          nameAr: "فئة غير نشطة",
          nameFr: "Catégorie inactive",
          maxPassengers: 4,
          maxLuggage: 3,
          baseFareCents: 10000,
          hourlyRateCents: 5000,
          isActive: false,
        },
      });
      const unavailableModel = await prisma.vehicleModel.create({
        data: {
          vehicleClassId: classIdBySlug.get("executive-sedan")!,
          slug: `${TEST_SLUG_PREFIX}reval-unavail-model`,
          displayName: "Unavailable Sedan",
          priceDeltaCents: 500,
          isAvailable: false,
        },
      });

      const basePayload = {
        service: "pointToPoint" as const,
        timing: "scheduled" as const,
        pickupLocation: "Cairo Airport",
        dropoffLocation: "Zamalek",
        scheduledAt: SCHEDULED_AT,
        passengers: 2,
        luggage: 1,
      };

      const missingClass = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({ ...basePayload, vehicleClassId: "does-not-exist" });
      expect(missingClass.status).toBe(404);
      expect(missingClass.body.data.code).toBe("VEHICLE_CLASS_NOT_FOUND");

      const inactiveClassRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({ ...basePayload, vehicleClassId: inactiveClass.slug });
      expect(inactiveClassRes.status).toBe(409);
      expect(inactiveClassRes.body.data.code).toBe("VEHICLE_CLASS_INACTIVE");

      const missingModel = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          ...basePayload,
          vehicleClassId: "executive-sedan",
          vehicleModelId: "nonexistent-model",
        });
      expect(missingModel.status).toBe(404);
      expect(missingModel.body.data.code).toBe("VEHICLE_MODEL_NOT_FOUND");

      const mismatchModel = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          ...basePayload,
          vehicleClassId: "executive-sedan",
          vehicleModelId: "mercedes-s-class",
        });
      expect(mismatchModel.status).toBe(422);
      expect(mismatchModel.body.data.code).toBe("VEHICLE_MODEL_CLASS_MISMATCH");

      const unavailableModelRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          ...basePayload,
          vehicleClassId: "executive-sedan",
          vehicleModelId: unavailableModel.id,
        });
      expect(unavailableModelRes.status).toBe(409);
      expect(unavailableModelRes.body.data.code).toBe(
        "VEHICLE_MODEL_UNAVAILABLE",
      );

      const overCapacity = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          ...basePayload,
          passengers: 5,
          luggage: 1,
          vehicleClassId: "executive-sedan",
        });
      expect(overCapacity.status).toBe(422);
      expect(overCapacity.body.data.code).toBe("CAPACITY_EXCEEDED");
      expect(overCapacity.body.data.fields.passengers).toEqual([
        "Selected vehicle class allows at most 3 passengers",
      ]);
      expect(overCapacity.body.data.fields.luggage).toBeUndefined();

      const luggageOverCapacity = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          ...basePayload,
          passengers: 2,
          luggage: 3,
          vehicleClassId: "executive-sedan",
        });
      expect(luggageOverCapacity.status).toBe(422);
      expect(luggageOverCapacity.body.data.code).toBe("CAPACITY_EXCEEDED");
      expect(luggageOverCapacity.body.data.fields.luggage).toEqual([
        "Selected vehicle class allows at most 2 bags",
      ]);
      expect(luggageOverCapacity.body.data.fields.passengers).toBeUndefined();

      // Active conflicting hold blocks the specific model
      await createTestHold({
        vehicleClassId: classIdBySlug.get("executive-sedan")!,
        vehicleModelId: modelIdBySlug.get("mercedes-e-class")!,
        scheduledAt: new Date(SCHEDULED_AT),
        status: "active",
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });

      const conflictRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          ...basePayload,
          vehicleClassId: "executive-sedan",
          vehicleModelId: "mercedes-e-class",
        });
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body.data.code).toBe("VEHICLE_UNAVAILABLE");
    });
  });

  describe("Validation & Mass Assignment hardening", () => {
    it("returns 400 JSend fail with field errors for invalid payloads", async () => {
      const invalidCases: Array<{
        payload: Record<string, unknown>;
        expectedField: string;
      }> = [
        {
          payload: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: 1,
          },
          expectedField: "dropoffLocation",
        },
        {
          payload: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Zamalek",
            hours: 3,
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: 1,
          },
          expectedField: "hours",
        },
        {
          payload: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Zamalek",
            passengers: 2,
            luggage: 1,
          },
          expectedField: "scheduledAt",
        },
        {
          payload: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Zamalek",
            scheduledAt: "2028-06-15T10:00:00", // missing timezone offset
            passengers: 2,
            luggage: 1,
          },
          expectedField: "scheduledAt",
        },
        {
          payload: {
            service: "invalidService",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Zamalek",
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: 1,
          },
          expectedField: "service",
        },
        {
          payload: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Zamalek",
            scheduledAt: SCHEDULED_AT,
            passengers: 0,
            luggage: 1,
          },
          expectedField: "passengers",
        },
        {
          payload: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Zamalek",
            scheduledAt: SCHEDULED_AT,
            passengers: 2,
            luggage: -1,
          },
          expectedField: "luggage",
        },
      ];

      for (const testCase of invalidCases) {
        const res = await request(testApp)
          .post("/api/v1/booking/search")
          .send(testCase.payload);
        expect(res.status).toBe(400);
        expect(res.body.status).toBe("fail");
        expect(res.body.data.code).toBe("VALIDATION_ERROR");
        expect(res.body.data.fields[testCase.expectedField]).toBeDefined();
      }
    });

    it("strips unexpected extra fields and ignores client-supplied pricing/currency/status overrides", async () => {
      const routeFactor = computeRouteFactorCents("Cairo Airport", "Zamalek");
      const authoritativeFare = 8500 + routeFactor;

      const searchRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          fareCents: 1,
          quotedFareCents: 1,
          currency: "EUR",
          isAdmin: true,
          status: "paid",
        });

      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.currency).toBe("USD");
      expect(searchRes.body.data.classes[0].fareCents).toBe(authoritativeFare);
      expect(searchRes.body.data.isAdmin).toBeUndefined();

      const revalRes = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
          vehicleClassId: "executive-sedan",
          fareCents: 1,
          quotedFareCents: 1,
          currency: "EUR",
          isAdmin: true,
          status: "paid",
        });

      expect(revalRes.status).toBe(200);
      expect(revalRes.body.data.currency).toBe("USD");
      expect(revalRes.body.data.fareCents).toBe(authoritativeFare);
      expect(revalRes.body.data.priceChanged).toBe(false);
    });
  });

  describe("BE-003 Availability Hardening & Regression Cases", () => {
    it("handles class-level holds (vehicleModelId = null) accurately in a two-model class", async () => {
      const suvId = classIdBySlug.get("executive-suv")!;

      // 1 class-level hold reduces availableUnits from 2 -> 1 while keeping both models selectable individually.
      await createTestHold({
        vehicleClassId: suvId,
        vehicleModelId: null,
        scheduledAt: new Date(SCHEDULED_AT),
        status: "active",
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });

      const afterOneRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });

      expect(afterOneRes.status).toBe(200);
      const afterOneSuv = afterOneRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(afterOneSuv).toMatchObject({
        eligibleForCapacity: true,
        available: true,
        availableUnits: 1,
      });
      expect(
        afterOneSuv.models.every(
          (model: { available: boolean }) => model.available,
        ),
      ).toBe(true);

      // A 2nd class-level hold exhausts the 2-model class completely.
      await createTestHold({
        vehicleClassId: suvId,
        vehicleModelId: null,
        scheduledAt: new Date(SCHEDULED_AT),
        status: "active",
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });

      const afterTwoRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });

      expect(afterTwoRes.status).toBe(200);
      expect(afterTwoRes.body.data.resultStatus).toBe("empty");
      expect(afterTwoRes.body.data.emptyReason).toBe("availability");
      const afterTwoSuv = afterTwoRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(afterTwoSuv).toMatchObject({
        eligibleForCapacity: true,
        available: false,
        availableUnits: 0,
      });
      expect(
        afterTwoSuv.models.every(
          (model: { available: boolean }) => !model.available,
        ),
      ).toBe(true);

      const revalExhausted = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
          vehicleClassId: suvId,
          vehicleModelId: modelIdBySlug.get("mercedes-v-class"),
        });
      expect(revalExhausted.status).toBe(409);
      expect(revalExhausted.body.data.code).toBe("VEHICLE_UNAVAILABLE");
    });

    it("continues blocking availability via stable catalog IDs even after renaming class slug and model displayName", async () => {
      const renameClass = await prisma.vehicleClass.create({
        data: {
          slug: `${TEST_SLUG_PREFIX}rename-old`,
          nameEn: "Rename Test Class",
          nameAr: "فئة إعادة تسمية",
          nameFr: "Classe renommée",
          maxPassengers: 8,
          maxLuggage: 8,
          baseFareCents: 21000,
          hourlyRateCents: 9500,
          isActive: true,
          sortOrder: 95,
        },
      });
      const [modelA, modelB] = await Promise.all([
        prisma.vehicleModel.create({
          data: {
            vehicleClassId: renameClass.id,
            slug: `${TEST_SLUG_PREFIX}rename-model-a`,
            displayName: "Original Model Alpha",
            priceDeltaCents: 1000,
            isAvailable: true,
          },
        }),
        prisma.vehicleModel.create({
          data: {
            vehicleClassId: renameClass.id,
            slug: `${TEST_SLUG_PREFIX}rename-model-b`,
            displayName: "Original Model Beta",
            priceDeltaCents: 1200,
            isAvailable: true,
          },
        }),
      ]);

      await createTestTrip({
        reference: `${TEST_TRIP_REF_PREFIX}0099`,
        vehicleClassId: renameClass.id,
        vehicleModelId: modelA.id,
        vehicleClassSlug: renameClass.slug,
        vehicleClassNameSnapshot: renameClass.nameEn,
        vehicleModelSnapshot: modelA.displayName,
        status: "booked",
        scheduledAt: new Date(SCHEDULED_AT),
      });

      // Rename BOTH vehicleClass.slug and vehicleModel.displayName after trip creation.
      const renamedSlug = `${TEST_SLUG_PREFIX}rename-new`;
      await prisma.vehicleClass.update({
        where: { id: renameClass.id },
        data: { slug: renamedSlug },
      });
      await prisma.vehicleModel.update({
        where: { id: modelA.id },
        data: { displayName: "Renamed Model Alpha 2028" },
      });

      const searchRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 7,
          luggage: 6,
        });

      expect(searchRes.status).toBe(200);
      const foundClass = searchRes.body.data.classes.find(
        (item: { id: string }) => item.id === renameClass.id,
      );
      expect(foundClass).toBeDefined();
      expect(foundClass.slug).toBe(renamedSlug);
      expect(foundClass.available).toBe(true);
      expect(foundClass.availableUnits).toBe(1);
      const foundModelA = foundClass.models.find(
        (m: { id: string }) => m.id === modelA.id,
      );
      const foundModelB = foundClass.models.find(
        (m: { id: string }) => m.id === modelB.id,
      );
      expect(foundModelA.available).toBe(false);
      expect(foundModelB.available).toBe(true);

      const revalBlockedModel = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 7,
          luggage: 6,
          vehicleClassId: renameClass.id,
          vehicleModelId: modelA.id,
        });
      expect(revalBlockedModel.status).toBe(409);
      expect(revalBlockedModel.body.data.code).toBe("VEHICLE_UNAVAILABLE");
    });

    it("enforces exact 72-hour hourly lookback boundary (T-71h blocks, T-72h does not block)", async () => {
      const suvId = classIdBySlug.get("executive-suv")!;
      const vClassId = modelIdBySlug.get("mercedes-v-class")!;
      const targetStartMs = Date.parse(SCHEDULED_AT);

      // 72h trip starting at T - 72h ends exactly at T -> half-open [start, end) does NOT overlap.
      await createTestTrip({
        reference: `${TEST_TRIP_REF_PREFIX}0072`,
        vehicleClassId: suvId,
        vehicleModelId: vClassId,
        vehicleClassSlug: "executive-suv",
        vehicleClassNameSnapshot: "Executive SUV",
        vehicleModelSnapshot: "Mercedes-Benz V-Class",
        service: "hourly",
        hours: 72,
        status: "inProgress",
        scheduledAt: new Date(targetStartMs - 72 * 60 * 60 * 1000),
      });

      const boundaryRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });
      expect(boundaryRes.status).toBe(200);
      const boundarySuv = boundaryRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(boundarySuv.availableUnits).toBe(2);

      // 72h trip starting at T - 71h ends at T + 1h -> overlaps [T, T + 2h) and blocks V-Class.
      await createTestTrip({
        reference: `${TEST_TRIP_REF_PREFIX}0071`,
        vehicleClassId: suvId,
        vehicleModelId: vClassId,
        vehicleClassSlug: "executive-suv",
        vehicleClassNameSnapshot: "Executive SUV",
        vehicleModelSnapshot: "Mercedes-Benz V-Class",
        service: "hourly",
        hours: 72,
        status: "inProgress",
        scheduledAt: new Date(targetStartMs - 71 * 60 * 60 * 1000),
      });

      const overlappingRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 5,
          luggage: 4,
        });
      expect(overlappingRes.status).toBe(200);
      const overlappingSuv = overlappingRes.body.data.classes.find(
        (item: { slug: string }) => item.slug === "executive-suv",
      );
      expect(overlappingSuv.availableUnits).toBe(1);
      const vClass = overlappingSuv.models.find(
        (m: { id: string }) => m.id === vClassId,
      );
      expect(vClass.available).toBe(false);
    });

    it("fails explicitly with 500 MIXED_CATALOG_CURRENCIES when eligible catalog rows have mixed currencies", async () => {
      await prisma.vehicleClass.create({
        data: {
          slug: `${TEST_SLUG_PREFIX}eur-class`,
          nameEn: "Euro Test Class",
          nameAr: "فئة يورو",
          nameFr: "Classe Euro",
          maxPassengers: 4,
          maxLuggage: 3,
          baseFareCents: 12000,
          hourlyRateCents: 6000,
          currency: "EUR",
          isActive: true,
          sortOrder: 98,
        },
      });

      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await request(testApp).post("/api/v1/booking/search").send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
        });
        expect(res.status).toBe(500);
        expect(res.body.status).toBe("error");
        expect(res.body.code).toBe("MIXED_CATALOG_CURRENCIES");
      } finally {
        errorSpy.mockRestore();
      }
    });
  });
});
