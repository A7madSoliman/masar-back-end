import crypto from "node:crypto";
import { AppError } from "../../utils/app-error.js";
import type { PaymentChargeResult } from "../payment-gateway.service.js";
import type { BookingDbClient } from "./booking-availability.js";
import {
  buildCheckoutResponseDto,
  extractCardFromReceiptSnapshot,
  isSameHoldOwner,
  PAYMENT_DTO_SELECT,
  RECEIPT_DTO_SELECT,
  TRIP_DTO_SELECT,
} from "./booking-checkout.selects.js";
import type {
  PaymentDtoRow,
  ReceiptDtoRow,
  TripDtoRow,
} from "./booking-checkout.selects.js";
import type {
  BookingActor,
  CheckoutHoldHttpResult,
  CheckoutHoldInput,
  CheckoutTxOutcome,
} from "./booking-checkout.types.js";

export interface ExistingPaymentRow extends PaymentDtoRow {
  bookingHold: {
    id: string;
    userId: string | null;
    contactEmail: string;
  } | null;
  trip: TripDtoRow | null;
  receipt: ReceiptDtoRow | null;
}

export async function loadExistingPayment(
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

export function getPrismaErrorCode(err: unknown): string | null {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return null;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export function createHoldNotFoundError(): AppError {
  return new AppError({
    statusCode: 404,
    code: "HOLD_NOT_FOUND",
    message: "Booking hold was not found",
  });
}

export function createIdempotencyConflictError(message: string): AppError {
  return new AppError({
    statusCode: 409,
    code: "IDEMPOTENCY_CONFLICT",
    message,
  });
}

export function createPaymentInProgressError(): AppError {
  return new AppError({
    statusCode: 409,
    code: "PAYMENT_IN_PROGRESS",
    message:
      "A payment for this booking hold is already in progress; retry shortly",
  });
}

export function createPaymentReconciliationPendingError(): AppError {
  return new AppError({
    statusCode: 409,
    code: "PAYMENT_RECONCILIATION_PENDING",
    message:
      "Payment was captured after the booking hold expired or was released; reconciliation is pending",
  });
}

export function createReferenceExhaustedError(): AppError {
  return new AppError({
    statusCode: 503,
    jsendStatus: "error",
    code: "CHECKOUT_REFERENCE_EXHAUSTED",
    message: "Unable to generate unique booking references",
  });
}

export function createHoldAlreadyConsumedError(): AppError {
  return new AppError({
    statusCode: 409,
    code: "HOLD_ALREADY_CONSUMED",
    message: "Booking hold has already been consumed",
  });
}

export function createHoldReleasedError(): AppError {
  return new AppError({
    statusCode: 409,
    code: "HOLD_RELEASED",
    message: "Booking hold has been released",
  });
}

export function createCorporateMembershipRequiredError(
  message: string,
): AppError {
  return new AppError({
    statusCode: 403,
    code: "CORPORATE_MEMBERSHIP_REQUIRED",
    message,
  });
}

export function createPaymentGatewayUnavailableError(): AppError {
  return new AppError({
    statusCode: 502,
    jsendStatus: "error",
    code: "PAYMENT_GATEWAY_UNAVAILABLE",
    message:
      "Payment provider is temporarily unavailable; the payment outcome is pending reconciliation",
  });
}

export function mapNonSuccessChargeOutcome(
  chargeResult: PaymentChargeResult,
): CheckoutTxOutcome {
  if (chargeResult.status === "failed") {
    return {
      outcome: "payment_failed",
      failureMessage:
        chargeResult.failureMessage ??
        "Payment was declined by the payment provider",
    };
  }
  return {
    outcome: "payment_cancelled",
    failureMessage:
      chargeResult.failureMessage ?? "Payment was cancelled before completion",
  };
}

export function resolveStage3FailureReason(err: unknown): string {
  if (err instanceof AppError) {
    return err.code;
  }
  return (
    getPrismaErrorCode(err) ??
    (err instanceof Error ? err.name : "STAGE3_FINALIZATION_ERROR")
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

export function logPaymentReconciliationRequired(details: {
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

export function logPaymentGatewayError(details: {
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

export function evaluateExistingPayment(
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

export function finalizeCheckoutOutcome(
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
