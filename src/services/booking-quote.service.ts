import { prisma } from "../config/prisma.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type {
  BookingService,
  BookingTiming,
  PricingKind,
} from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import {
  MAX_BOOKING_HOURS,
  type BookingRevalidateBody,
  type BookingSearchBody,
  type PackageId,
} from "../validators/booking.validator.js";
import {
  calculateVehicleFare,
  DEFAULT_CURRENCY,
  type CalculatedFare,
  type FareBreakdown,
} from "./pricing.service.js";

export type BookingDbClient = PrismaClient | Prisma.TransactionClient;

const POINT_TO_POINT_DURATION_MS = 2 * 60 * 60 * 1000;
const MAX_BOOKING_DURATION_MS = MAX_BOOKING_HOURS * 60 * 60 * 1000;
export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const VEHICLE_MODEL_SELECT = {
  id: true,
  vehicleClassId: true,
  slug: true,
  displayName: true,
  priceDeltaCents: true,
  isAvailable: true,
} satisfies Prisma.VehicleModelSelect;

export const VEHICLE_CLASS_CATALOG_SELECT = {
  id: true,
  slug: true,
  nameEn: true,
  nameAr: true,
  nameFr: true,
  maxPassengers: true,
  maxLuggage: true,
  baseFareCents: true,
  hourlyRateCents: true,
  currency: true,
  isActive: true,
  sortOrder: true,
  models: {
    orderBy: [{ priceDeltaCents: "asc" as const }, { slug: "asc" as const }],
    select: VEHICLE_MODEL_SELECT,
  },
} satisfies Prisma.VehicleClassSelect;

export type VehicleModelRow = Prisma.VehicleModelGetPayload<{
  select: typeof VEHICLE_MODEL_SELECT;
}>;

export type VehicleClassCatalogRow = Prisma.VehicleClassGetPayload<{
  select: typeof VEHICLE_CLASS_CATALOG_SELECT;
}>;

export interface TimeWindow {
  startMs: number;
  endMs: number;
}

export interface ClassAvailabilityEvaluation {
  classAvailable: boolean;
  availableUnits: number;
  modelAvailability: Map<string, boolean>;
}

export interface ResolvedVehicleSelectionInput {
  service: BookingService;
  timing: BookingTiming;
  pickupLocation: string;
  dropoffLocation?: string | null;
  hours?: number | null;
  scheduledAt?: string | null;
  passengers: number;
  luggage: number;
  packageId?: PackageId | null;
  vehicleClassId: string;
  vehicleModelId?: string | null;
}

export interface ResolvedVehicleSelection {
  vehicleClass: VehicleClassCatalogRow;
  vehicleModel: VehicleModelRow | null;
  effectiveScheduledAt: Date;
  availableUnits: number;
  fare: CalculatedFare;
}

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
  eligibleForCapacity: true;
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

export const SCHEDULED_AT_PAST_SKEW_MS = 5 * 60 * 1000;

export interface SchedulingInput {
  timing: BookingTiming;
  scheduledAt?: string | null;
}

/**
 * Resolves the authoritative scheduled instant used for availability windows
 * and fare evaluation:
 * - `onDemand` bookings always start at server `now`; any client-supplied
 *   `scheduledAt` is ignored so callers cannot backdate or postdate them.
 * - `scheduled` bookings require an explicit timestamp not older than the
 *   small clock-skew allowance.
 */
export function resolveEffectiveScheduledAt(
  input: SchedulingInput,
  now: Date,
): Date {
  if (input.timing === "onDemand") {
    return now;
  }

  if (!input.scheduledAt) {
    throw new AppError({
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: "scheduledAt is required for scheduled bookings",
      fields: {
        scheduledAt: ["scheduledAt is required for scheduled bookings"],
      },
    });
  }

  const parsed = new Date(input.scheduledAt);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError({
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: "scheduledAt must be a valid ISO-8601 datetime",
      fields: {
        scheduledAt: ["scheduledAt must be a valid ISO-8601 datetime"],
      },
    });
  }

  if (parsed.getTime() < now.getTime() - SCHEDULED_AT_PAST_SKEW_MS) {
    throw new AppError({
      statusCode: 422,
      code: "SCHEDULED_AT_IN_PAST",
      message: "scheduledAt must not be in the past",
      fields: { scheduledAt: ["scheduledAt must not be in the past"] },
    });
  }

  return parsed;
}

export function computeBookingWindow(
  scheduledAt: Date,
  service: BookingService,
  hours: number | null | undefined,
): TimeWindow {
  const durationMs =
    service === "hourly" && typeof hours === "number" && hours > 0
      ? hours * 60 * 60 * 1000
      : POINT_TO_POINT_DURATION_MS;
  const startMs = scheduledAt.getTime();
  return {
    startMs,
    endMs: startMs + durationMs,
  };
}

