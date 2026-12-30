import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MOBILITY_PACKAGES_CATALOG,
  seedCatalog,
} from "../prisma/seed-catalog.js";
import { createApp } from "../src/app.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";

const TEST_SLUG_PREFIX = "pkg-api-test-";

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
});

async function cleanupCustomPackages() {
  await prisma.mobilityPackage.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
}

describe("BE-008 GET /api/v1/packages", () => {
  beforeAll(async () => {
    await cleanupCustomPackages();
    await seedCatalog(prisma);
  });

  afterAll(async () => {
    await cleanupCustomPackages();
    await disconnectPrisma();
  });

  it("returns active packages ordered by sortOrder with computed starting fares, class supplements, and cache headers", async () => {
    const inactiveSlug = `${TEST_SLUG_PREFIX}hidden`;
    await prisma.mobilityPackage.create({
      data: {
        slug: inactiveSlug,
        nameEn: "Hidden Route",
        nameAr: "مسار مخفي",
        nameFr: "Trajet masqué",
        baseFareCents: 5000,
        currency: "USD",
        isActive: false,
        sortOrder: 0,
      },
    });

    try {
      const res = await request(testApp).get("/api/v1/packages");
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe(
        "public, max-age=0, s-maxage=30, stale-while-revalidate=60",
      );
      expect(res.body.status).toBe("success");

      const data = res.body.data;
      expect(data.currency).toBe("USD");
      expect(data.minStartingFareCents).toBe(8500);
      expect(data.classSupplements).toEqual([
        {
          vehicleClassSlug: "executive-sedan",
          supplementCents: 0,
          onDemandPremiumCents: 1500,
        },
        {
          vehicleClassSlug: "luxury-sedan",
          supplementCents: 5500,
          onDemandPremiumCents: 1500,
        },
        {
          vehicleClassSlug: "executive-suv",
          supplementCents: 7000,
          onDemandPremiumCents: 1500,
        },
      ]);

      const returnedSlugs = data.packages.map((p: { slug: string }) => p.slug);
      expect(returnedSlugs).not.toContain(inactiveSlug);
      expect(returnedSlugs).toEqual(
        MOBILITY_PACKAGES_CATALOG.map((p) => p.slug),
      );

      const ramses = data.packages.find(
        (p: { slug: string }) => p.slug === "ramses",
      );
      expect(ramses).toMatchObject({
        slug: "ramses",
        baseFareCents: 8500,
        startingFareCents: 8500,
        currency: "USD",
        sortOrder: 6,
        imageUrl: "/images/marketing/packages/ramses.webp",
      });
      expect(typeof ramses.id).toBe("string");
      expect(typeof ramses.updatedAt).toBe("string");
    } finally {
      await cleanupCustomPackages();
    }
  });

  it("reflects live DB edits and returns 200 with empty list when no packages are active", async () => {
    const saved = await prisma.mobilityPackage.findMany();
    try {
      await prisma.mobilityPackage.update({
        where: { slug: "ramses" },
        data: { baseFareCents: 9200 },
      });
      const updatedRes = await request(testApp).get("/api/v1/packages");
      expect(updatedRes.status).toBe(200);
      const ramses = updatedRes.body.data.packages.find(
        (p: { slug: string }) => p.slug === "ramses",
      );
      expect(ramses.startingFareCents).toBe(9200);
      expect(updatedRes.body.data.minStartingFareCents).toBe(9200);

      await prisma.mobilityPackage.updateMany({ data: { isActive: false } });
      const emptyRes = await request(testApp).get("/api/v1/packages");
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.body.data.packages).toEqual([]);
      expect(emptyRes.body.data.minStartingFareCents).toBeNull();
    } finally {
      for (const row of saved) {
        await prisma.mobilityPackage.update({
          where: { id: row.id },
          data: { baseFareCents: row.baseFareCents, isActive: row.isActive },
        });
      }
    }
  });

  it("throws 500 MIXED_CATALOG_CURRENCIES when active package currency differs from fleet currency", async () => {
    const mixedSlug = `${TEST_SLUG_PREFIX}eur-pkg`;
    await prisma.mobilityPackage.create({
      data: {
        slug: mixedSlug,
        nameEn: "Mixed Currency",
        nameAr: "عملة مختلفة",
        nameFr: "Devise mixte",
        baseFareCents: 10000,
        currency: "EUR",
        isActive: true,
        sortOrder: 99,
      },
    });
    try {
      const res = await request(testApp).get("/api/v1/packages");
      expect(res.status).toBe(500);
      expect(res.body.status).toBe("error");
      expect(res.body.code).toBe("MIXED_CATALOG_CURRENCIES");
    } finally {
      await cleanupCustomPackages();
    }
  });
});
