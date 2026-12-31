import { z } from "zod";
import { fullNameSchema, phoneSchema } from "./auth.validator.js";

export const BOOKING_SERVICES = ["pointToPoint", "hourly"] as const;
export const BOOKING_TIMINGS = ["scheduled", "onDemand"] as const;
export const BOOKING_SCOPES = ["personal", "corporate"] as const;
export const PAYMENT_SIMULATE_OUTCOMES = [
  "success",
  "failure",
  "cancellation",
] as const;
export const PACKAGE_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type PackageId = string;

export const MAX_BOOKING_HOURS = 72;
export const MAX_PASSENGERS = 50;
export const MAX_LUGGAGE = 50;
export const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
export const FLIGHT_NUMBER_REGEX = /^[A-Za-z0-9]{2,3}\s?\d{1,4}[A-Za-z]?$/;

const bookingTripFieldsShape = {
  service: z.enum(BOOKING_SERVICES),
  timing: z.enum(BOOKING_TIMINGS),
  pickupLocation: z
    .string()
    .trim()
    .min(2, "Pickup location is required")
    .max(255, "Pickup location is too long"),
  dropoffLocation: z
    .string()
    .trim()
    .max(255, "Dropoff location is too long")
    .nullable()
    .optional(),
  hours: z
    .number()
    .int("Hours must be a whole number")
    .min(1, "Hours must be at least 1")
    .max(MAX_BOOKING_HOURS, `Hours cannot exceed ${MAX_BOOKING_HOURS}`)
    .nullable()
    .optional(),
  scheduledAt: z.iso
    .datetime({
      offset: true,
      message:
        "scheduledAt must be a valid ISO-8601 datetime with timezone offset",
    })
    .nullable()
    .optional(),
  passengers: z
    .number()
    .int("Passengers must be a whole number")
    .min(1, "At least 1 passenger is required")
    .max(MAX_PASSENGERS, `Passengers cannot exceed ${MAX_PASSENGERS}`),
  luggage: z
    .number()
    .int("Luggage must be a whole number")
    .min(0, "Luggage cannot be negative")
    .max(MAX_LUGGAGE, `Luggage cannot exceed ${MAX_LUGGAGE}`),
  packageId: z
    .string()
    .trim()
    .min(1, "Package identifier cannot be empty")
    .max(64, "Package identifier is too long")
    .regex(PACKAGE_SLUG_REGEX, "Package identifier format is invalid")
    .nullable()
    .optional(),
};

type BookingTripFieldsInput = {
  service: (typeof BOOKING_SERVICES)[number];
  timing: (typeof BOOKING_TIMINGS)[number];
  pickupLocation: string;
  dropoffLocation?: string | null;
  hours?: number | null;
  scheduledAt?: string | null;
  passengers: number;
  luggage: number;
  packageId?: PackageId | null;
};

function normalizeComparableLocation(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function validateBookingTripRules(
  data: BookingTripFieldsInput,
  ctx: z.RefinementCtx,
): void {
  if (data.service === "hourly") {
    if (typeof data.hours !== "number" || data.hours < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["hours"],
        message: "Positive integer hours is required for hourly bookings",
      });
    }
    if (data.packageId != null) {
      ctx.addIssue({
        code: "custom",
        path: ["packageId"],
        message: "Fixed packages are only supported for pointToPoint bookings",
      });
    }
  } else {
    if (!data.dropoffLocation || data.dropoffLocation.length < 2) {
      ctx.addIssue({
        code: "custom",
        path: ["dropoffLocation"],
        message: "Dropoff location is required for pointToPoint bookings",
      });
    } else if (
      normalizeComparableLocation(data.dropoffLocation) ===
      normalizeComparableLocation(data.pickupLocation)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["dropoffLocation"],
        message: "Pickup and dropoff locations must be different",
      });
    }
    if (typeof data.hours === "number") {
      ctx.addIssue({
        code: "custom",
        path: ["hours"],
        message: "hours is only allowed for hourly bookings",
      });
    }
  }

  if (data.timing === "scheduled") {
    if (data.scheduledAt == null) {
      ctx.addIssue({
        code: "custom",
        path: ["scheduledAt"],
        message: "scheduledAt is required for scheduled bookings",
      });
    }
  }

  if (data.scheduledAt != null && Number.isNaN(Date.parse(data.scheduledAt))) {
    ctx.addIssue({
      code: "custom",
      path: ["scheduledAt"],
      message: "scheduledAt must be a valid date and time",
    });
  }
}

