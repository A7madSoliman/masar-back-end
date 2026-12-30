import { PrismaPg } from "@prisma/adapter-pg";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PrismaClient } from "../src/generated/prisma/client.js";

export interface CatalogSeedConfig {
  databaseUrl: string;
}

export interface VehicleClassCatalogEntry {
  readonly slug: string;
  readonly nameEn: string;
  readonly nameAr: string;
  readonly nameFr: string;
  readonly maxPassengers: number;
  readonly maxLuggage: number;
  readonly baseFareCents: number;
  readonly hourlyRateCents: number;
  readonly packageSupplementCents: number;
  readonly onDemandPremiumCents: number;
  readonly currency: string;
  readonly isActive: boolean;
  readonly sortOrder: number;
}

export interface VehicleModelCatalogEntry {
  readonly classSlug: string;
  readonly slug: string;
  readonly displayName: string;
  readonly priceDeltaCents: number;
}

export interface MobilityPackageCatalogEntry {
  readonly slug: string;
  readonly nameEn: string;
  readonly nameAr: string;
  readonly nameFr: string;
  readonly baseFareCents: number;
  readonly currency: string;
  readonly isActive: boolean;
  readonly sortOrder: number;
  readonly imageUrl: string;
}

export const VEHICLE_CLASSES_CATALOG: readonly VehicleClassCatalogEntry[] = [
  {
    slug: "executive-sedan",
    nameEn: "Executive Sedan",
    nameAr: "سيدان تنفيذية",
    nameFr: "Berline exécutive",
    maxPassengers: 3,
    maxLuggage: 2,
    baseFareCents: 8500,
    hourlyRateCents: 4500,
    packageSupplementCents: 0,
    onDemandPremiumCents: 1500,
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
    packageSupplementCents: 5500,
    onDemandPremiumCents: 1500,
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
    packageSupplementCents: 7000,
    onDemandPremiumCents: 1500,
    currency: "USD",
    isActive: true,
    sortOrder: 3,
  },
];

export const MOBILITY_PACKAGES_CATALOG: readonly MobilityPackageCatalogEntry[] =
  [
    {
      slug: "pyramids",
      nameEn: "Cairo Airport - Giza Pyramids",
      nameAr: "مطار القاهرة - أهرامات الجيزة",
      nameFr: "Aéroport du Caire - Pyramides de Gizeh",
      baseFareCents: 12000,
      currency: "USD",
      isActive: true,
      sortOrder: 1,
      imageUrl: "/images/marketing/packages/pyramids.webp",
    },
    {
      slug: "coast",
      nameEn: "Cairo Airport - North Coast",
      nameAr: "مطار القاهرة - الساحل الشمالي",
      nameFr: "Aéroport du Caire - Côte Nord",
      baseFareCents: 24000,
      currency: "USD",
      isActive: true,
      sortOrder: 2,
      imageUrl: "/images/marketing/packages/coast.webp",
    },
    {
      slug: "settlement",
      nameEn: "Cairo Airport - Fifth Settlement",
      nameAr: "مطار القاهرة - التجمع الخامس",
      nameFr: "Aéroport du Caire - Cinquième District",
      baseFareCents: 11000,
      currency: "USD",
      isActive: true,
      sortOrder: 3,
      imageUrl: "/images/marketing/packages/settlement.webp",
    },
    {
      slug: "alexandria",
      nameEn: "Cairo Airport - Alexandria",
      nameAr: "مطار القاهرة - الإسكندرية",
      nameFr: "Aéroport du Caire - Alexandrie",
      baseFareCents: 21000,
      currency: "USD",
      isActive: true,
      sortOrder: 4,
      imageUrl: "/images/marketing/packages/alexandria.webp",
    },
    {
      slug: "october",
      nameEn: "Cairo Airport - 6th of October City",
      nameAr: "مطار القاهرة - 6 أكتوبر",
      nameFr: "Aéroport du Caire - Ville du 6 Octobre",
      baseFareCents: 11500,
      currency: "USD",
      isActive: true,
      sortOrder: 5,
      imageUrl: "/images/marketing/packages/october.webp",
    },
    {
      slug: "ramses",
      nameEn: "Cairo Airport - Ramses Hotel",
      nameAr: "مطار القاهرة - فندق رمسيس",
      nameFr: "Aéroport du Caire - Hôtel Ramsès",
      baseFareCents: 8500,
      currency: "USD",
      isActive: true,
      sortOrder: 6,
      imageUrl: "/images/marketing/packages/ramses.webp",
    },
  ];

