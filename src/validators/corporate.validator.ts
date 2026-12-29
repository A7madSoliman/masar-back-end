import { z } from "zod";
import { TRIP_REFERENCE_REGEX, UUID_REGEX } from "./account.validator.js";
import { normalizedEmailSchema } from "./auth.validator.js";

export const UTC_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
export const STATEMENT_ID_REGEX = /^STM-\d{4}-(0[1-9]|1[0-2])$/;
export const INVITE_TOKEN_REGEX = /^[0-9a-f]{64}$/i;

export const MAX_CORPORATE_PAGE_LIMIT = 100;
export const DEFAULT_CORPORATE_PAGE_LIMIT = 20;

export const CORPORATE_TRIP_STATUS_FILTERS = [
  "all",
  "booked",
  "inProgress",
  "completed",
  "cancelled",
] as const;

export const CORPORATE_TRIP_SORTS = [
  "bookedAt_desc",
  "bookedAt_asc",
  "scheduledAt_desc",
  "scheduledAt_asc",
] as const;

export const CORPORATE_MEMBER_STATUS_FILTERS = [
  "all",
  "active",
  "pending",
  "disabled",
] as const;

export const CORPORATE_ROLES = ["admin", "employee"] as const;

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
    .max(
      MAX_CORPORATE_PAGE_LIMIT,
      `Limit cannot exceed ${MAX_CORPORATE_PAGE_LIMIT}`,
    )
    .default(DEFAULT_CORPORATE_PAGE_LIMIT),
};

const optionalSearchSchema = z
  .string()
  .trim()
  .max(100, "Search query is too long")
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

const monthOrAllSchema = z
  .string()
  .trim()
  .default("all")
  .refine(
    (value) => value === "all" || UTC_MONTH_REGEX.test(value),
    "Month must be 'all' or YYYY-MM",
  );

const optionalFullNameSchema = z.preprocess((value) => {
  if (typeof value === "string" && value.trim().length === 0) {
    return undefined;
  }
  return value;
}, z.string().trim().min(2, "Full name must be at least 2 characters").max(120, "Full name is too long").optional());

export const corporateOverviewQuerySchema = z
  .object({
    month: z
      .string()
      .trim()
      .regex(UTC_MONTH_REGEX, "Month must use YYYY-MM format")
      .optional(),
  })
  .strict();

export const listCorporateTripsQuerySchema = z
  .object({
    ...paginationQueryShape,
    month: monthOrAllSchema,
    status: z.enum(CORPORATE_TRIP_STATUS_FILTERS).default("all"),
    search: optionalSearchSchema,
    sort: z.enum(CORPORATE_TRIP_SORTS).default("bookedAt_desc"),
  })
  .strict();

export const corporateTripParamsSchema = z
  .object({
    reference: z
      .string()
      .trim()
      .refine(
        (value) => TRIP_REFERENCE_REGEX.test(value) || UUID_REGEX.test(value),
        "Invalid corporate trip reference or ID",
      ),
  })
  .strict();

export const listCorporateStatementsQuerySchema = z
  .object({
    ...paginationQueryShape,
    period: monthOrAllSchema,
    search: optionalSearchSchema,
  })
  .strict();

export const corporateStatementParamsSchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(STATEMENT_ID_REGEX, "Statement ID must use STM-YYYY-MM format"),
  })
  .strict();

export const listCorporateMembersQuerySchema = z
  .object({
    ...paginationQueryShape,
    status: z.enum(CORPORATE_MEMBER_STATUS_FILTERS).default("all"),
    search: optionalSearchSchema,
  })
  .strict();

export const corporateMemberParamsSchema = z
  .object({
    memberId: z
      .string()
      .trim()
      .regex(UUID_REGEX, "Invalid corporate member ID"),
  })
  .strict();

export const inviteCorporateMemberBodySchema = z
  .object({
    email: normalizedEmailSchema,
    role: z.enum(CORPORATE_ROLES).default("employee"),
    fullName: optionalFullNameSchema,
    locale: z.enum(["ar", "en", "fr"]).optional(),
  })
  .strict();

export const changeMemberRoleBodySchema = z
  .object({
    role: z.enum(CORPORATE_ROLES),
  })
  .strict();

export const acceptCorporateInviteBodySchema = z
  .object({
    token: z
      .string()
      .trim()
      .min(1, "Invitation token is required")
      .max(256, "Invalid invitation token"),
  })
  .strict();

export type CorporateOverviewQuery = z.infer<
  typeof corporateOverviewQuerySchema
>;
export type ListCorporateTripsQuery = z.infer<
  typeof listCorporateTripsQuerySchema
>;
export type CorporateTripParams = z.infer<typeof corporateTripParamsSchema>;
export type ListCorporateStatementsQuery = z.infer<
  typeof listCorporateStatementsQuerySchema
>;
export type CorporateStatementParams = z.infer<
  typeof corporateStatementParamsSchema
>;
export type ListCorporateMembersQuery = z.infer<
  typeof listCorporateMembersQuerySchema
>;
export type CorporateMemberParams = z.infer<typeof corporateMemberParamsSchema>;
export type InviteCorporateMemberBody = z.infer<
  typeof inviteCorporateMemberBodySchema
>;
export type ChangeMemberRoleBody = z.infer<typeof changeMemberRoleBodySchema>;
export type AcceptCorporateInviteBody = z.infer<
  typeof acceptCorporateInviteBodySchema
>;