export function intervalsOverlap(a: TimeWindow, b: TimeWindow): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

export async function evaluateFleetAvailability(
  db: BookingDbClient,
  classes: readonly VehicleClassCatalogRow[],
  window: TimeWindow,
  now: Date,
): Promise<Map<string, ClassAvailabilityEvaluation>> {
  const result = new Map<string, ClassAvailabilityEvaluation>();
  if (classes.length === 0) {
    return result;
  }

  const classIds = classes.map((item) => item.id);
  const queryStart = new Date(window.startMs - MAX_BOOKING_DURATION_MS);
  const queryEnd = new Date(window.endMs);

  const activeHolds = await db.bookingHold.findMany({
    where: {
      status: "active",
      expiresAt: { gt: now },
      vehicleClassId: { in: classIds },
      scheduledAt: { gte: queryStart, lt: queryEnd },
    },
    select: {
      id: true,
      vehicleClassId: true,
      vehicleModelId: true,
      service: true,
      hours: true,
      scheduledAt: true,
    },
  });

  const activeTrips = await db.trip.findMany({
    where: {
      status: { in: ["booked", "inProgress"] },
      vehicleClassId: { in: classIds },
      scheduledAt: { gte: queryStart, lt: queryEnd },
    },
    select: {
      id: true,
      vehicleClassId: true,
      vehicleModelId: true,
      service: true,
      hours: true,
      scheduledAt: true,
    },
  });

  const overlappingHolds = activeHolds.filter((hold) =>
    intervalsOverlap(
      window,
      computeBookingWindow(hold.scheduledAt, hold.service, hold.hours),
    ),
  );
  const overlappingTrips = activeTrips.filter((trip) =>
    intervalsOverlap(
      window,
      computeBookingWindow(trip.scheduledAt, trip.service, trip.hours),
    ),
  );

  for (const vehicleClass of classes) {
    const allModels = vehicleClass.models;
    const activeModels = allModels.filter((model) => model.isAvailable);
    const activeModelIds = new Set(activeModels.map((model) => model.id));
    const conflictedModelIds = new Set<string>();
    let classOnlyConflicts = 0;

    for (const hold of overlappingHolds) {
      if (hold.vehicleClassId !== vehicleClass.id) {
        continue;
      }
      if (hold.vehicleModelId && activeModelIds.has(hold.vehicleModelId)) {
        conflictedModelIds.add(hold.vehicleModelId);
      } else {
        classOnlyConflicts += 1;
      }
    }

    for (const trip of overlappingTrips) {
      if (trip.vehicleClassId !== vehicleClass.id) {
        continue;
      }
      if (trip.vehicleModelId && activeModelIds.has(trip.vehicleModelId)) {
        conflictedModelIds.add(trip.vehicleModelId);
      } else {
        classOnlyConflicts += 1;
      }
    }

    let availableUnits: number;
    let classAvailable: boolean;
    if (allModels.length === 0) {
      availableUnits = Math.max(0, 1 - classOnlyConflicts);
      classAvailable = availableUnits > 0;
    } else if (activeModels.length === 0) {
      availableUnits = 0;
      classAvailable = false;
    } else {
      const freeModelCount = activeModels.filter(
        (model) => !conflictedModelIds.has(model.id),
      ).length;
      availableUnits = Math.max(0, freeModelCount - classOnlyConflicts);
      classAvailable = availableUnits > 0;
    }

    const modelAvailability = new Map<string, boolean>();
    for (const model of activeModels) {
      modelAvailability.set(
        model.id,
        classAvailable && !conflictedModelIds.has(model.id),
      );
    }

    result.set(vehicleClass.id, {
      classAvailable,
      availableUnits,
      modelAvailability,
    });
  }

  return result;
}

