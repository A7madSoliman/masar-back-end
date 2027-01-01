import { prisma } from "../config/prisma.js";
import type {
  BookingService,
  BookingTiming,
  PricingKind,
} from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import type {
  BookingRevalidateBody,
  BookingSearchBody,
  PackageId,
} from "../validators/booking.validator.js";
import {
  computeBookingWindow,
  evaluateFleetAvailability,
  resolveActivePackageForPricing,
  resolveAndValidateVehicleSelection,
  resolveEffectiveScheduledAt,
  VEHICLE_CLASS_CATALOG_SELECT,
} from "./booking/booking-availability.js";
import {
  getActiveFleetCapacity,
  type FleetCapacityDto,
} from "./booking/booking-fleet-capacity.js";
import {
  calculateVehicleFare,
  DEFAULT_CURRENCY,
  type FareBreakdown,
} from "./pricing.service.js";

export {
  computeBookingWindow,
  evaluateFleetAvailability,
  intervalsOverlap,
  MOBILITY_PACKAGE_PRICING_SELECT,
  resolveActivePackageForPricing,
  resolveAndValidateVehicleSelection,
  resolveEffectiveScheduledAt,
  SCHEDULED_AT_PAST_SKEW_MS,
  UUID_REGEX,
  VEHICLE_CLASS_CATALOG_SELECT,
  VEHICLE_MODEL_SELECT,
} from "./booking/booking-availability.js";
export type {
  BookingDbClient,
  ClassAvailabilityEvaluation,
  ResolvedVehicleSelection,
  ResolvedVehicleSelectionInput,
  SchedulingInput,
  TimeWindow,
  VehicleClassCatalogRow,
  VehicleModelRow,
} from "./booking/booking-availability.js";
export type {
  FleetCapacityClassDto,
  FleetCapacityDto,
} from "./booking/booking-fleet-capacity.js";

export interface SearchVehicleModelDto {
  id: string;
  slug: string;
  displayName: string;
  priceDeltaCents: number;
  fareCents: number;
  fareBreakdown: FareBreakdown;
  available: boolean;
}

export interface SearchVehicleClassDto {
  id: string;
  slug: string;
  nameEn: string;
  nameAr: string;
  nameFr: string;
  maxPassengers: number;
  maxLuggage: number;
  eligibleForCapacity: boolean;
  available: boolean;
  availableUnits: number;
  fareCents: number;
  fareBreakdown: FareBreakdown;
  currency: string;
  pricingKind: PricingKind;
  models: SearchVehicleModelDto[];
}

export interface BookingSearchResultDto {
  resultStatus: "ready" | "empty";
  emptyReason: "capacity" | "availability" | null;
  pricingKind: PricingKind;
  packageId: PackageId | null;
  currency: string;
  service: BookingService;
  timing: BookingTiming;
  scheduledAt: string;
  quoteGeneratedAt: string;
  classes: SearchVehicleClassDto[];
}

export interface BookingRevalidateResultDto {
  revalidationStatus: "valid" | "priceChanged";
  available: true;
  priceChanged: boolean;
  previousFareCents: number | null;
  fareDeltaCents: number;
  fareCents: number;
  currency: string;
  pricingKind: PricingKind;
  packageId: PackageId | null;
  fareBreakdown: FareBreakdown;
  service: BookingService;
  timing: BookingTiming;
  scheduledAt: string;
  revalidatedAt: string;
  vehicleClass: {
    id: string;
    slug: string;
    nameEn: string;
    nameAr: string;
    nameFr: string;
    maxPassengers: number;
    maxLuggage: number;
    availableUnits: number;
  };
  vehicleModel: {
    id: string;
    slug: string;
    displayName: string;
    priceDeltaCents: number;
  } | null;
}

export interface BookingQuoteServiceOptions {
  now?: () => Date;
}