export const bookingSearchBodySchema = z
  .object(bookingTripFieldsShape)
  .superRefine(validateBookingTripRules);

export const bookingRevalidateBodySchema = z
  .object({
    ...bookingTripFieldsShape,
    vehicleClassId: z
      .string()
      .trim()
      .min(1, "Vehicle class is required")
      .max(64, "Vehicle class identifier is too long"),
    vehicleModelId: z
      .string()
      .trim()
      .min(1, "Vehicle model identifier cannot be empty")
      .max(64, "Vehicle model identifier is too long")
      .nullable()
      .optional(),
    expectedFareCents: z
      .number()
      .int("Expected fare must be integer cents")
      .positive("Expected fare must be positive")
      .optional(),
  })
  .superRefine(validateBookingTripRules);

export const createBookingHoldBodySchema = z
  .object({
    ...bookingTripFieldsShape,
    vehicleClassId: z
      .string()
      .trim()
      .min(1, "Vehicle class is required")
      .max(64, "Vehicle class identifier is too long"),
    vehicleModelId: z
      .string()
      .trim()
      .min(1, "Vehicle model identifier cannot be empty")
      .max(64, "Vehicle model identifier is too long")
      .nullable()
      .optional(),
    expectedFareCents: z
      .number()
      .int("Expected fare must be integer cents")
      .positive("Expected fare must be positive")
      .optional(),
    scope: z.enum(BOOKING_SCOPES).default("personal"),
    organizationId: z
      .uuid("organizationId must be a valid UUID")
      .nullable()
      .optional(),
    contactName: fullNameSchema,
    contactEmail: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(
        z
          .email("Please provide a valid contact email")
          .max(254, "Contact email is too long"),
      ),
    contactPhone: phoneSchema,
    passengerName: fullNameSchema.nullable().optional(),
    passengerPhone: phoneSchema.nullable().optional(),
    isAirportPickup: z.boolean().default(false),
    flightNumber: z
      .string()
      .trim()
      .max(24, "Flight number is too long")
      .nullable()
      .optional(),
  })
  .superRefine((data, ctx) => {
    validateBookingTripRules(data, ctx);

    if (data.scope === "corporate" && !data.organizationId) {
      ctx.addIssue({
        code: "custom",
        path: ["organizationId"],
        message: "organizationId is required for corporate bookings",
      });
    }

    if (
      data.isAirportPickup &&
      data.flightNumber != null &&
      data.flightNumber.length > 0 &&
      !FLIGHT_NUMBER_REGEX.test(data.flightNumber)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["flightNumber"],
        message: "Flight number format is invalid",
      });
    }
  });

export const bookingHoldIdParamsSchema = z.object({
  id: z.uuid("Hold ID must be a valid UUID"),
});

export const bookingCheckoutBodySchema = z.object({
  holdId: z.uuid("holdId must be a valid UUID"),
  idempotencyKey: z
    .string()
    .trim()
    .regex(
      IDEMPOTENCY_KEY_REGEX,
      "idempotencyKey must be 8-128 characters using letters, digits, '.', '_', ':', or '-'",
    )
    .optional(),
  guestHoldToken: z
    .string()
    .trim()
    .min(16, "Guest hold token is invalid")
    .max(128, "Guest hold token is invalid")
    .optional(),
  paymentMethod: z
    .object({
      type: z.literal("card").default("card"),
      brand: z.enum(["visa", "mastercard", "amex", "card"]).optional(),
      last4: z
        .string({ error: "last4 must be exactly 4 digits" })
        .trim()
        .regex(/^\d{4}$/, "last4 must be exactly 4 digits"),
      token: z.string().trim().min(1).max(128).optional(),
    })
    .optional(),
  simulateOutcome: z.enum(PAYMENT_SIMULATE_OUTCOMES).optional(),
});

export type BookingSearchBody = z.infer<typeof bookingSearchBodySchema>;
export type BookingRevalidateBody = z.infer<typeof bookingRevalidateBodySchema>;
export type CreateBookingHoldBody = z.infer<typeof createBookingHoldBodySchema>;
export type BookingHoldIdParams = z.infer<typeof bookingHoldIdParamsSchema>;
export type BookingCheckoutBody = z.infer<typeof bookingCheckoutBodySchema>;