export async function resolveAndValidateVehicleSelection(
  db: BookingDbClient,
  input: ResolvedVehicleSelectionInput,
  now: Date,
): Promise<ResolvedVehicleSelection> {
  if (input.timing === "onDemand" && input.vehicleModelId != null) {
    throw new AppError({
      statusCode: 422,
      code: "MODEL_NOT_ALLOWED_FOR_ON_DEMAND",
      message:
        "Specific vehicle models cannot be selected for on-demand bookings",
      fields: {
        vehicleModelId: [
          "Specific vehicle models are only selectable for scheduled bookings",
        ],
      },
    });
  }

  const vehicleClass = await db.vehicleClass.findUnique({
    where: UUID_REGEX.test(input.vehicleClassId)
      ? { id: input.vehicleClassId }
      : { slug: input.vehicleClassId },
    select: VEHICLE_CLASS_CATALOG_SELECT,
  });

  if (!vehicleClass) {
    throw new AppError({
      statusCode: 404,
      code: "VEHICLE_CLASS_NOT_FOUND",
      message: "Selected vehicle class was not found",
    });
  }

  if (!vehicleClass.isActive) {
    throw new AppError({
      statusCode: 409,
      code: "VEHICLE_CLASS_INACTIVE",
      message: "Selected vehicle class is currently inactive",
    });
  }

  let vehicleModel: VehicleModelRow | null = null;

  if (input.vehicleModelId != null) {
    vehicleModel = await db.vehicleModel.findUnique({
      where: UUID_REGEX.test(input.vehicleModelId)
        ? { id: input.vehicleModelId }
        : { slug: input.vehicleModelId },
      select: VEHICLE_MODEL_SELECT,
    });

    if (!vehicleModel) {
      throw new AppError({
        statusCode: 404,
        code: "VEHICLE_MODEL_NOT_FOUND",
        message: "Selected vehicle model was not found",
      });
    }

    if (vehicleModel.vehicleClassId !== vehicleClass.id) {
      throw new AppError({
        statusCode: 422,
        code: "VEHICLE_MODEL_CLASS_MISMATCH",
        message:
          "Selected vehicle model does not belong to the selected vehicle class",
      });
    }

    if (!vehicleModel.isAvailable) {
      throw new AppError({
        statusCode: 409,
        code: "VEHICLE_MODEL_UNAVAILABLE",
        message: "Selected vehicle model is currently unavailable",
      });
    }
  }

  if (
    vehicleClass.maxPassengers < input.passengers ||
    vehicleClass.maxLuggage < input.luggage
  ) {
    throw new AppError({
      statusCode: 422,
      code: "CAPACITY_EXCEEDED",
      message:
        "Selected vehicle class cannot accommodate the requested passengers or luggage",
    });
  }

  const effectiveScheduledAt = resolveEffectiveScheduledAt(input, now);
  const window = computeBookingWindow(
    effectiveScheduledAt,
    input.service,
    input.hours,
  );

  const availabilityByClassId = await evaluateFleetAvailability(
    db,
    [vehicleClass],
    window,
    now,
  );
  const classAvailability = availabilityByClassId.get(vehicleClass.id)!;

  if (
    !classAvailability.classAvailable ||
    (vehicleModel != null &&
      !classAvailability.modelAvailability.get(vehicleModel.id))
  ) {
    throw new AppError({
      statusCode: 409,
      code: "VEHICLE_UNAVAILABLE",
      message:
        "Selected vehicle is no longer available for the requested schedule",
    });
  }

  const fare = calculateVehicleFare({
    service: input.service,
    timing: input.timing,
    pickupLocation: input.pickupLocation,
    dropoffLocation: input.dropoffLocation,
    hours: input.hours,
    packageId: input.packageId,
    vehicleClass,
    vehicleModel,
  });

  return {
    vehicleClass,
    vehicleModel,
    effectiveScheduledAt,
    availableUnits: classAvailability.availableUnits,
    fare,
  };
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

    const eligibleClasses = await prisma.vehicleClass.findMany({
      where: {
        isActive: true,
        maxPassengers: { gte: input.passengers },
        maxLuggage: { gte: input.luggage },
      },
      orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
      select: VEHICLE_CLASS_CATALOG_SELECT,
    });

    const availabilityByClassId = await evaluateFleetAvailability(
      prisma,
      eligibleClasses,
      window,
      now,
    );

    const classes: SearchVehicleClassDto[] = eligibleClasses.map(
      (vehicleClass) => {
        const classAvailability = availabilityByClassId.get(vehicleClass.id)!;
        const classFare = calculateVehicleFare({
          service: input.service,
          timing: input.timing,
          pickupLocation: input.pickupLocation,
          dropoffLocation: input.dropoffLocation,
          hours: input.hours,
          packageId: input.packageId,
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
                    packageId: input.packageId,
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
                    available:
                      classAvailability.modelAvailability.get(model.id) ??
                      false,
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
          eligibleForCapacity: true,
          available: classAvailability.classAvailable,
          availableUnits: classAvailability.availableUnits,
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
      distinctCurrencies.values().next().value ?? DEFAULT_CURRENCY;

    const hasAnyAvailable = classes.some((item) => item.available);
    const resultStatus = hasAnyAvailable ? "ready" : "empty";
    const emptyReason =
      classes.length === 0
        ? "capacity"
        : hasAnyAvailable
          ? null
          : "availability";

    return {
      resultStatus,
      emptyReason,
      pricingKind: input.packageId != null ? "fixedPackage" : "customQuote",
      packageId: input.packageId ?? null,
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

  return {
    searchVehicles,
    revalidateSelection,
  };
}

export type BookingQuoteService = ReturnType<typeof createBookingQuoteService>;
