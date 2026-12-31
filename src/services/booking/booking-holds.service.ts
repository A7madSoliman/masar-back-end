import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import { createGuestHoldToken } from "../../utils/references.js";
import type { CreateBookingHoldBody } from "../../validators/booking.validator.js";
import {
  resolveAndValidateVehicleSelection,
  UUID_REGEX,
} from "./booking-availability.js";
import {
  createHoldNotFoundError,
  createPaymentInProgressError,
} from "./booking-checkout-idempotency.js";
import {
  BOOKING_HOLD_BASE_SELECT,
  HOLD_WITH_RELATIONS_SELECT,
  isSameHoldOwner,
  lockBookingHoldRow,
  lockVehicleClassRow,
  mapHoldToDto,
} from "./booking-checkout.selects.js";
import type { HoldWithRelationsRow } from "./booking-checkout.selects.js";
import type {
  BookingActor,
  BookingHoldDto,
  CreateHoldResultDto,
  ReleaseHoldResultDto,
} from "./booking-checkout.types.js";

export interface BookingHoldsActionsOptions {
  getNow: () => Date;
  holdTtlMs: number;
  maxActiveHoldsPerActor: number;
  jwtSecret: string;
}

export function createBookingHoldsActions(options: BookingHoldsActionsOptions) {
  const { getNow, holdTtlMs, maxActiveHoldsPerActor, jwtSecret } = options;

  async function createHold(
    input: CreateBookingHoldBody,
    actor: BookingActor,
  ): Promise<CreateHoldResultDto> {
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

    let resolvedOrganizationId: string | null = null;
    const resolvedUserId: string | null = actor.userId ?? null;

    const normalizedSessionEmail = actor.email?.trim().toLowerCase() ?? "";

    if (resolvedUserId !== null && normalizedSessionEmail.length === 0) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    // Authenticated bookings always use the verified session account email.
    // A client-supplied contactEmail is accepted by the schema for backward
    // compatibility but is never trusted as the authoritative booking email.
    const normalizedContactEmail =
      resolvedUserId !== null
        ? normalizedSessionEmail
        : input.contactEmail.trim().toLowerCase();

    if (input.scope === "corporate") {
      if (!actor.userId) {
        throw new AppError({
          statusCode: 401,
          code: "UNAUTHORIZED",
          message: "Authentication is required for corporate bookings",
        });
      }
      if (!input.organizationId) {
        throw new AppError({
          statusCode: 400,
          code: "VALIDATION_ERROR",
          message: "organizationId is required for corporate bookings",
          fields: {
            organizationId: [
              "organizationId is required for corporate bookings",
            ],
          },
        });
      }

      const activeMembership = await prisma.organizationMember.findFirst({
        where: {
          organizationId: input.organizationId,
          userId: actor.userId,
          status: "active",
        },
        select: { id: true },
      });

      if (!activeMembership) {
        throw new AppError({
          statusCode: 403,
          code: "CORPORATE_MEMBERSHIP_REQUIRED",
          message:
            "Active corporate membership is required for this organization",
        });
      }

      resolvedOrganizationId = input.organizationId;
    }

    const createdHoldResult = await prisma.$transaction(async (tx) => {
      // Serialize hold creation per actor (stable user id for authenticated
      // callers, normalized contact email for guests) so the active-hold cap
      // cannot be bypassed by concurrent requests.
      const actorLockKey =
        resolvedUserId !== null
          ? `hold-cap:user:${resolvedUserId}`
          : `hold-cap:guest:${normalizedContactEmail}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actorLockKey}, 0))`;

      if (resolvedOrganizationId !== null && resolvedUserId !== null) {
        const membership = await tx.organizationMember.findFirst({
          where: {
            organizationId: resolvedOrganizationId,
            userId: resolvedUserId,
            status: "active",
          },
          select: { id: true },
        });
        if (!membership) {
          throw new AppError({
            statusCode: 403,
            code: "CORPORATE_MEMBERSHIP_REQUIRED",
            message:
              "Active corporate membership is required for this organization",
          });
        }
      }

      const targetClass = await tx.vehicleClass.findUnique({
        where: UUID_REGEX.test(input.vehicleClassId)
          ? { id: input.vehicleClassId }
          : { slug: input.vehicleClassId },
        select: { id: true },
      });

      if (!targetClass) {
        throw new AppError({
          statusCode: 404,
          code: "VEHICLE_CLASS_NOT_FOUND",
          message: "Selected vehicle class was not found",
        });
      }

      // Serialize hold creation per vehicle class so concurrent requests cannot oversell the last unit.
      await lockVehicleClassRow(tx, targetClass.id);

      // Capture the authoritative timestamp only after acquiring the locks above.
      const now = getNow();

      const activeHoldCount = await tx.bookingHold.count({
        where: {
          status: "active",
          expiresAt: { gt: now },
          ...(resolvedUserId !== null
            ? { userId: resolvedUserId }
            : { userId: null, contactEmail: normalizedContactEmail }),
        },
      });
      if (activeHoldCount >= maxActiveHoldsPerActor) {
        throw new AppError({
          statusCode: 429,
          code: "TOO_MANY_ACTIVE_HOLDS",
          message: `You can hold at most ${maxActiveHoldsPerActor} active bookings at a time. Complete or release an existing hold first.`,
        });
      }

      const { vehicleClass, vehicleModel, effectiveScheduledAt, fare } =
        await resolveAndValidateVehicleSelection(tx, input, now);

      if (
        input.expectedFareCents !== undefined &&
        input.expectedFareCents !== fare.fareCents
      ) {
        throw new AppError({
          statusCode: 409,
          code: "FARE_CHANGED",
          message:
            "Quoted fare has changed; please revalidate before creating a hold",
        });
      }

      const expiresAt = new Date(now.getTime() + holdTtlMs);
      const passengerName =
        input.passengerName && input.passengerName.length > 0
          ? input.passengerName
          : input.contactName;
      const flightNumber =
        input.isAirportPickup &&
        input.flightNumber &&
        input.flightNumber.length > 0
          ? input.flightNumber.toUpperCase()
          : null;

      const holdRow = await tx.bookingHold.create({
        data: {
          userId: resolvedUserId,
          organizationId: resolvedOrganizationId,
          service: input.service,
          timing: input.timing,
          pickupLocation: input.pickupLocation,
          dropoffLocation:
            input.service === "hourly"
              ? (input.dropoffLocation ?? null)
              : (input.dropoffLocation ?? null),
          hours: input.service === "hourly" ? (input.hours ?? null) : null,
          scheduledAt: effectiveScheduledAt,
          passengersCount: input.passengers,
          luggageCount: input.luggage,
          vehicleClassId: vehicleClass.id,
          vehicleModelId: vehicleModel?.id ?? null,
          pricingKind: fare.pricingKind,
          packageId: fare.packageId,
          quotedFareCents: fare.fareCents,
          currency: fare.currency,
          contactName: input.contactName,
          contactEmail: normalizedContactEmail,
          contactPhone: input.contactPhone,
          passengerName,
          passengerPhone: input.passengerPhone ?? null,
          isAirportPickup: input.isAirportPickup,
          flightNumber,
          status: "active",
          expiresAt,
          createdAt: now,
        },
        select: BOOKING_HOLD_BASE_SELECT,
      });

      const hydratedHold: HoldWithRelationsRow = {
        ...holdRow,
        vehicleClass: {
          id: vehicleClass.id,
          slug: vehicleClass.slug,
          nameEn: vehicleClass.nameEn,
          nameAr: vehicleClass.nameAr,
          nameFr: vehicleClass.nameFr,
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

      return { hydratedHold, now };
    });

    const { hydratedHold: createdHold, now: createdAtNow } = createdHoldResult;
    const guestHoldToken =
      resolvedUserId === null
        ? createGuestHoldToken(
            createdHold.id,
            createdHold.contactEmail,
            jwtSecret,
          )
        : null;

    return {
      hold: mapHoldToDto(createdHold, createdAtNow),
      guestHoldToken,
    };
  }

  async function getHold(
    holdId: string,
    actor: BookingActor,
  ): Promise<{ hold: BookingHoldDto }> {
    const now = getNow();
    const hold = await prisma.bookingHold.findUnique({
      where: { id: holdId },
      select: HOLD_WITH_RELATIONS_SELECT,
    });

    if (!hold || !isSameHoldOwner(hold, actor, jwtSecret)) {
      // Unify nonexistent and unauthorized hold access to avoid an existence oracle.
      throw createHoldNotFoundError();
    }

    return { hold: mapHoldToDto(hold, now) };
  }

  async function releaseHold(
    holdId: string,
    actor: BookingActor,
  ): Promise<ReleaseHoldResultDto> {
    return prisma.$transaction(async (tx) => {
      await lockBookingHoldRow(tx, holdId);
      const now = getNow();

      const hold = await tx.bookingHold.findUnique({
        where: { id: holdId },
        select: {
          id: true,
          userId: true,
          contactEmail: true,
          status: true,
          expiresAt: true,
          updatedAt: true,
        },
      });

      if (!hold || !isSameHoldOwner(hold, actor, jwtSecret)) {
        throw createHoldNotFoundError();
      }

      if (hold.status === "consumed") {
        throw new AppError({
          statusCode: 409,
          code: "HOLD_ALREADY_CONSUMED",
          message: "Booking hold has already been consumed",
        });
      }

      if (hold.status === "released") {
        return {
          id: hold.id,
          status: "released" as const,
          releasedAt: hold.updatedAt.toISOString(),
        };
      }

      if (
        hold.status === "expired" ||
        hold.expiresAt.getTime() <= now.getTime()
      ) {
        if (hold.status === "active") {
          await tx.bookingHold.update({
            where: { id: hold.id },
            data: { status: "expired" },
          });
        }
        return {
          id: hold.id,
          status: "expired" as const,
          releasedAt: now.toISOString(),
        };
      }

      const pendingPayment = await tx.payment.findFirst({
        where: { bookingHoldId: hold.id, status: "pending" },
        select: { id: true },
      });
      if (pendingPayment) {
        throw createPaymentInProgressError();
      }

      await tx.bookingHold.update({
        where: { id: hold.id },
        data: { status: "released" },
      });

      return {
        id: hold.id,
        status: "released" as const,
        releasedAt: now.toISOString(),
      };
    });
  }

  return {
    createHold,
    getHold,
    releaseHold,
  };
}
