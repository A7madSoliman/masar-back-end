import { prisma } from "../../config/prisma.js";
import type { TripScope } from "../../generated/prisma/enums.js";
import { AppError } from "../../utils/app-error.js";
import {
  formatReceiptReference,
  formatTripReference,
  MAX_REFERENCE_SEQUENCE,
  receiptReferenceCounterScope,
  tripReferenceCounterScope,
} from "../../utils/references.js";
import type { PaymentChargeResult } from "../payment-gateway.service.js";
import {
  buildCheckoutRequestFingerprint,
  createCorporateMembershipRequiredError,
  createHoldAlreadyConsumedError,
  createHoldNotFoundError,
  createHoldReleasedError,
  createPaymentGatewayUnavailableError,
  createPaymentInProgressError,
  createReferenceExhaustedError,
  evaluateExistingPayment,
  finalizeCheckoutOutcome,
  loadExistingPayment,
  logPaymentGatewayError,
  logPaymentReconciliationRequired,
  mapNonSuccessChargeOutcome,
  resolveCheckoutP2002Error,
  resolveStage3FailureReason,
} from "./booking-checkout-idempotency.js";
import {
  BOOKING_HOLD_BASE_SELECT,
  buildCheckoutResponseDto,
  buildPendingPaymentCreateData,
  buildReceiptSnapshotJson,
  buildTripCreateData,
  computeInFlightGraceExpiry,
  HOLD_ORGANIZATION_SELECT,
  HOLD_VEHICLE_CLASS_SELECT,
  HOLD_VEHICLE_MODEL_SELECT,
  incrementReferenceCounter,
  isSameHoldOwner,
  lockBookingHoldRow,
  lockVehicleClassRow,
  PAYMENT_DTO_SELECT,
  RECEIPT_DTO_SELECT,
  TRIP_DTO_SELECT,
} from "./booking-checkout.selects.js";
import type {
  BookingActor,
  CheckoutHoldActionOptions,
  CheckoutHoldHttpResult,
  CheckoutHoldInput,
  CheckoutStage1Result,
  CheckoutTxOutcome,
} from "./booking-checkout.types.js";

export function createCheckoutHoldAction(options: CheckoutHoldActionOptions) {
  const { getNow, holdTtlMs, jwtSecret, paymentGateway } = options;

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
            throw createHoldAlreadyConsumedError();
          }

          if (hold.status === "released") {
            throw createHoldReleasedError();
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
              throw createCorporateMembershipRequiredError(
                "Active corporate membership is required to complete corporate checkout",
              );
            }
          }

          const graceExpiresAt = computeInFlightGraceExpiry(
            hold,
            now,
            holdTtlMs,
          );

          const pendingIntent = await tx.payment.create({
            data: buildPendingPaymentCreateData({
              hold,
              idempotencyKey: input.idempotencyKey,
              requestFingerprint,
            }),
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
      throw resolveCheckoutP2002Error(err) ?? err;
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
      throw createPaymentGatewayUnavailableError();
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

      return finalizeCheckoutOutcome(mapNonSuccessChargeOutcome(chargeResult));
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
              select: { id: true, displayName: true },
            });

            if (!activeMembership) {
              throw createCorporateMembershipRequiredError(
                "Active corporate membership is required to complete corporate checkout",
              );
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
            where: { id: hold.id, status: "active" },
            data: { status: "consumed" },
          });

          if (consumed.count !== 1) {
            throw createHoldAlreadyConsumedError();
          }

          const currency = hold.currency.trim();
          const trip = await tx.trip.create({
            data: buildTripCreateData({
              hold,
              tripReference,
              scope,
              organizationId,
              requesterMemberId,
              requesterNameSnapshot,
              vehicleClass,
              vehicleModel,
              currency,
              now,
            }),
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

          const receipt = await tx.receipt.create({
            data: {
              tripId: trip.id,
              paymentId: payment.id,
              receiptReference,
              amountCents: hold.quotedFareCents,
              currency,
              issuedAt: now,
              snapshotJson: buildReceiptSnapshotJson({
                trip,
                payment,
                receiptReference,
                organizationName,
                requesterNameSnapshot,
                currency,
                card: chargeResult.card,
              }),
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

      logPaymentReconciliationRequired({
        paymentId: stage1.pendingPaymentId,
        holdId: input.holdId,
        provider: chargeResult.provider,
        providerReference: chargeResult.providerReference,
        amountCents: stage1.amountCents,
        currency: stage1.currency,
        reason: resolveStage3FailureReason(err),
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
    checkoutHold,
  };
}
