import { Router } from "express";
import { env } from "../config/env.js";
import { createBookingController } from "../controllers/booking.controller.js";
import { createOptionalAuthMiddleware } from "../middlewares/auth.middleware.js";
import {
  createBookingHoldRateLimiter,
  createBookingPaymentRateLimiter,
} from "../middlewares/rate-limit.middleware.js";
import { validateRequest } from "../middlewares/validate.middleware.js";
import { createBookingCheckoutService } from "../services/booking-checkout.service.js";
import { createBookingQuoteService } from "../services/booking-quote.service.js";
import type { PaymentGateway } from "../services/payment-gateway.service.js";
import {
  bookingCheckoutBodySchema,
  bookingHoldIdParamsSchema,
  bookingRevalidateBodySchema,
  bookingSearchBodySchema,
  createBookingHoldBodySchema,
} from "../validators/booking.validator.js";

export interface BookingRouterOptions {
  now?: () => Date;
  holdTtlMs?: number;
  maxActiveHoldsPerActor?: number;
  cookieName?: string;
  jwtSecret?: string;
  paymentGateway?: PaymentGateway;
  allowPaymentSimulation?: boolean;
  enableRateLimit?: boolean;
  rateLimitWindowMs?: number;
  bookingHoldLimit?: number;
  bookingPaymentLimit?: number;
}

export function createBookingRouter(
  options: BookingRouterOptions = {},
): Router {
  const enableRateLimit = options.enableRateLimit ?? env.NODE_ENV !== "test";
  const bookingQuoteService = createBookingQuoteService({
    now: options.now,
  });
  const bookingCheckoutService = createBookingCheckoutService({
    now: options.now,
    holdTtlMs: options.holdTtlMs,
    maxActiveHoldsPerActor: options.maxActiveHoldsPerActor,
    jwtSecret: options.jwtSecret,
    paymentGateway: options.paymentGateway,
    allowPaymentSimulation: options.allowPaymentSimulation,
  });
  const optionalAuth = createOptionalAuthMiddleware({
    cookieName: options.cookieName,
    jwtSecret: options.jwtSecret,
  });
  const controller = createBookingController({
    bookingQuoteService,
    bookingCheckoutService,
  });
  const holdRateLimiter = createBookingHoldRateLimiter(enableRateLimit, {
    windowMs: options.rateLimitWindowMs,
    limit: options.bookingHoldLimit,
  });
  const paymentRateLimiter = createBookingPaymentRateLimiter(enableRateLimit, {
    windowMs: options.rateLimitWindowMs,
    limit: options.bookingPaymentLimit,
  });

  const router = Router();

  router.get("/fleet-capacity", controller.getFleetCapacity);
  router.post(
    "/search",
    validateRequest({ body: bookingSearchBodySchema }),
    controller.search,
  );
  router.post(
    "/revalidate",
    validateRequest({ body: bookingRevalidateBodySchema }),
    controller.revalidate,
  );

  router.post(
    "/holds",
    holdRateLimiter,
    optionalAuth,
    validateRequest({ body: createBookingHoldBodySchema }),
    controller.createHold,
  );
  router.get(
    "/holds/:id",
    optionalAuth,
    validateRequest({ params: bookingHoldIdParamsSchema }),
    controller.getHold,
  );
  router.delete(
    "/holds/:id",
    optionalAuth,
    validateRequest({ params: bookingHoldIdParamsSchema }),
    controller.releaseHold,
  );

  router.post(
    "/payments",
    paymentRateLimiter,
    optionalAuth,
    validateRequest({ body: bookingCheckoutBodySchema }),
    controller.checkout,
  );
  router.post(
    "/checkout",
    paymentRateLimiter,
    optionalAuth,
    validateRequest({ body: bookingCheckoutBodySchema }),
    controller.checkout,
  );

  return router;
}

export const bookingRouter = createBookingRouter();
