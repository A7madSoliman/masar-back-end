import type { Request, RequestHandler, Response } from "express";
import {
  getValidatedBody,
  getValidatedParams,
} from "../middlewares/validate.middleware.js";
import type {
  BookingActor,
  BookingCheckoutService,
} from "../services/booking-checkout.service.js";
import type { BookingQuoteService } from "../services/booking-quote.service.js";
import { AppError } from "../utils/app-error.js";
import { jsendSuccess } from "../utils/jsend.js";
import {
  IDEMPOTENCY_KEY_REGEX,
  type BookingCheckoutBody,
  type BookingHoldIdParams,
  type BookingRevalidateBody,
  type BookingSearchBody,
  type CreateBookingHoldBody,
} from "../validators/booking.validator.js";

export interface BookingControllerOptions {
  bookingQuoteService: BookingQuoteService;
  bookingCheckoutService: BookingCheckoutService;
}

const BOOKING_FLEET_CAPACITY_CACHE_CONTROL =
  "public, max-age=0, s-maxage=30, stale-while-revalidate=60";

function buildBookingActor(
  req: Request,
  bodyGuestHoldToken?: string,
): BookingActor {
  const headerToken = req.header("X-Hold-Token")?.trim();
  const bodyToken = bodyGuestHoldToken?.trim();
  return {
    userId: req.user?.id ?? null,
    email: req.user?.email ?? null,
    fullName: req.user?.fullName ?? null,
    guestHoldToken:
      headerToken && headerToken.length > 0
        ? headerToken
        : bodyToken && bodyToken.length > 0
          ? bodyToken
          : null,
  };
}

function resolveIdempotencyKey(
  req: Request,
  bodyIdempotencyKey?: string,
): string {
  const headerKey = req.header("Idempotency-Key")?.trim();
  const bodyKey = bodyIdempotencyKey?.trim();

  if (headerKey && bodyKey && headerKey !== bodyKey) {
    throw new AppError({
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message:
        "Idempotency-Key header and body idempotencyKey must match when both are provided",
      fields: {
        idempotencyKey: ["Header and body Idempotency-Key values do not match"],
      },
    });
  }

  const resolved = headerKey || bodyKey || "";
  if (!IDEMPOTENCY_KEY_REGEX.test(resolved)) {
    throw new AppError({
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: "A valid Idempotency-Key header or field is required",
      fields: {
        idempotencyKey: [
          "Idempotency-Key must be 8-128 characters using letters, digits, '.', '_', ':', or '-'",
        ],
      },
    });
  }

  return resolved;
}

export function createBookingController(options: BookingControllerOptions) {
  const { bookingQuoteService, bookingCheckoutService } = options;

  const search: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<BookingSearchBody>(req);
    const result = await bookingQuoteService.searchVehicles(body);
    res.status(200).json(jsendSuccess(result));
  };

  const revalidate: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<BookingRevalidateBody>(req);
    const result = await bookingQuoteService.revalidateSelection(body);
    res.status(200).json(jsendSuccess(result));
  };

  const getFleetCapacity: RequestHandler = async (
    _req: Request,
    res: Response,
  ) => {
    const result = await bookingQuoteService.getFleetCapacity();
    res.setHeader("Cache-Control", BOOKING_FLEET_CAPACITY_CACHE_CONTROL);
    res.status(200).json(jsendSuccess(result));
  };

  const createHold: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<CreateBookingHoldBody>(req);
    const actor = buildBookingActor(req);
    const result = await bookingCheckoutService.createHold(body, actor);
    res.status(201).json(jsendSuccess(result));
  };

  const getHold: RequestHandler = async (req: Request, res: Response) => {
    const params = getValidatedParams<BookingHoldIdParams>(req);
    const actor = buildBookingActor(req);
    const result = await bookingCheckoutService.getHold(params.id, actor);
    res.status(200).json(jsendSuccess(result));
  };

  const releaseHold: RequestHandler = async (req: Request, res: Response) => {
    const params = getValidatedParams<BookingHoldIdParams>(req);
    const actor = buildBookingActor(req);
    const result = await bookingCheckoutService.releaseHold(params.id, actor);
    res.status(200).json(jsendSuccess(result));
  };

  const checkout: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<BookingCheckoutBody>(req);
    const idempotencyKey = resolveIdempotencyKey(req, body.idempotencyKey);
    const actor = buildBookingActor(req, body.guestHoldToken);
    const result = await bookingCheckoutService.checkoutHold(
      {
        holdId: body.holdId,
        idempotencyKey,
        paymentMethod: body.paymentMethod,
        simulateOutcome: body.simulateOutcome,
      },
      actor,
    );
    res.status(result.httpStatus).json(jsendSuccess(result.data));
  };

  return {
    search,
    revalidate,
    getFleetCapacity,
    createHold,
    getHold,
    releaseHold,
    checkout,
  };
}