export const VEHICLE_MODELS_CATALOG: readonly VehicleModelCatalogEntry[] = [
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
];

export interface SeedCatalogResult {
  classIdBySlug: Map<string, string>;
  modelIdByClassAndName: Map<string, string>;
  packageIdBySlug: Map<string, string>;
  classesUpserted: number;
  modelsUpserted: number;
  packagesUpserted: number;
}

/**
 * Resolves configuration for the production-safe fleet catalog bootstrap script.
 * Explicitly permitted in all environments including NODE_ENV=production because
 * it only upserts canonical vehicle classes, models, and mobility packages (zero demo records).
 */
export function resolveCatalogSeedConfig(
  envObj: NodeJS.ProcessEnv = process.env,
): CatalogSeedConfig {
  const databaseUrl = envObj.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run prisma/seed-catalog.ts");
  }
  return { databaseUrl };
}

/**
 * Idempotently upserts the canonical 3 vehicle classes, 6 vehicle models, and
 * 6 mobility packages. Mobility packages use insert-only upserts (`update: {}`)
 * so re-running this script never overwrites live price, name, imageUrl, or
 * isActive edits made directly in production.
 * Safe to run repeatedly in development, test, staging, and production.
 */
export async function seedCatalog(
  prisma: PrismaClient,
): Promise<SeedCatalogResult> {
  const classIdBySlug = new Map<string, string>();
  for (const item of VEHICLE_CLASSES_CATALOG) {
    const record = await prisma.vehicleClass.upsert({
      where: { slug: item.slug },
      update: { ...item },
      create: { ...item },
    });
    classIdBySlug.set(record.slug, record.id);
  }

  const modelIdByClassAndName = new Map<string, string>();
  for (const model of VEHICLE_MODELS_CATALOG) {
    const vehicleClassId = classIdBySlug.get(model.classSlug);
    if (!vehicleClassId) {
      throw new Error(`Missing vehicle class for slug ${model.classSlug}`);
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
    });
    modelIdByClassAndName.set(
      `${model.classSlug}::${model.displayName}`,
      record.id,
    );
  }

  const packageIdBySlug = new Map<string, string>();
  for (const pkg of MOBILITY_PACKAGES_CATALOG) {
    const record = await prisma.mobilityPackage.upsert({
      where: { slug: pkg.slug },
      update: {},
      create: { ...pkg },
    });
    packageIdBySlug.set(record.slug, record.id);
  }

  return {
    classIdBySlug,
    modelIdByClassAndName,
    packageIdBySlug,
    classesUpserted: classIdBySlug.size,
    modelsUpserted: modelIdByClassAndName.size,
    packagesUpserted: packageIdBySlug.size,
  };
}

function isDirectEntrypoint(): boolean {
  const invokedPath = process.argv[1];
  if (!invokedPath) {
    return false;
  }
  const currentFile = path.resolve(fileURLToPath(import.meta.url));
  const targetFile = path.resolve(invokedPath);
  return process.platform === "win32"
    ? currentFile.toLowerCase() === targetFile.toLowerCase()
    : currentFile === targetFile;
}

async function runSeedCatalogCli(): Promise<void> {
  dotenv.config({ quiet: true });
  const { databaseUrl } = resolveCatalogSeedConfig(process.env);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    const result = await seedCatalog(prisma);
    console.log(
      `MASAR fleet catalog seed complete (${result.classesUpserted} classes, ${result.modelsUpserted} models, ${result.packagesUpserted} packages).`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

if (isDirectEntrypoint()) {
  runSeedCatalogCli().catch((error) => {
    console.error("Fleet catalog seed failed:", error);
    process.exitCode = 1;
  });
}
