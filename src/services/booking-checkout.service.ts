import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import type {
  BookingHoldStatus,
  BookingService,
  BookingTiming,
  PaymentStatus,
  PricingKind,
  TripLifecycleStatus,
  TripPaymentStatus,
  TripScope,
} from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import {
  createGuestHoldToken,
  generateReceiptReference,
  generateTripReference,
  verifyGuestHoldToken,
} from "../utils/references.js";
import type { CreateBookingHoldBody } from "../validators/booking.validator.js";
import {
  resolveAndValidateVehicleSelection,
  UUID_REGEX,
  type BookingDbClient,
} from "./booking-quote.service.js";
import {
  createSimulatedPaymentGateway,
  type PaymentGateway,
  type PaymentMethodInput,
  type SafeCardMetadata,
} from "./payment-gateway.service.js";

export const DEFAULT_HOLD_TTL_MS = 10 * 60 * 1000;
const MAX_REFERENCE_RETRIES = 3;

export interface BookingActor {
  userId: string | null;
  fullName?: string | null;
  guestHoldToken?: string | null;
}

export interface BookingHoldDto {
  id: string;
  scope: TripScope;
  organizationId: string | null;
  status: BookingHoldStatus;
  service: BookingService;
  timing: BookingTiming;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours: number | null;
  scheduledAt: string;
  passengers: number;
  luggage: number;
  pricingKind: PricingKind;
  packageId: string | null;
  quotedFareCents: number;
  currency: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  passengerName: string;
  passengerPhone: string | null;
  isAirportPickup: boolean;
  flightNumber: string | null;
  expiresAt: string;
  expiresInMs: number;
  vehicleClass: {
    id: string;
    slug: string;
    nameEn: string;
    nameAr: string;
    nameFr: string;
  };
  vehicleModel: {
    id: string;
    slug: string;
    displayName: string;
    priceDeltaCents: number;
  } | null;
  createdAt: string;
}

export interface CreateHoldResultDto {
  hold: BookingHoldDto;
  guestHoldToken: string | null;
}

export interface ReleaseHoldResultDto {
  id: string;
  status: "released" | "expired";
  releasedAt: string;
}

export interface CheckoutTripDto {
  id: string;
  reference: string;
  scope: TripScope;
  organizationId: string | null;
  requesterMemberId: string | null;
  requesterNameSnapshot: string | null;
  status: TripLifecycleStatus;
  paymentStatus: TripPaymentStatus;
  service: BookingService;
  timing: BookingTiming;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours: number | null;
  scheduledAt: string;
  bookedAt: string;
  vehicleClassSlug: string;
  vehicleClassName: string;
  vehicleModel: string | null;
  pricingKind: PricingKind;
  packageId: string | null;
  fareCents: number;
  currency: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  passengerName: string;
  passengerPhone: string | null;
  isAirportPickup: boolean;
  flightNumber: string | null;
}

export interface CheckoutPaymentDto {
  id: string;
  tripId: string;
  bookingHoldId: string | null;
  idempotencyKey: string;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  provider: string;
  providerReference: string | null;
  paidAt: string | null;
  card: SafeCardMetadata | null;
}

export interface CheckoutReceiptDto {
  id: string;
  tripId: string;
  paymentId: string;
  receiptReference: string;
  amountCents: number;
  currency: string;
  issuedAt: string;
  snapshot: Prisma.JsonValue;
}

export interface CheckoutResponseDto {
  bookingReference: string;
  confirmedAt: string;
  paymentStatus: "paid";
  idempotentReplay: boolean;
  trip: CheckoutTripDto;
  payment: CheckoutPaymentDto;
  receipt: CheckoutReceiptDto;
}

export interface CheckoutHoldInput {
  holdId: string;
  idempotencyKey: string;
  paymentMethod?: PaymentMethodInput;
  simulateOutcome?: "success" | "failure" | "cancellation";
}

export interface CheckoutHoldHttpResult {
  httpStatus: 200 | 201;
  data: CheckoutResponseDto;
}

export interface BookingCheckoutServiceOptions {
  now?: () => Date;
  holdTtlMs?: number;
  jwtSecret?: string;
  paymentGateway?: PaymentGateway;
  allowPaymentSimulation?: boolean;
}

