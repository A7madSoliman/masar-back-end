import { z } from "zod";
import {
  fullNameSchema,
  isWithinBcryptByteLimit,
  phoneSchema,
  strongPasswordSchema,
} from "./auth.validator.js";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TRIP_REFERENCE_REGEX = /^MSR-\d{8}-\d{4}$/;
export const RECEIPT_REFERENCE_REGEX = /^RCP-\d{6}-\d{4}$/;

export const ACCOUNT_BOOKING_STATUS_FILTERS = [
  "all",
  "booked",
  "inProgress",
  "completed",
  "cancelled",
] as const;

export const ACCOUNT_BOOKING_SORTS = [
  "bookedAt_desc",
  "bookedAt_asc",
  "scheduledAt_desc",
  "scheduledAt_asc",
] as const;

export const MAX_ACCOUNT_PAGE_LIMIT = 50;
export const DEFAULT_ACCOUNT_PAGE_LIMIT = 10;

const paginationQueryShape = {
  page: z.coerce
    .number()
    .int("Page must be a whole number")
    .min(1, "Page must be at least 1")
    .default(1),
  limit: z.coerce
    .number()
    .int("Limit must be a whole number")
    .min(1, "Limit must be at least 1")
    .max(MAX_ACCOUNT_PAGE_LIMIT, "Limit cannot exceed 50")
    .default(DEFAULT_ACCOUNT_PAGE_LIMIT),
};

const optionalSearchSchema = z
  .string()
  .trim()
  .max(100, "Search query is too long")
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

export const updateProfileBodySchema = z
  .object({
    fullName: fullNameSchema.optional(),
    phone: phoneSchema.nullable().optional(),
    email: z.never({ error: "Email address cannot be changed" }).optional(),
  })
  .strict()
  .refine(
    (data) => data.fullName !== undefined || data.phone !== undefined,
    "At least one editable profile field (fullName or phone) is required",
  );

export const changePasswordBodySchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Current password is required")
      .max(72, "Password is too long")
      .refine(isWithinBcryptByteLimit, "Password is too long"),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword === data.currentPassword) {
      ctx.addIssue({
        code: "custom",
        path: ["newPassword"],
        message: "New password must be different from your current password",
      });
    }

    if (
      data.confirmPassword !== undefined &&
      data.confirmPassword !== data.newPassword
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["confirmPassword"],
        message: "Passwords do not match",
      });
    }
  });

export const listAccountBookingsQuerySchema = z
  .object({
    ...paginationQueryShape,
    status: z.enum(ACCOUNT_BOOKING_STATUS_FILTERS).default("all"),
    search: optionalSearchSchema,
    sort: z.enum(ACCOUNT_BOOKING_SORTS).default("bookedAt_desc"),
  })
  .strict();

export const accountBookingParamsSchema = z.object({
  reference: z
    .string()
    .trim()
    .refine(
      (value) => TRIP_REFERENCE_REGEX.test(value) || UUID_REGEX.test(value),
      "Invalid booking reference or ID",
    ),
});

export const listAccountReceiptsQuerySchema = z
  .object({
    ...paginationQueryShape,
    search: optionalSearchSchema,
  })
  .strict();

export const accountReceiptParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .refine(
      (value) => RECEIPT_REFERENCE_REGEX.test(value) || UUID_REGEX.test(value),
      "Invalid receipt reference or ID",
    ),
});

export type UpdateProfileBody = z.infer<typeof updateProfileBodySchema>;
export type ChangePasswordBody = z.infer<typeof changePasswordBodySchema>;
export type ListAccountBookingsQuery = z.infer<
  typeof listAccountBookingsQuerySchema
>;
export type AccountBookingParams = z.infer<typeof accountBookingParamsSchema>;
export type ListAccountReceiptsQuery = z.infer<
  typeof listAccountReceiptsQuerySchema
>;
export type AccountReceiptParams = z.infer<typeof accountReceiptParamsSchema>;
