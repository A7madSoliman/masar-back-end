import { z } from "zod";

export const BOOKING_SERVICES = ["pointToPoint", "hourly"] as const;
export const BOOKING_TIMINGS = ["scheduled", "onDemand"] as const;
export const PACKAGE_IDS = [
  "pyramids",
  "coast",
  "settlement",
  "alexandria",
  "october",
  "ramses",
] as const;

export type PackageId = (typeof PACKAGE_IDS)[number];

export const MAX_BOOKING_HOURS = 72;
export const MAX_PASSENGERS = 50;
export const MAX_LUGGAGE = 50;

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
  packageId: z.enum(PACKAGE_IDS).nullable().optional(),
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

export type BookingSearchBody = z.infer<typeof bookingSearchBodySchema>;
export type BookingRevalidateBody = z.infer<typeof bookingRevalidateBodySchema>;