export function createBookingQuoteService(
  options: BookingQuoteServiceOptions = {},
) {
  const getNow = options.now ?? (() => new Date());

  async function searchVehicles(
    input: BookingSearchBody,
  ): Promise<BookingSearchResultDto> {
    const now = getNow();
    const effectiveScheduledAt = resolveEffectiveScheduledAt(input, now);
    const window = computeBookingWindow(
      effectiveScheduledAt,
      input.service,
      input.hours,
    );

    const mobilityPackage =
      input.packageId != null
        ? await resolveActivePackageForPricing(prisma, input.packageId)
        : null;

    const activeClasses = await prisma.vehicleClass.findMany({
      where: {
        isActive: true,
      },
      orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
      select: VEHICLE_CLASS_CATALOG_SELECT,
    });

    const eligibleClasses = activeClasses.filter(
      (vehicleClass) =>
        vehicleClass.maxPassengers >= input.passengers &&
        vehicleClass.maxLuggage >= input.luggage,
    );

    const availabilityByClassId = await evaluateFleetAvailability(
      prisma,
      eligibleClasses,
      window,
      now,
    );

    const classes: SearchVehicleClassDto[] = activeClasses.map(
      (vehicleClass) => {
        const eligibleForCapacity =
          vehicleClass.maxPassengers >= input.passengers &&
          vehicleClass.maxLuggage >= input.luggage;
        const classAvailability = eligibleForCapacity
          ? availabilityByClassId.get(vehicleClass.id)
          : undefined;
        const classFare = calculateVehicleFare({
          service: input.service,
          timing: input.timing,
          pickupLocation: input.pickupLocation,
          dropoffLocation: input.dropoffLocation,
          hours: input.hours,
          mobilityPackage,
          vehicleClass,
          vehicleModel: null,
        });

        const models: SearchVehicleModelDto[] =
          input.timing === "scheduled"
            ? vehicleClass.models
                .filter((model) => model.isAvailable)
                .map((model) => {
                  const modelFare = calculateVehicleFare({
                    service: input.service,
                    timing: input.timing,
                    pickupLocation: input.pickupLocation,
                    dropoffLocation: input.dropoffLocation,
                    hours: input.hours,
                    mobilityPackage,
                    vehicleClass,
                    vehicleModel: model,
                  });
                  return {
                    id: model.id,
                    slug: model.slug,
                    displayName: model.displayName,
                    priceDeltaCents: model.priceDeltaCents,
                    fareCents: modelFare.fareCents,
                    fareBreakdown: modelFare.breakdown,
                    available: eligibleForCapacity
                      ? (classAvailability?.modelAvailability.get(model.id) ??
                        false)
                      : false,
                  };
                })
            : [];

        return {
          id: vehicleClass.id,
          slug: vehicleClass.slug,
          nameEn: vehicleClass.nameEn,
          nameAr: vehicleClass.nameAr,
          nameFr: vehicleClass.nameFr,
          maxPassengers: vehicleClass.maxPassengers,
          maxLuggage: vehicleClass.maxLuggage,
          eligibleForCapacity,
          available: eligibleForCapacity
            ? (classAvailability?.classAvailable ?? false)
            : false,
          availableUnits: eligibleForCapacity
            ? (classAvailability?.availableUnits ?? 0)
            : 0,
          fareCents: classFare.fareCents,
          fareBreakdown: classFare.breakdown,
          currency: classFare.currency,
          pricingKind: classFare.pricingKind,
          models,
        };
      },
    );

    const distinctCurrencies = new Set(classes.map((item) => item.currency));
    if (distinctCurrencies.size > 1) {
      throw new AppError({
        statusCode: 500,
        jsendStatus: "error",
        code: "MIXED_CATALOG_CURRENCIES",
        message: "Fleet catalog contains inconsistent currencies",
      });
    }
    const resolvedCurrency =
      distinctCurrencies.values().next().value ??
      mobilityPackage?.currency.trim().toUpperCase() ??
      DEFAULT_CURRENCY;

    const hasAnyEligible = classes.some((item) => item.eligibleForCapacity);
    const hasAnyAvailable = classes.some(
      (item) => item.eligibleForCapacity && item.available,
    );
    const resultStatus = hasAnyAvailable ? "ready" : "empty";
    const emptyReason = !hasAnyEligible
      ? "capacity"
      : hasAnyAvailable
        ? null
        : "availability";

    return {
      resultStatus,
      emptyReason,
      pricingKind: mobilityPackage != null ? "fixedPackage" : "customQuote",
      packageId: mobilityPackage?.slug ?? null,
      currency: resolvedCurrency,
      service: input.service,
      timing: input.timing,
      scheduledAt: effectiveScheduledAt.toISOString(),
      quoteGeneratedAt: now.toISOString(),
      classes,
    };
  }

  async function revalidateSelection(
    input: BookingRevalidateBody,
  ): Promise<BookingRevalidateResultDto> {
    const now = getNow();
    const {
      vehicleClass,
      vehicleModel,
      effectiveScheduledAt,
      availableUnits,
      fare,
    } = await resolveAndValidateVehicleSelection(prisma, input, now);

    const priceChanged =
      input.expectedFareCents !== undefined &&
      input.expectedFareCents !== fare.fareCents;
    const previousFareCents = input.expectedFareCents ?? null;
    const fareDeltaCents =
      input.expectedFareCents !== undefined
        ? fare.fareCents - input.expectedFareCents
        : 0;
    const revalidationStatus = priceChanged ? "priceChanged" : "valid";

    return {
      revalidationStatus,
      available: true,
      priceChanged,
      previousFareCents,
      fareDeltaCents,
      fareCents: fare.fareCents,
      currency: fare.currency,
      pricingKind: fare.pricingKind,
      packageId: fare.packageId,
      fareBreakdown: fare.breakdown,
      service: input.service,
      timing: input.timing,
      scheduledAt: effectiveScheduledAt.toISOString(),
      revalidatedAt: now.toISOString(),
      vehicleClass: {
        id: vehicleClass.id,
        slug: vehicleClass.slug,
        nameEn: vehicleClass.nameEn,
        nameAr: vehicleClass.nameAr,
        nameFr: vehicleClass.nameFr,
        maxPassengers: vehicleClass.maxPassengers,
        maxLuggage: vehicleClass.maxLuggage,
        availableUnits,
      },
      vehicleModel: vehicleModel
        ? {
            id: vehicleModel.id,
            slug: vehicleModel.slug,
            displayName: vehicleModel.displayName,
            priceDeltaCents: vehicleModel.priceDeltaCents,
          }
        : null,
    };
  }

  async function getFleetCapacity(): Promise<FleetCapacityDto> {
    return getActiveFleetCapacity();
  }

  return {
    searchVehicles,
    revalidateSelection,
    getFleetCapacity,
  };
}

export type BookingQuoteService = ReturnType<typeof createBookingQuoteService>;
