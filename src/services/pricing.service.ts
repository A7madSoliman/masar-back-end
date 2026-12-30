import type {
  BookingService,
  BookingTiming,
  PricingKind,
} from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";

export const DEFAULT_CURRENCY = "USD" as const;

export interface ResolvedMobilityPackage {
  slug: string;
  baseFareCents: number;
  currency: string;
}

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
  packageId: string | null;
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
  mobilityPackage?: ResolvedMobilityPackage | null;
  vehicleClass: {
    slug: string;
    baseFareCents: number;
    hourlyRateCents: number;
    packageSupplementCents: number;
    onDemandPremiumCents: number;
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

/**
 * Pure server-side fare calculator operating strictly in integer cents.
 * Receives authoritative DB-loaded vehicle class and optional mobility package rows.
 */
export function calculateVehicleFare(
  input: CalculateVehicleFareInput,
): CalculatedFare {
  const classCurrency =
    input.vehicleClass.currency.trim().toUpperCase() || DEFAULT_CURRENCY;

  const onDemandPremiumCents =
    input.timing === "onDemand" ? input.vehicleClass.onDemandPremiumCents : 0;
  const modelDeltaCents =
    input.timing === "scheduled" && input.vehicleModel
      ? input.vehicleModel.priceDeltaCents
      : 0;

  let pricingKind: PricingKind;
  let packageId: string | null = null;
  let baseCents: number;
  let routeFactorCents = 0;
  let packageSupplementCents = 0;

  if (input.mobilityPackage != null) {
    const packageCurrency =
      input.mobilityPackage.currency.trim().toUpperCase() || DEFAULT_CURRENCY;
    if (packageCurrency !== classCurrency) {
      throw new AppError({
        statusCode: 500,
        jsendStatus: "error",
        code: "MIXED_CATALOG_CURRENCIES",
        message: "Mobility package currency does not match vehicle class",
      });
    }
    pricingKind = "fixedPackage";
    packageId = input.mobilityPackage.slug;
    baseCents = input.mobilityPackage.baseFareCents;
    packageSupplementCents = input.vehicleClass.packageSupplementCents;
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
    currency: classCurrency,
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
