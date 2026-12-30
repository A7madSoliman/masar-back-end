import { afterAll, describe, expect, it } from "vitest";
import {
  MOBILITY_PACKAGES_CATALOG,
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

  it("idempotently upserts 3 classes, 6 models, and 6 packages without touching demo or user tables", async () => {
    const canonicalClassSlugs = VEHICLE_CLASSES_CATALOG.map((c) => c.slug);
    const canonicalModelSlugs = VEHICLE_MODELS_CATALOG.map((m) => m.slug);
    const canonicalPackageSlugs = MOBILITY_PACKAGES_CATALOG.map((p) => p.slug);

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
      expect(firstRun.packagesUpserted).toBe(6);
      expect(secondRun.classesUpserted).toBe(3);
      expect(secondRun.modelsUpserted).toBe(6);
      expect(secondRun.packagesUpserted).toBe(6);

      // Running twice keeps the exact same IDs without duplicating rows.
      expect(secondRun.classIdBySlug).toEqual(firstRun.classIdBySlug);
      expect(secondRun.modelIdByClassAndName).toEqual(
        firstRun.modelIdByClassAndName,
      );
      expect(secondRun.packageIdBySlug).toEqual(firstRun.packageIdBySlug);
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }

    const [classes, models, packages] = await Promise.all([
      prisma.vehicleClass.findMany({
        where: { slug: { in: canonicalClassSlugs } },
        orderBy: { sortOrder: "asc" },
      }),
      prisma.vehicleModel.findMany({
        where: { slug: { in: canonicalModelSlugs } },
        orderBy: { slug: "asc" },
      }),
      prisma.mobilityPackage.findMany({
        where: { slug: { in: canonicalPackageSlugs } },
        orderBy: { sortOrder: "asc" },
      }),
    ]);

    expect(classes).toHaveLength(3);
    expect(classes.map((c) => c.slug)).toEqual(canonicalClassSlugs);
    expect(classes.map((c) => c.packageSupplementCents)).toEqual([
      0, 5500, 7000,
    ]);
    expect(classes.map((c) => c.onDemandPremiumCents)).toEqual([
      1500, 1500, 1500,
    ]);
    expect(models).toHaveLength(6);
    expect(models.map((m) => m.slug).sort()).toEqual(
      [...canonicalModelSlugs].sort(),
    );
    expect(packages).toHaveLength(6);
    expect(
      packages.map((p) => ({
        slug: p.slug,
        baseFareCents: p.baseFareCents,
        sortOrder: p.sortOrder,
      })),
    ).toEqual([
      { slug: "pyramids", baseFareCents: 12000, sortOrder: 1 },
      { slug: "coast", baseFareCents: 24000, sortOrder: 2 },
      { slug: "settlement", baseFareCents: 11000, sortOrder: 3 },
      { slug: "alexandria", baseFareCents: 21000, sortOrder: 4 },
      { slug: "october", baseFareCents: 11500, sortOrder: 5 },
      { slug: "ramses", baseFareCents: 8500, sortOrder: 6 },
    ]);

    // Verify insert-only upsert preserves live edits on mobility_packages.
    const originalRamses = await prisma.mobilityPackage.findUniqueOrThrow({
      where: { slug: "ramses" },
    });
    try {
      await prisma.mobilityPackage.update({
        where: { slug: "ramses" },
        data: { baseFareCents: 9900, isActive: false },
      });
      await seedCatalog(prisma);
      const afterReseed = await prisma.mobilityPackage.findUniqueOrThrow({
        where: { slug: "ramses" },
      });
      expect(afterReseed.baseFareCents).toBe(9900);
      expect(afterReseed.isActive).toBe(false);
    } finally {
      await prisma.mobilityPackage.update({
        where: { slug: "ramses" },
        data: {
          baseFareCents: originalRamses.baseFareCents,
          isActive: originalRamses.isActive,
        },
      });
    }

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
