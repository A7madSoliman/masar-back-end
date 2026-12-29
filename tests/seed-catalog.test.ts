import { afterAll, describe, expect, it } from "vitest";
import {
  resolveCatalogSeedConfig,
  seedCatalog,
  VEHICLE_CLASSES_CATALOG,
  VEHICLE_MODELS_CATALOG,
} from "../prisma/seed-catalog.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";

afterAll(async () => {
  await disconnectPrisma();
});

describe("Production-safe fleet catalog bootstrap (db:seed:catalog)", () => {
  it("accepts all NODE_ENV values including production and requires DATABASE_URL", () => {
    const databaseUrl = "postgresql://postgres:postgres@localhost:5432/masar";

    expect(
      resolveCatalogSeedConfig({
        NODE_ENV: "production",
        DATABASE_URL: databaseUrl,
      }),
    ).toEqual({ databaseUrl });

    expect(
      resolveCatalogSeedConfig({
        NODE_ENV: "development",
        DATABASE_URL: databaseUrl,
      }),
    ).toEqual({ databaseUrl });

    expect(
      resolveCatalogSeedConfig({
        NODE_ENV: "test",
        DATABASE_URL: databaseUrl,
      }),
    ).toEqual({ databaseUrl });

    expect(() =>
      resolveCatalogSeedConfig({
        NODE_ENV: "production",
        DATABASE_URL: "   ",
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it("idempotently upserts exactly 3 classes and 6 models without touching demo or user tables", async () => {
    const canonicalClassSlugs = VEHICLE_CLASSES_CATALOG.map((c) => c.slug);
    const canonicalModelSlugs = VEHICLE_MODELS_CATALOG.map((m) => m.slug);

    const [
      usersBefore,
      orgsBefore,
      tripsBefore,
      holdsBefore,
      paymentsBefore,
      inquiriesBefore,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.organization.count(),
      prisma.trip.count(),
      prisma.bookingHold.count(),
      prisma.payment.count(),
      prisma.inquiry.count(),
    ]);

    const originalNodeEnv = process.env.NODE_ENV;
    try {
      // Confirm seedCatalog works identically when NODE_ENV=production.
      process.env.NODE_ENV = "production";
      const firstRun = await seedCatalog(prisma);
      const secondRun = await seedCatalog(prisma);

      expect(firstRun.classesUpserted).toBe(3);
      expect(firstRun.modelsUpserted).toBe(6);
      expect(secondRun.classesUpserted).toBe(3);
      expect(secondRun.modelsUpserted).toBe(6);

      // Running twice keeps the exact same IDs without duplicating rows.
      expect(secondRun.classIdBySlug).toEqual(firstRun.classIdBySlug);
      expect(secondRun.modelIdByClassAndName).toEqual(
        firstRun.modelIdByClassAndName,
      );
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }

    const [classes, models] = await Promise.all([
      prisma.vehicleClass.findMany({
        where: { slug: { in: canonicalClassSlugs } },
        orderBy: { sortOrder: "asc" },
      }),
      prisma.vehicleModel.findMany({
        where: { slug: { in: canonicalModelSlugs } },
        orderBy: { slug: "asc" },
      }),
    ]);

    expect(classes).toHaveLength(3);
    expect(classes.map((c) => c.slug)).toEqual(canonicalClassSlugs);
    expect(models).toHaveLength(6);
    expect(models.map((m) => m.slug).sort()).toEqual(
      [...canonicalModelSlugs].sort(),
    );

    const [
      usersAfter,
      orgsAfter,
      tripsAfter,
      holdsAfter,
      paymentsAfter,
      inquiriesAfter,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.organization.count(),
      prisma.trip.count(),
      prisma.bookingHold.count(),
      prisma.payment.count(),
      prisma.inquiry.count(),
    ]);

    expect(usersAfter).toBe(usersBefore);
    expect(orgsAfter).toBe(orgsBefore);
    expect(tripsAfter).toBe(tripsBefore);
    expect(holdsAfter).toBe(holdsBefore);
    expect(paymentsAfter).toBe(paymentsBefore);
    expect(inquiriesAfter).toBe(inquiriesBefore);
  });
});