const BOOKING_HOLD_BASE_SELECT = {
  id: true,
  userId: true,
  organizationId: true,
  service: true,
  timing: true,
  pickupLocation: true,
  dropoffLocation: true,
  hours: true,
  scheduledAt: true,
  passengersCount: true,
  luggageCount: true,
  vehicleClassId: true,
  vehicleModelId: true,
  pricingKind: true,
  packageId: true,
  quotedFareCents: true,
  currency: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  passengerName: true,
  passengerPhone: true,
  isAirportPickup: true,
  flightNumber: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BookingHoldSelect;

const HOLD_VEHICLE_CLASS_SELECT = {
  id: true,
  slug: true,
  nameEn: true,
  nameAr: true,
  nameFr: true,
} satisfies Prisma.VehicleClassSelect;

const HOLD_VEHICLE_MODEL_SELECT = {
  id: true,
  slug: true,
  displayName: true,
  priceDeltaCents: true,
} satisfies Prisma.VehicleModelSelect;

const HOLD_ORGANIZATION_SELECT = {
  id: true,
  name: true,
} satisfies Prisma.OrganizationSelect;

const HOLD_WITH_RELATIONS_SELECT = {
  ...BOOKING_HOLD_BASE_SELECT,
  vehicleClass: {
    select: HOLD_VEHICLE_CLASS_SELECT,
  },
  vehicleModel: {
    select: HOLD_VEHICLE_MODEL_SELECT,
  },
} satisfies Prisma.BookingHoldSelect;

type HoldWithRelationsRow = Prisma.BookingHoldGetPayload<{
  select: typeof HOLD_WITH_RELATIONS_SELECT;
}>;

const TRIP_DTO_SELECT = {
  id: true,
  reference: true,
  scope: true,
  organizationId: true,
  requesterMemberId: true,
  requesterNameSnapshot: true,
  status: true,
  paymentStatus: true,
  service: true,
  timing: true,
  pickupLocation: true,
  dropoffLocation: true,
  hours: true,
  scheduledAt: true,
  bookedAt: true,
  vehicleClassSlug: true,
  vehicleClassNameSnapshot: true,
  vehicleModelSnapshot: true,
  pricingKind: true,
  packageId: true,
  fareCents: true,
  currency: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  passengerName: true,
  passengerPhone: true,
  isAirportPickup: true,
  flightNumber: true,
} satisfies Prisma.TripSelect;

type TripDtoRow = Prisma.TripGetPayload<{
  select: typeof TRIP_DTO_SELECT;
}>;

const PAYMENT_DTO_SELECT = {
  id: true,
  tripId: true,
  bookingHoldId: true,
  idempotencyKey: true,
  amountCents: true,
  currency: true,
  status: true,
  provider: true,
  providerReference: true,
  paidAt: true,
} satisfies Prisma.PaymentSelect;

type PaymentDtoRow = Prisma.PaymentGetPayload<{
  select: typeof PAYMENT_DTO_SELECT;
}>;

const RECEIPT_DTO_SELECT = {
  id: true,
  tripId: true,
  paymentId: true,
  receiptReference: true,
  amountCents: true,
  currency: true,
  issuedAt: true,
  snapshotJson: true,
} satisfies Prisma.ReceiptSelect;

type ReceiptDtoRow = Prisma.ReceiptGetPayload<{
  select: typeof RECEIPT_DTO_SELECT;
}>;

interface ExistingPaymentRow extends PaymentDtoRow {
  bookingHold: {
    id: string;
    userId: string | null;
    contactEmail: string;
  } | null;
  trip: TripDtoRow | null;
  receipt: ReceiptDtoRow | null;
}

async function loadExistingPayment(
  db: BookingDbClient,
  idempotencyKey: string,
): Promise<ExistingPaymentRow | null> {
  const payment = await db.payment.findUnique({
    where: { idempotencyKey },
    select: PAYMENT_DTO_SELECT,
  });

  if (!payment) {
    return null;
  }

  const bookingHold = payment.bookingHoldId
    ? await db.bookingHold.findUnique({
        where: { id: payment.bookingHoldId },
        select: {
          id: true,
          userId: true,
          contactEmail: true,
        },
      })
    : null;

  const trip = payment.tripId
    ? await db.trip.findUnique({
        where: { id: payment.tripId },
        select: TRIP_DTO_SELECT,
      })
    : null;

  const receipt = payment.tripId
    ? await db.receipt.findUnique({
        where: { tripId: payment.tripId },
        select: RECEIPT_DTO_SELECT,
      })
    : null;

  return {
    ...payment,
    bookingHold,
    trip,
    receipt,
  };
}

function getPrismaErrorCode(err: unknown): string | null {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return null;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

function isSameHoldOwner(
  hold: { id: string; userId: string | null; contactEmail: string },
  actor: BookingActor,
  jwtSecret: string,
): boolean {
  if (hold.userId !== null) {
    return actor.userId !== null && actor.userId === hold.userId;
  }
  if (!actor.guestHoldToken) {
    return false;
  }
  return verifyGuestHoldToken(
    actor.guestHoldToken,
    hold.id,
    hold.contactEmail,
    jwtSecret,
  );
}

function assertHoldOwnership(
  hold: { id: string; userId: string | null; contactEmail: string },
  actor: BookingActor,
  jwtSecret: string,
): void {
  if (!isSameHoldOwner(hold, actor, jwtSecret)) {
    throw new AppError({
      statusCode: 403,
      code: "HOLD_FORBIDDEN",
      message: "You do not have permission to access this booking hold",
    });
  }
}

function mapHoldToDto(hold: HoldWithRelationsRow, now: Date): BookingHoldDto {
  const effectiveStatus: BookingHoldStatus =
    hold.status === "active" && hold.expiresAt.getTime() <= now.getTime()
      ? "expired"
      : hold.status;
  const expiresInMs =
    effectiveStatus === "active"
      ? Math.max(0, hold.expiresAt.getTime() - now.getTime())
      : 0;

  return {
    id: hold.id,
    scope: hold.organizationId ? "corporate" : "personal",
    organizationId: hold.organizationId,
    status: effectiveStatus,
    service: hold.service,
    timing: hold.timing,
    pickupLocation: hold.pickupLocation,
    dropoffLocation: hold.dropoffLocation,
    hours: hold.hours,
    scheduledAt: hold.scheduledAt.toISOString(),
    passengers: hold.passengersCount,
    luggage: hold.luggageCount,
    pricingKind: hold.pricingKind,
    packageId: hold.packageId,
    quotedFareCents: hold.quotedFareCents,
    currency: hold.currency.trim(),
    contactName: hold.contactName,
    contactEmail: hold.contactEmail,
    contactPhone: hold.contactPhone,
    passengerName: hold.passengerName,
    passengerPhone: hold.passengerPhone,
    isAirportPickup: hold.isAirportPickup,
    flightNumber: hold.flightNumber,
    expiresAt: hold.expiresAt.toISOString(),
    expiresInMs,
    vehicleClass: hold.vehicleClass,
    vehicleModel: hold.vehicleModel,
    createdAt: hold.createdAt.toISOString(),
  };
}

function extractCardFromReceiptSnapshot(
  snapshot: Prisma.JsonValue,
): SafeCardMetadata | null {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    return null;
  }
  const record = snapshot as Record<string, unknown>;
  const brand =
    typeof record.cardBrand === "string" ? record.cardBrand : undefined;
  const last4 =
    typeof record.cardLast4 === "string" ? record.cardLast4 : undefined;
  if (!brand || !last4) {
    return null;
  }
  return { brand, last4 };
}

function buildCheckoutResponseDto(
  trip: TripDtoRow,
  payment: PaymentDtoRow,
  receipt: ReceiptDtoRow,
  card: SafeCardMetadata | null,
  idempotentReplay: boolean,
): CheckoutResponseDto {
  const confirmedAt = (payment.paidAt ?? trip.bookedAt).toISOString();

  return {
    bookingReference: trip.reference,
    confirmedAt,
    paymentStatus: "paid",
    idempotentReplay,
    trip: {
      id: trip.id,
      reference: trip.reference,
      scope: trip.scope,
      organizationId: trip.organizationId,
      requesterMemberId: trip.requesterMemberId,
      requesterNameSnapshot: trip.requesterNameSnapshot,
      status: trip.status,
      paymentStatus: trip.paymentStatus,
      service: trip.service,
      timing: trip.timing,
      pickupLocation: trip.pickupLocation,
      dropoffLocation: trip.dropoffLocation,
      hours: trip.hours,
      scheduledAt: trip.scheduledAt.toISOString(),
      bookedAt: trip.bookedAt.toISOString(),
      vehicleClassSlug: trip.vehicleClassSlug,
      vehicleClassName: trip.vehicleClassNameSnapshot,
      vehicleModel: trip.vehicleModelSnapshot,
      pricingKind: trip.pricingKind,
      packageId: trip.packageId,
      fareCents: trip.fareCents,
      currency: trip.currency.trim(),
      contactName: trip.contactName,
      contactEmail: trip.contactEmail,
      contactPhone: trip.contactPhone,
      passengerName: trip.passengerName,
      passengerPhone: trip.passengerPhone,
      isAirportPickup: trip.isAirportPickup,
      flightNumber: trip.flightNumber,
    },
    payment: {
      id: payment.id,
      tripId: trip.id,
      bookingHoldId: payment.bookingHoldId,
      idempotencyKey: payment.idempotencyKey,
      amountCents: payment.amountCents,
      currency: payment.currency.trim(),
      status: payment.status,
      provider: payment.provider,
      providerReference: payment.providerReference,
      paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
      card,
    },
    receipt: {
      id: receipt.id,
      tripId: receipt.tripId,
      paymentId: receipt.paymentId,
      receiptReference: receipt.receiptReference,
      amountCents: receipt.amountCents,
      currency: receipt.currency.trim(),
      issuedAt: receipt.issuedAt.toISOString(),
      snapshot: receipt.snapshotJson,
    },
  };
}

type CheckoutTxOutcome =
  | { outcome: "created_success"; payload: CheckoutResponseDto }
  | { outcome: "replayed_success"; payload: CheckoutResponseDto }
  | { outcome: "expired" }
  | { outcome: "payment_failed"; failureMessage: string }
  | { outcome: "payment_cancelled"; failureMessage: string };

function evaluateExistingPayment(
  existingPayment: ExistingPaymentRow,
  input: CheckoutHoldInput,
  actor: BookingActor,
  jwtSecret: string,
): CheckoutTxOutcome {
  if (existingPayment.bookingHoldId !== input.holdId) {
    throw new AppError({
      statusCode: 409,
      code: "IDEMPOTENCY_CONFLICT",
      message: "Idempotency-Key was already used for a different booking hold",
    });
  }

  if (
    !existingPayment.bookingHold ||
    !isSameHoldOwner(existingPayment.bookingHold, actor, jwtSecret)
  ) {
    throw new AppError({
      statusCode: 409,
      code: "IDEMPOTENCY_CONFLICT",
      message: "Idempotency-Key belongs to a different caller",
    });
  }

  if (
    existingPayment.status === "succeeded" &&
    existingPayment.trip &&
    existingPayment.receipt
  ) {
    const recordedCard = extractCardFromReceiptSnapshot(
      existingPayment.receipt.snapshotJson,
    );
    if (
      input.paymentMethod?.last4 &&
      recordedCard?.last4 &&
      input.paymentMethod.last4 !== recordedCard.last4
    ) {
      throw new AppError({
        statusCode: 409,
        code: "IDEMPOTENCY_CONFLICT",
        message: "Idempotency-Key payload does not match original payment",
      });
    }
    if (
      input.paymentMethod?.brand &&
      recordedCard?.brand &&
      input.paymentMethod.brand !== recordedCard.brand
    ) {
      throw new AppError({
        statusCode: 409,
        code: "IDEMPOTENCY_CONFLICT",
        message: "Idempotency-Key payload does not match original payment",
      });
    }

    return {
      outcome: "replayed_success",
      payload: buildCheckoutResponseDto(
        existingPayment.trip,
        existingPayment,
        existingPayment.receipt,
        recordedCard,
        true,
      ),
    };
  }

  if (existingPayment.status === "failed") {
    return {
      outcome: "payment_failed",
      failureMessage: "Payment was declined by the payment provider",
    };
  }

  if (existingPayment.status === "cancelled") {
    return {
      outcome: "payment_cancelled",
      failureMessage: "Payment was cancelled before completion",
    };
  }

  throw new AppError({
    statusCode: 409,
    code: "IDEMPOTENCY_CONFLICT",
    message: "A payment with this Idempotency-Key is already in progress",
  });
}

function finalizeCheckoutOutcome(
  txOutcome: CheckoutTxOutcome,
): CheckoutHoldHttpResult {
  switch (txOutcome.outcome) {
    case "created_success":
      return { httpStatus: 201, data: txOutcome.payload };
    case "replayed_success":
      return { httpStatus: 200, data: txOutcome.payload };
    case "expired":
      throw new AppError({
        statusCode: 410,
        code: "HOLD_EXPIRED",
        message: "Booking hold has expired; please create a new hold",
      });
    case "payment_failed":
      throw new AppError({
        statusCode: 402,
        code: "PAYMENT_FAILED",
        message: txOutcome.failureMessage,
      });
    case "payment_cancelled":
      throw new AppError({
        statusCode: 409,
        code: "PAYMENT_CANCELLED",
        message: txOutcome.failureMessage,
      });
  }
}

export function createBookingCheckoutService(
  options: BookingCheckoutServiceOptions = {},
) {
  const getNow = options.now ?? (() => new Date());
  const holdTtlMs = options.holdTtlMs ?? DEFAULT_HOLD_TTL_MS;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const paymentGateway =
    options.paymentGateway ??
    createSimulatedPaymentGateway({
      allowSimulation: options.allowPaymentSimulation,
    });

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

    const now = getNow();

    const createdHold = await prisma.$transaction(async (tx) => {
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
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM vehicle_classes WHERE id = ${targetClass.id}::uuid FOR UPDATE
      `;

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
          contactEmail: input.contactEmail,
          contactPhone: input.contactPhone,
          passengerName,
          passengerPhone: input.passengerPhone ?? null,
          isAirportPickup: input.isAirportPickup,
          flightNumber,
          status: "active",
          expiresAt,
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

      return hydratedHold;
    });

    const guestHoldToken =
      resolvedUserId === null
        ? createGuestHoldToken(
            createdHold.id,
            createdHold.contactEmail,
            jwtSecret,
          )
        : null;

    return {
      hold: mapHoldToDto(createdHold, now),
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

    if (!hold) {
      throw new AppError({
        statusCode: 404,
        code: "HOLD_NOT_FOUND",
        message: "Booking hold was not found",
      });
    }

    assertHoldOwnership(hold, actor, jwtSecret);

    return { hold: mapHoldToDto(hold, now) };
  }

  async function releaseHold(
    holdId: string,
    actor: BookingActor,
  ): Promise<ReleaseHoldResultDto> {
    const now = getNow();

    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM booking_holds WHERE id = ${holdId}::uuid FOR UPDATE
      `;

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

      if (!hold) {
        throw new AppError({
          statusCode: 404,
          code: "HOLD_NOT_FOUND",
          message: "Booking hold was not found",
        });
      }

      assertHoldOwnership(hold, actor, jwtSecret);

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

  async function checkoutHold(
    input: CheckoutHoldInput,
    actor: BookingActor,
  ): Promise<CheckoutHoldHttpResult> {
    const now = getNow();

    for (let attempt = 1; attempt <= MAX_REFERENCE_RETRIES; attempt += 1) {
      try {
        const txOutcome = await prisma.$transaction(
          async (tx): Promise<CheckoutTxOutcome> => {
            // Serialize concurrent checkout attempts against the same hold row.
            await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM booking_holds WHERE id = ${input.holdId}::uuid FOR UPDATE
            `;

            const existingPayment = await loadExistingPayment(
              tx,
              input.idempotencyKey,
            );

            if (existingPayment) {
              return evaluateExistingPayment(
                existingPayment,
                input,
                actor,
                jwtSecret,
              );
            }

            const hold = await tx.bookingHold.findUnique({
              where: { id: input.holdId },
              select: BOOKING_HOLD_BASE_SELECT,
            });

            if (!hold) {
              throw new AppError({
                statusCode: 404,
                code: "HOLD_NOT_FOUND",
                message: "Booking hold was not found",
              });
            }

            assertHoldOwnership(hold, actor, jwtSecret);

            if (hold.status === "consumed") {
              throw new AppError({
                statusCode: 409,
                code: "HOLD_ALREADY_CONSUMED",
                message: "Booking hold has already been consumed",
              });
            }

            if (hold.status === "released") {
              throw new AppError({
                statusCode: 409,
                code: "HOLD_RELEASED",
                message: "Booking hold has been released",
              });
            }

            if (hold.status === "expired") {
              return { outcome: "expired" };
            }

            if (hold.expiresAt.getTime() <= now.getTime()) {
              await tx.bookingHold.update({
                where: { id: hold.id },
                data: { status: "expired" },
              });
              return { outcome: "expired" };
            }

            const vehicleClass = await tx.vehicleClass.findUniqueOrThrow({
              where: { id: hold.vehicleClassId },
              select: HOLD_VEHICLE_CLASS_SELECT,
            });

            const vehicleModel = hold.vehicleModelId
              ? await tx.vehicleModel.findUnique({
                  where: { id: hold.vehicleModelId },
                  select: HOLD_VEHICLE_MODEL_SELECT,
                })
              : null;

            const organization = hold.organizationId
              ? await tx.organization.findUnique({
                  where: { id: hold.organizationId },
                  select: HOLD_ORGANIZATION_SELECT,
                })
              : null;

            let scope: TripScope = "personal";
            let organizationId: string | null = null;
            let requesterMemberId: string | null = null;
            let requesterNameSnapshot: string | null = null;

            if (hold.organizationId !== null) {
              if (!actor.userId) {
                throw new AppError({
                  statusCode: 401,
                  code: "UNAUTHORIZED",
                  message: "Authentication is required for corporate checkout",
                });
              }

              const activeMembership = await tx.organizationMember.findFirst({
                where: {
                  organizationId: hold.organizationId,
                  userId: actor.userId,
                  status: "active",
                },
                select: {
                  id: true,
                  displayName: true,
                },
              });

              if (!activeMembership) {
                throw new AppError({
                  statusCode: 403,
                  code: "CORPORATE_MEMBERSHIP_REQUIRED",
                  message:
                    "Active corporate membership is required to complete corporate checkout",
                });
              }

              scope = "corporate";
              organizationId = hold.organizationId;
              requesterMemberId = activeMembership.id;
              requesterNameSnapshot =
                activeMembership.displayName ??
                actor.fullName ??
                hold.contactName;
            }

            const currency = hold.currency.trim();
            const chargeResult = await paymentGateway.charge({
              holdId: hold.id,
              amountCents: hold.quotedFareCents,
              currency,
              idempotencyKey: input.idempotencyKey,
              paymentMethod: input.paymentMethod,
              simulateOutcome: input.simulateOutcome,
            });

            if (
              chargeResult.status === "failed" ||
              chargeResult.status === "cancelled"
            ) {
              await tx.payment.create({
                data: {
                  tripId: null,
                  bookingHoldId: hold.id,
                  idempotencyKey: input.idempotencyKey,
                  amountCents: hold.quotedFareCents,
                  currency,
                  status: chargeResult.status,
                  provider: chargeResult.provider,
                  providerReference: chargeResult.providerReference,
                  paidAt: null,
                },
              });

              return chargeResult.status === "failed"
                ? {
                    outcome: "payment_failed",
                    failureMessage:
                      chargeResult.failureMessage ??
                      "Payment was declined by the payment provider",
                  }
                : {
                    outcome: "payment_cancelled",
                    failureMessage:
                      chargeResult.failureMessage ??
                      "Payment was cancelled before completion",
                  };
            }

            const consumed = await tx.bookingHold.updateMany({
              where: {
                id: hold.id,
                status: "active",
              },
              data: {
                status: "consumed",
              },
            });

            if (consumed.count !== 1) {
              throw new AppError({
                statusCode: 409,
                code: "HOLD_ALREADY_CONSUMED",
                message: "Booking hold has already been consumed",
              });
            }

            const tripReference = generateTripReference(now);
            const receiptReference = generateReceiptReference(now);
            const vehicleModelSnapshot = vehicleModel?.displayName ?? null;

            const trip = await tx.trip.create({
              data: {
                reference: tripReference,
                scope,
                bookingHoldId: hold.id,
                userId: hold.userId,
                organizationId,
                requesterMemberId,
                service: hold.service,
                timing: hold.timing,
                status: "booked",
                paymentStatus: "paid",
                pickupLocation: hold.pickupLocation,
                dropoffLocation: hold.dropoffLocation,
                hours: hold.hours,
                scheduledAt: hold.scheduledAt,
                bookedAt: now,
                vehicleClassId: hold.vehicleClassId,
                vehicleModelId: hold.vehicleModelId,
                vehicleClassSlug: vehicleClass.slug,
                vehicleClassNameSnapshot: vehicleClass.nameEn,
                vehicleModelSnapshot,
                pricingKind: hold.pricingKind,
                packageId: hold.packageId,
                fareCents: hold.quotedFareCents,
                currency,
                requesterNameSnapshot,
                contactName: hold.contactName,
                contactEmail: hold.contactEmail,
                contactPhone: hold.contactPhone,
                passengerName: hold.passengerName,
                passengerPhone: hold.passengerPhone,
                isAirportPickup: hold.isAirportPickup,
                flightNumber: hold.flightNumber,
              },
              select: TRIP_DTO_SELECT,
            });

            const payment = await tx.payment.create({
              data: {
                tripId: trip.id,
                bookingHoldId: hold.id,
                idempotencyKey: input.idempotencyKey,
                amountCents: hold.quotedFareCents,
                currency,
                status: "succeeded",
                provider: chargeResult.provider,
                providerReference: chargeResult.providerReference,
                paidAt: now,
              },
              select: PAYMENT_DTO_SELECT,
            });

            const receiptSnapshot: Prisma.InputJsonObject = {
              tripReference: trip.reference,
              receiptReference,
              scope: trip.scope,
              organizationName: organization?.name ?? null,
              requesterName: requesterNameSnapshot,
              passengerName: trip.passengerName,
              contactName: trip.contactName,
              contactEmail: trip.contactEmail,
              contactPhone: trip.contactPhone,
              pickupLocation: trip.pickupLocation,
              dropoffLocation: trip.dropoffLocation,
              hours: trip.hours,
              service: trip.service,
              timing: trip.timing,
              scheduledAt: trip.scheduledAt.toISOString(),
              bookedAt: trip.bookedAt.toISOString(),
              vehicleClass: trip.vehicleClassNameSnapshot,
              vehicleClassSlug: trip.vehicleClassSlug,
              vehicleModel: trip.vehicleModelSnapshot,
              pricingKind: trip.pricingKind,
              packageId: trip.packageId,
              amountCents: trip.fareCents,
              currency,
              paymentStatus: "paid",
              provider: payment.provider,
              providerReference: payment.providerReference,
              cardBrand: chargeResult.card?.brand ?? null,
              cardLast4: chargeResult.card?.last4 ?? null,
            };

            const receipt = await tx.receipt.create({
              data: {
                tripId: trip.id,
                paymentId: payment.id,
                receiptReference,
                amountCents: hold.quotedFareCents,
                currency,
                issuedAt: now,
                snapshotJson: receiptSnapshot,
              },
              select: RECEIPT_DTO_SELECT,
            });

            return {
              outcome: "created_success",
              payload: buildCheckoutResponseDto(
                trip,
                payment,
                receipt,
                chargeResult.card,
                false,
              ),
            };
          },
        );

        return finalizeCheckoutOutcome(txOutcome);
      } catch (err) {
        if (getPrismaErrorCode(err) !== "P2002") {
          throw err;
        }

        const existingPayment = await loadExistingPayment(
          prisma,
          input.idempotencyKey,
        );

        if (existingPayment) {
          return finalizeCheckoutOutcome(
            evaluateExistingPayment(existingPayment, input, actor, jwtSecret),
          );
        }

        if (attempt === MAX_REFERENCE_RETRIES) {
          throw err;
        }
      }
    }

    throw new AppError({
      statusCode: 500,
      jsendStatus: "error",
      code: "CHECKOUT_REFERENCE_EXHAUSTED",
      message: "Unable to generate unique booking references",
    });
  }

  return {
    createHold,
    getHold,
    releaseHold,
    checkoutHold,
  };
}

export type BookingCheckoutService = ReturnType<
  typeof createBookingCheckoutService
>;
