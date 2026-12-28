import crypto from "node:crypto";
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
  formatReceiptReference,
  formatTripReference,
  MAX_REFERENCE_SEQUENCE,
  receiptReferenceCounterScope,
  tripReferenceCounterScope,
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
  type PaymentChargeResult,
  type PaymentGateway,
  type PaymentMethodInput,
  type SafeCardMetadata,
} from "./payment-gateway.service.js";

export const DEFAULT_HOLD_TTL_MS = 10 * 60 * 1000;
export const IN_FLIGHT_HOLD_GRACE_MS = 2 * 60 * 1000;
export const MAX_ACTIVE_HOLDS_PER_ACTOR = 5;
const PENDING_PAYMENT_PROVIDER = "pending";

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
  maxActiveHoldsPerActor?: number;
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
  requestFingerprint: true,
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

function createHoldNotFoundError(): AppError {
  return new AppError({
    statusCode: 404,
    code: "HOLD_NOT_FOUND",
    message: "Booking hold was not found",
  });
}

function createIdempotencyConflictError(message: string): AppError {
  return new AppError({
    statusCode: 409,
    code: "IDEMPOTENCY_CONFLICT",
    message,
  });
}

function createPaymentInProgressError(): AppError {
  return new AppError({
    statusCode: 409,
    code: "PAYMENT_IN_PROGRESS",
    message:
      "A payment for this booking hold is already in progress; retry shortly",
  });
}

function createPaymentReconciliationPendingError(): AppError {
  return new AppError({
    statusCode: 409,
    code: "PAYMENT_RECONCILIATION_PENDING",
    message:
      "Payment was captured after the booking hold expired or was released; reconciliation is pending",
  });
}

