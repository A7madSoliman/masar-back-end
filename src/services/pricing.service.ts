import type {
  BookingService,
  BookingTiming,
  PricingKind,
} from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import type { PackageId } from "../validators/booking.validator.js";

export const DEFAULT_CURRENCY = "USD" as const;
export const ON_DEMAND_PREMIUM_CENTS = 1500;
export const EXECUTIVE_SEDAN_BASELINE_CENTS = 8500;

export const FIXED_PACKAGE_BASE_FARE_CENTS: Record<PackageId, number> = {
  pyramids: 12000,
  coast: 24000,
  settlement: 12000,
  alexandria: 21000,
  october: 12000,
  ramses: 12000,
};

export const PACKAGE_CLASS_SUPPLEMENT_CENTS: Record<string, number> = {
  "executive-sedan": 0,
  "luxury-sedan": 5500,
  "executive-suv": 7000,
};

export interface FareBreakdown {
  baseCents: number;
  routeFactorCents: number;
  packageSupplementCents: number;
  onDemandPremiumCents: number;
  modelDeltaCents: number;
  totalCents: number;
}

export interface CalculatedFare {
  pricingKind: PricingKind;
  packageId: PackageId | null;
  currency: string;
  fareCents: number;
  breakdown: FareBreakdown;
}

export interface CalculateVehicleFareInput {
  service: BookingService;
  timing: BookingTiming;
  pickupLocation: string;
  dropoffLocation?: string | null;
  hours?: number | null;
  packageId?: PackageId | null;
  vehicleClass: {
    slug: string;
    baseFareCents: number;
    hourlyRateCents: number;
    currency: string;
  };
  vehicleModel?: {
    priceDeltaCents: number;
  } | null;
}

/**
 * Computes a deterministic route factor in integer cents matching the
 * masar-front-end booking quote calculator exactly.
 */
export function computeRouteFactorCents(
  pickupLocation: string,
  dropoffLocation: string,
): number {
  const combined = `${pickupLocation.trim().toLowerCase()}|${dropoffLocation.trim().toLowerCase()}`;
  let hash = 0;
  for (let i = 0; i < combined.length; i += 1) {
    hash = (hash * 31 + combined.charCodeAt(i)) % 1000;
  }
  return (10 + (hash % 45)) * 100;
}

export function getPackageSupplementCents(
  vehicleClassSlug: string,
  baseFareCents: number,
): number {
  if (Object.hasOwn(PACKAGE_CLASS_SUPPLEMENT_CENTS, vehicleClassSlug)) {
    return PACKAGE_CLASS_SUPPLEMENT_CENTS[vehicleClassSlug]!;
  }
  return Math.max(0, baseFareCents - EXECUTIVE_SEDAN_BASELINE_CENTS);
}

/**
 * Pure server-side fare calculator operating strictly in integer cents.
 */
export function calculateVehicleFare(
  input: CalculateVehicleFareInput,
): CalculatedFare {
  const onDemandPremiumCents =
    input.timing === "onDemand" ? ON_DEMAND_PREMIUM_CENTS : 0;
  const modelDeltaCents =
    input.timing === "scheduled" && input.vehicleModel
      ? input.vehicleModel.priceDeltaCents
      : 0;

  let pricingKind: PricingKind;
  let packageId: PackageId | null = null;
  let baseCents: number;
  let routeFactorCents = 0;
  let packageSupplementCents = 0;

  if (input.packageId != null) {
    pricingKind = "fixedPackage";
    packageId = input.packageId;
    baseCents = FIXED_PACKAGE_BASE_FARE_CENTS[input.packageId];
    packageSupplementCents = getPackageSupplementCents(
      input.vehicleClass.slug,
      input.vehicleClass.baseFareCents,
    );
  } else if (input.service === "hourly") {
    if (
      typeof input.hours !== "number" ||
      !Number.isInteger(input.hours) ||
      input.hours < 1
    ) {
      throw new AppError({
        statusCode: 400,
        code: "INVALID_HOURS",
        message: "Positive integer hours is required for hourly bookings",
      });
    }
    pricingKind = "customQuote";
    baseCents = input.vehicleClass.hourlyRateCents * input.hours;
  } else {
    pricingKind = "customQuote";
    baseCents = input.vehicleClass.baseFareCents;
    routeFactorCents = computeRouteFactorCents(
      input.pickupLocation,
      input.dropoffLocation ?? "",
    );
  }

  const totalCents =
    baseCents +
    routeFactorCents +
    packageSupplementCents +
    onDemandPremiumCents +
    modelDeltaCents;

  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
    throw new AppError({
      statusCode: 500,
      jsendStatus: "error",
      code: "INVALID_FARE_CALCULATION",
      message: "Calculated fare is invalid",
    });
  }

  return {
    pricingKind,
    packageId,
    currency: input.vehicleClass.currency.trim() || DEFAULT_CURRENCY,
    fareCents: totalCents,
    breakdown: {
      baseCents,
      routeFactorCents,
      packageSupplementCents,
      onDemandPremiumCents,
      modelDeltaCents,
      totalCents,
    },
  };
}
