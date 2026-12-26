import { Router } from "express";
import { createBookingController } from "../controllers/booking.controller.js";
import { validateRequest } from "../middlewares/validate.middleware.js";
import { createBookingQuoteService } from "../services/booking-quote.service.js";
import {
  bookingRevalidateBodySchema,
  bookingSearchBodySchema,
} from "../validators/booking.validator.js";

export interface BookingRouterOptions {
  now?: () => Date;
}

export function createBookingRouter(
  options: BookingRouterOptions = {},
): Router {
  const bookingQuoteService = createBookingQuoteService({
    now: options.now,
  });
  const controller = createBookingController({ bookingQuoteService });

  const router = Router();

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

  return router;
}

export const bookingRouter = createBookingRouter();