function createReferenceExhaustedError(): AppError {
  return new AppError({
    statusCode: 503,
    jsendStatus: "error",
    code: "CHECKOUT_REFERENCE_EXHAUSTED",
    message: "Unable to generate unique booking references",
  });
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

/**
 * Canonical SHA-256 fingerprint of the caller-controlled checkout payload
 * (hold, normalized payment metadata, hashed payment token, simulated outcome).
 * Raw payment tokens are never embedded in the fingerprint input or storage.
 */
export function buildCheckoutRequestFingerprint(
  input: CheckoutHoldInput,
): string {
  const paymentMethod = input.paymentMethod;
  const canonical = {
    holdId: input.holdId,
    paymentMethod: paymentMethod
      ? {
          type: paymentMethod.type ?? "card",
          brand: paymentMethod.brand?.trim().toLowerCase() ?? null,
          last4: paymentMethod.last4?.trim() ?? null,
          tokenHash: paymentMethod.token
            ? crypto
                .createHash("sha256")
                .update(paymentMethod.token.trim())
                .digest("hex")
            : null,
        }
      : null,
    simulateOutcome: input.simulateOutcome ?? null,
  };

  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

function constantTimeStringEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

interface PrismaP2002Details {
  constraintNames: string[];
}

function extractP2002Details(err: unknown): PrismaP2002Details | null {
  if (getPrismaErrorCode(err) !== "P2002") {
    return null;
  }

  const names = new Set<string>();
  const record = err as { meta?: unknown };
  const meta = record.meta;
  if (typeof meta === "object" && meta !== null) {
    const metaRecord = meta as Record<string, unknown>;
    if (Array.isArray(metaRecord.target)) {
      for (const item of metaRecord.target) {
        if (typeof item === "string") {
          names.add(item);
        }
      }
    } else if (typeof metaRecord.target === "string") {
      names.add(metaRecord.target);
    }

    const driverAdapterError = metaRecord.driverAdapterError;
    if (typeof driverAdapterError === "object" && driverAdapterError !== null) {
      const cause = (driverAdapterError as { cause?: unknown }).cause;
      if (typeof cause === "object" && cause !== null) {
        const constraint = (cause as { constraint?: unknown }).constraint;
        if (typeof constraint === "object" && constraint !== null) {
          const constraintRecord = constraint as {
            index?: unknown;
            name?: unknown;
            fields?: unknown;
          };
          if (typeof constraintRecord.index === "string") {
            names.add(constraintRecord.index);
          }
          if (typeof constraintRecord.name === "string") {
            names.add(constraintRecord.name);
          }
          if (Array.isArray(constraintRecord.fields)) {
            for (const field of constraintRecord.fields) {
              if (typeof field === "string") {
                names.add(field);
              }
            }
          }
        }
      }
    }
  }

  return { constraintNames: [...names] };
}

/**
 * Maps Stage-1 unique-constraint races to domain-specific 409 responses:
 * - `payments_idempotency_key_key` -> IDEMPOTENCY_CONFLICT
 * - `payments_booking_hold_id_pending_key` -> PAYMENT_IN_PROGRESS
 */
export function resolveCheckoutP2002Error(err: unknown): AppError | null {
  const details = extractP2002Details(err);
  if (!details) {
    return null;
  }

  const names = new Set(details.constraintNames);
  if (
    names.has("idempotency_key") ||
    names.has("payments_idempotency_key_key")
  ) {
    return createIdempotencyConflictError(
      "Idempotency-Key was already used by another checkout attempt",
    );
  }
  if (
    names.has("booking_hold_id") ||
    names.has("payments_booking_hold_id_pending_key")
  ) {
    return createPaymentInProgressError();
  }
  return null;
}

async function lockBookingHoldRow(
  tx: Prisma.TransactionClient,
  holdId: string,
): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM booking_holds WHERE id = ${holdId}::uuid FOR UPDATE
  `;
}

async function lockVehicleClassRow(
  tx: Prisma.TransactionClient,
  vehicleClassId: string,
): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM vehicle_classes WHERE id = ${vehicleClassId}::uuid FOR UPDATE
  `;
}

function logPaymentReconciliationRequired(details: {
  paymentId: string;
  holdId: string;
  provider: string;
  providerReference: string;
  amountCents: number;
  currency: string;
  reason: string;
  metadataPersisted: boolean;
}): void {
  console.error("Payment reconciliation required", {
    event: "payment_reconciliation_required",
    timestamp: new Date().toISOString(),
    paymentId: details.paymentId,
    holdId: details.holdId,
    provider: details.provider,
    providerReference: details.providerReference,
    amountCents: details.amountCents,
    currency: details.currency,
    reason: details.reason,
    metadataPersisted: details.metadataPersisted,
  });
}

function logPaymentGatewayError(details: {
  paymentId: string;
  holdId: string;
  error: unknown;
}): void {
  const errorName =
    details.error instanceof Error ? details.error.name : "UnknownError";
  const errorMessage =
    details.error instanceof Error
      ? details.error.message
      : "Unknown payment gateway failure";
  console.error("Payment gateway error", {
    event: "payment_gateway_error",
    timestamp: new Date().toISOString(),
    paymentId: details.paymentId,
    holdId: details.holdId,
    errorName,
    errorMessage,
  });
}

async function incrementReferenceCounter(
  tx: Prisma.TransactionClient,
  scope: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ value: number }>>`
    INSERT INTO "reference_counters" ("scope", "value", "updated_at")
    VALUES (${scope}, 1, NOW())
    ON CONFLICT ("scope") DO UPDATE
    SET "value" = "reference_counters"."value" + 1,
        "updated_at" = NOW()
    RETURNING "value"
  `;
  return rows[0]?.value ?? 0;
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
  | { outcome: "payment_in_progress" }
  | { outcome: "expired" }
  | { outcome: "released" }
  | { outcome: "reconciliation_pending"; reason: "expired" | "released" }
  | { outcome: "payment_failed"; failureMessage: string }
  | { outcome: "payment_cancelled"; failureMessage: string };

type CheckoutStage1Result =
  | { kind: "outcome"; outcome: CheckoutTxOutcome }
  | {
      kind: "proceed";
      pendingPaymentId: string;
      amountCents: number;
      currency: string;
    };

function evaluateExistingPayment(
  existingPayment: ExistingPaymentRow,
  input: CheckoutHoldInput,
  actor: BookingActor,
  jwtSecret: string,
  requestFingerprint: string,
): CheckoutTxOutcome {
  if (
    !existingPayment.bookingHold ||
    !isSameHoldOwner(existingPayment.bookingHold, actor, jwtSecret) ||
    existingPayment.bookingHoldId !== input.holdId
  ) {
    throw createIdempotencyConflictError(
      "Idempotency-Key was already used for a different checkout request",
    );
  }

  const storedFingerprint = existingPayment.requestFingerprint?.trim() ?? null;
  const recordedCard = existingPayment.receipt
    ? extractCardFromReceiptSnapshot(existingPayment.receipt.snapshotJson)
    : null;

  if (storedFingerprint !== null) {
    if (!constantTimeStringEquals(storedFingerprint, requestFingerprint)) {
      throw createIdempotencyConflictError(
        "Idempotency-Key payload does not match original payment",
      );
    }
  } else if (existingPayment.status === "succeeded") {
    // Legacy/seeded rows have no stored fingerprint; fall back to the safe card
    // metadata snapshot when available.
    if (
      input.paymentMethod?.last4 &&
      recordedCard?.last4 &&
      input.paymentMethod.last4 !== recordedCard.last4
    ) {
      throw createIdempotencyConflictError(
        "Idempotency-Key payload does not match original payment",
      );
    }
    if (
      input.paymentMethod?.brand &&
      recordedCard?.brand &&
      input.paymentMethod.brand !== recordedCard.brand
    ) {
      throw createIdempotencyConflictError(
        "Idempotency-Key payload does not match original payment",
      );
    }
  }

  if (existingPayment.status === "pending") {
    return { outcome: "payment_in_progress" };
  }

  if (
    existingPayment.status === "succeeded" &&
    existingPayment.trip &&
    existingPayment.receipt
  ) {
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

  throw createIdempotencyConflictError(
    "A payment with this Idempotency-Key is already in progress",
  );
}

function finalizeCheckoutOutcome(
  txOutcome: CheckoutTxOutcome,
): CheckoutHoldHttpResult {
  switch (txOutcome.outcome) {
    case "created_success":
      return { httpStatus: 201, data: txOutcome.payload };
    case "replayed_success":
      return { httpStatus: 200, data: txOutcome.payload };
    case "payment_in_progress":
      throw createPaymentInProgressError();
    case "expired":
      throw new AppError({
        statusCode: 410,
        code: "HOLD_EXPIRED",
        message: "Booking hold has expired; please create a new hold",
      });
    case "released":
      throw new AppError({
        statusCode: 409,
        code: "HOLD_RELEASED",
        message: "Booking hold has been released",
      });
    case "reconciliation_pending":
      throw createPaymentReconciliationPendingError();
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
  const maxActiveHoldsPerActor =
    options.maxActiveHoldsPerActor ?? MAX_ACTIVE_HOLDS_PER_ACTOR;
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
    const normalizedContactEmail = input.contactEmail.trim().toLowerCase();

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

  async function checkoutHold(
    input: CheckoutHoldInput,
    actor: BookingActor,
  ): Promise<CheckoutHoldHttpResult> {
    const requestFingerprint = buildCheckoutRequestFingerprint(input);

    // Stage 1 — short transaction: lock the hold row, validate ownership and
    // status, reject in-flight duplicates, reserve a pending payment intent,
    // and extend the hold expiry (never shortened) to cover gateway capture.
    let stage1: CheckoutStage1Result;
    try {
      stage1 = await prisma.$transaction(
        async (tx): Promise<CheckoutStage1Result> => {
          await lockBookingHoldRow(tx, input.holdId);
          const now = getNow();

          const existingPayment = await loadExistingPayment(
            tx,
            input.idempotencyKey,
          );
          if (existingPayment) {
            return {
              kind: "outcome",
              outcome: evaluateExistingPayment(
                existingPayment,
                input,
                actor,
                jwtSecret,
                requestFingerprint,
              ),
            };
          }

          const hold = await tx.bookingHold.findUnique({
            where: { id: input.holdId },
            select: BOOKING_HOLD_BASE_SELECT,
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
            throw new AppError({
              statusCode: 409,
              code: "HOLD_RELEASED",
              message: "Booking hold has been released",
            });
          }

          if (hold.status === "expired") {
            return { kind: "outcome", outcome: { outcome: "expired" } };
          }

          if (hold.expiresAt.getTime() <= now.getTime()) {
            await tx.bookingHold.update({
              where: { id: hold.id },
              data: { status: "expired" },
            });
            return { kind: "outcome", outcome: { outcome: "expired" } };
          }

          const inFlightPayment = await tx.payment.findFirst({
            where: { bookingHoldId: hold.id, status: "pending" },
            select: { id: true },
          });
          if (inFlightPayment) {
            throw createPaymentInProgressError();
          }

          if (hold.organizationId !== null) {
            // Reject non-members before reserving any payment intent or calling the PSP.
            const actorUserId = actor.userId;
            const activeMembership = actorUserId
              ? await tx.organizationMember.findFirst({
                  where: {
                    organizationId: hold.organizationId,
                    userId: actorUserId,
                    status: "active",
                  },
                  select: { id: true },
                })
              : null;
            if (!activeMembership) {
              throw new AppError({
                statusCode: 403,
                code: "CORPORATE_MEMBERSHIP_REQUIRED",
                message:
                  "Active corporate membership is required to complete corporate checkout",
              });
            }
          }

          const maxGraceExpiresAtMs =
            hold.createdAt.getTime() + holdTtlMs + IN_FLIGHT_HOLD_GRACE_MS;
          const graceExpiresAt = new Date(
            Math.max(
              hold.expiresAt.getTime(),
              Math.min(
                maxGraceExpiresAtMs,
                now.getTime() + IN_FLIGHT_HOLD_GRACE_MS,
              ),
            ),
          );

          const pendingIntent = await tx.payment.create({
            data: {
              tripId: null,
              bookingHoldId: hold.id,
              idempotencyKey: input.idempotencyKey,
              amountCents: hold.quotedFareCents,
              currency: hold.currency.trim(),
              status: "pending",
              provider: PENDING_PAYMENT_PROVIDER,
              providerReference: null,
              requestFingerprint,
              paidAt: null,
            },
            select: { id: true },
          });

          if (graceExpiresAt.getTime() > hold.expiresAt.getTime()) {
            await tx.bookingHold.update({
              where: { id: hold.id },
              data: { expiresAt: graceExpiresAt },
            });
          }

          return {
            kind: "proceed",
            pendingPaymentId: pendingIntent.id,
            amountCents: hold.quotedFareCents,
            currency: hold.currency.trim(),
          };
        },
      );
    } catch (err) {
      const mapped = resolveCheckoutP2002Error(err);
      if (mapped) {
        throw mapped;
      }
      throw err;
    }

    if (stage1.kind === "outcome") {
      return finalizeCheckoutOutcome(stage1.outcome);
    }

    // Stage 2 — call the payment gateway with NO database transaction or row
    // lock held. The pending payment row (and its unique partial index) prevents
    // concurrent retries from charging the same hold twice.
    let chargeResult: PaymentChargeResult;
    try {
      chargeResult = await paymentGateway.charge({
        holdId: input.holdId,
        amountCents: stage1.amountCents,
        currency: stage1.currency,
        idempotencyKey: input.idempotencyKey,
        paymentMethod: input.paymentMethod,
        simulateOutcome: input.simulateOutcome,
      });
    } catch (err) {
      logPaymentGatewayError({
        paymentId: stage1.pendingPaymentId,
        holdId: input.holdId,
        error: err,
      });
      // Ambiguous capture outcome: keep the pending payment row so retries
      // return 409 PAYMENT_IN_PROGRESS instead of charging again.
      throw new AppError({
        statusCode: 502,
        jsendStatus: "error",
        code: "PAYMENT_GATEWAY_UNAVAILABLE",
        message:
          "Payment provider is temporarily unavailable; the payment outcome is pending reconciliation",
      });
    }

    if (
      chargeResult.status === "failed" ||
      chargeResult.status === "cancelled"
    ) {
      await prisma.payment.updateMany({
        where: { id: stage1.pendingPaymentId, status: "pending" },
        data: {
          status: chargeResult.status,
          provider: chargeResult.provider,
          providerReference: chargeResult.providerReference,
          paidAt: null,
        },
      });

      return finalizeCheckoutOutcome(
        chargeResult.status === "failed"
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
            },
      );
    }

    // Stage 3 — short transaction: lock the hold, then vehicle_classes, then
    // the reference counters in strict acyclic order (hold -> vehicle_class ->
    // trip:YYYYMMDD -> receipt:YYYYMM), consume the hold, finalize the pending
    // payment, and create trip + receipt atomically.
    let txOutcome: CheckoutTxOutcome;
    try {
      txOutcome = await prisma.$transaction(
        async (tx): Promise<CheckoutTxOutcome> => {
          await lockBookingHoldRow(tx, input.holdId);

          const hold = await tx.bookingHold.findUnique({
            where: { id: input.holdId },
            select: BOOKING_HOLD_BASE_SELECT,
          });
          if (!hold || !isSameHoldOwner(hold, actor, jwtSecret)) {
            throw createHoldNotFoundError();
          }

          await lockVehicleClassRow(tx, hold.vehicleClassId);
          const now = getNow();

          const pendingPayment = await tx.payment.findUnique({
            where: { id: stage1.pendingPaymentId },
            select: { id: true, status: true, bookingHoldId: true },
          });
          if (
            !pendingPayment ||
            pendingPayment.status !== "pending" ||
            pendingPayment.bookingHoldId !== hold.id
          ) {
            throw createPaymentInProgressError();
          }

          if (
            hold.status !== "active" ||
            hold.expiresAt.getTime() <= now.getTime()
          ) {
            if (hold.status === "active") {
              await tx.bookingHold.update({
                where: { id: hold.id },
                data: { status: "expired" },
              });
            }
            // Capture already happened: keep the payment pending with the provider
            // reference for reconciliation/refund, and never fabricate confirmation.
            await tx.payment.update({
              where: { id: pendingPayment.id },
              data: {
                provider: chargeResult.provider,
                providerReference: chargeResult.providerReference,
              },
            });
            return {
              outcome: "reconciliation_pending",
              reason: hold.status === "released" ? "released" : "expired",
            };
          }

          let scope: TripScope = "personal";
          let organizationId: string | null = null;
          let requesterMemberId: string | null = null;
          let requesterNameSnapshot: string | null = null;
          let organizationName: string | null = null;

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

            const organization = await tx.organization.findUnique({
              where: { id: hold.organizationId },
              select: HOLD_ORGANIZATION_SELECT,
            });

            scope = "corporate";
            organizationId = hold.organizationId;
            requesterMemberId = activeMembership.id;
            requesterNameSnapshot =
              activeMembership.displayName ??
              actor.fullName ??
              hold.contactName;
            organizationName = organization?.name ?? null;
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

          // Strict lock order after the hold row: trip counter, then receipt counter.
          const tripSequence = await incrementReferenceCounter(
            tx,
            tripReferenceCounterScope(now),
          );
          if (tripSequence > MAX_REFERENCE_SEQUENCE) {
            throw createReferenceExhaustedError();
          }
          const receiptSequence = await incrementReferenceCounter(
            tx,
            receiptReferenceCounterScope(now),
          );
          if (receiptSequence > MAX_REFERENCE_SEQUENCE) {
            throw createReferenceExhaustedError();
          }

          const tripReference = formatTripReference(now, tripSequence);
          const receiptReference = formatReceiptReference(now, receiptSequence);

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

          const currency = hold.currency.trim();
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

          const payment = await tx.payment.update({
            where: { id: pendingPayment.id },
            data: {
              tripId: trip.id,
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
            organizationName,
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
    } catch (err) {
      // Finalization failed after a successful capture: persist the provider
      // reference on the still-pending payment for reconciliation/refund and
      // never invoke charge() again for this attempt.
      let metadataPersisted: boolean;
      try {
        const updated = await prisma.payment.updateMany({
          where: { id: stage1.pendingPaymentId, status: "pending" },
          data: {
            provider: chargeResult.provider,
            providerReference: chargeResult.providerReference,
          },
        });
        metadataPersisted = updated.count > 0;
      } catch {
        // Best-effort metadata update; the pending row already blocks re-charging.
        metadataPersisted = false;
      }

      const reason =
        err instanceof AppError
          ? err.code
          : (getPrismaErrorCode(err) ??
            (err instanceof Error ? err.name : "STAGE3_FINALIZATION_ERROR"));
      logPaymentReconciliationRequired({
        paymentId: stage1.pendingPaymentId,
        holdId: input.holdId,
        provider: chargeResult.provider,
        providerReference: chargeResult.providerReference,
        amountCents: stage1.amountCents,
        currency: stage1.currency,
        reason,
        metadataPersisted,
      });
      throw err;
    }

    if (txOutcome.outcome === "reconciliation_pending") {
      logPaymentReconciliationRequired({
        paymentId: stage1.pendingPaymentId,
        holdId: input.holdId,
        provider: chargeResult.provider,
        providerReference: chargeResult.providerReference,
        amountCents: stage1.amountCents,
        currency: stage1.currency,
        reason:
          txOutcome.reason === "released"
            ? "hold_released_during_capture"
            : "hold_expired_during_capture",
        metadataPersisted: true,
      });
    }

    return finalizeCheckoutOutcome(txOutcome);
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
