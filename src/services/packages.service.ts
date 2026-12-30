import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { DEFAULT_CURRENCY } from "./pricing.service.js";

export interface PublicMobilityPackageDto {
  id: string;
  slug: string;
  nameEn: string;
  nameAr: string;
  nameFr: string;
  baseFareCents: number;
  startingFareCents: number;
  currency: string;
  imageUrl: string | null;
  sortOrder: number;
  updatedAt: string;
}

export interface PackageClassSupplementDto {
  vehicleClassSlug: string;
  supplementCents: number;
  onDemandPremiumCents: number;
}

export interface PublicPackagesResponseDto {
  currency: string;
  minStartingFareCents: number | null;
  packages: PublicMobilityPackageDto[];
  classSupplements: PackageClassSupplementDto[];
}

export function createPackagesService() {
  async function listActivePackages(): Promise<PublicPackagesResponseDto> {
    const [activePackages, activeClasses] = await Promise.all([
      prisma.mobilityPackage.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
        select: {
          id: true,
          slug: true,
          nameEn: true,
          nameAr: true,
          nameFr: true,
          baseFareCents: true,
          currency: true,
          imageUrl: true,
          sortOrder: true,
          updatedAt: true,
        },
      }),
      prisma.vehicleClass.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
        select: {
          slug: true,
          packageSupplementCents: true,
          onDemandPremiumCents: true,
          currency: true,
        },
      }),
    ]);

    const distinctCurrencies = new Set<string>();
    for (const pkg of activePackages) {
      distinctCurrencies.add(pkg.currency.trim().toUpperCase());
    }
    for (const cls of activeClasses) {
      distinctCurrencies.add(cls.currency.trim().toUpperCase());
    }

    if (distinctCurrencies.size > 1) {
      throw new AppError({
        statusCode: 500,
        jsendStatus: "error",
        code: "MIXED_CATALOG_CURRENCIES",
        message: "Catalog contains inconsistent currencies",
      });
    }

    const currency =
      distinctCurrencies.values().next().value ?? DEFAULT_CURRENCY;

    const minSupplementCents =
      activeClasses.length > 0
        ? Math.min(...activeClasses.map((cls) => cls.packageSupplementCents))
        : 0;

    const packages: PublicMobilityPackageDto[] = activePackages.map((pkg) => ({
      id: pkg.id,
      slug: pkg.slug,
      nameEn: pkg.nameEn,
      nameAr: pkg.nameAr,
      nameFr: pkg.nameFr,
      baseFareCents: pkg.baseFareCents,
      startingFareCents: pkg.baseFareCents + minSupplementCents,
      currency: pkg.currency.trim().toUpperCase() || DEFAULT_CURRENCY,
      imageUrl: pkg.imageUrl,
      sortOrder: pkg.sortOrder,
      updatedAt: pkg.updatedAt.toISOString(),
    }));

    const minStartingFareCents =
      packages.length > 0
        ? Math.min(...packages.map((pkg) => pkg.startingFareCents))
        : null;

    const classSupplements: PackageClassSupplementDto[] = activeClasses.map(
      (cls) => ({
        vehicleClassSlug: cls.slug,
        supplementCents: cls.packageSupplementCents,
        onDemandPremiumCents: cls.onDemandPremiumCents,
      }),
    );

    return {
      currency,
      minStartingFareCents,
      packages,
      classSupplements,
    };
  }

  return {
    listActivePackages,
  };
}

export type PackagesService = ReturnType<typeof createPackagesService>;
