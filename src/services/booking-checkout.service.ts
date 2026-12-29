import { env } from "../config/env.js";
import {
  DEFAULT_HOLD_TTL_MS,
  MAX_ACTIVE_HOLDS_PER_ACTOR,
} from "./booking/booking-checkout.types.js";
import type { BookingCheckoutServiceOptions } from "./booking/booking-checkout.types.js";
import { createBookingHoldsActions } from "./booking/booking-holds.service.js";
import { createCheckoutHoldAction } from "./booking/booking-payment-execution.service.js";
import { createSimulatedPaymentGateway } from "./payment-gateway.service.js";

export {
  DEFAULT_HOLD_TTL_MS,
  IN_FLIGHT_HOLD_GRACE_MS,
  MAX_ACTIVE_HOLDS_PER_ACTOR,
} from "./booking/booking-checkout.types.js";
export type {
  BookingActor,
  BookingCheckoutServiceOptions,
  BookingHoldDto,
  CheckoutHoldHttpResult,
  CheckoutHoldInput,
  CheckoutPaymentDto,
  CheckoutReceiptDto,
  CheckoutResponseDto,
  CheckoutTripDto,
  CreateHoldResultDto,
  ReleaseHoldResultDto,
} from "./booking/booking-checkout.types.js";
export {
  buildCheckoutRequestFingerprint,
  resolveCheckoutP2002Error,
} from "./booking/booking-checkout-idempotency.js";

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

  return {
    ...createBookingHoldsActions({
      getNow,
      holdTtlMs,
      maxActiveHoldsPerActor,
      jwtSecret,
    }),
    ...createCheckoutHoldAction({
      getNow,
      holdTtlMs,
      jwtSecret,
      paymentGateway,
    }),
  };
}

export type BookingCheckoutService = ReturnType<
  typeof createBookingCheckoutService
>;
