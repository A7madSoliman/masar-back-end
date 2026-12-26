import type { RequestHandler } from "express";
import { getValidatedBody } from "../middlewares/validate.middleware.js";
import type { BookingQuoteService } from "../services/booking-quote.service.js";
import { jsendSuccess } from "../utils/jsend.js";
import type {
  BookingRevalidateBody,
  BookingSearchBody,
} from "../validators/booking.validator.js";

export interface BookingControllerOptions {
  bookingQuoteService: BookingQuoteService;
}

export function createBookingController(options: BookingControllerOptions) {
  const { bookingQuoteService } = options;

  const search: RequestHandler = async (req, res) => {
    const body = getValidatedBody<BookingSearchBody>(req);
    const result = await bookingQuoteService.searchVehicles(body);
    res.status(200).json(jsendSuccess(result));
  };

  const revalidate: RequestHandler = async (req, res) => {
    const body = getValidatedBody<BookingRevalidateBody>(req);
    const result = await bookingQuoteService.revalidateSelection(body);
    res.status(200).json(jsendSuccess(result));
  };

  return {
    search,
    revalidate,
  };
}
