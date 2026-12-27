import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import type {
  BookingService,
  BookingTiming,
  PaymentStatus,
  PricingKind,
  TripLifecycleStatus,
  TripPaymentStatus,
} from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import { hashPassword, verifyPassword } from "../utils/crypto.js";
import { signAuthToken } from "../utils/jwt.js";
import {
  UUID_REGEX,
  type ChangePasswordBody,
  type ListAccountBookingsQuery,
  type ListAccountReceiptsQuery,
  type UpdateProfileBody,
} from "../validators/account.validator.js";
import type { ActiveOrganizationMembershipDto } from "./auth.service.js";

export interface AccountSignInMethodDto {
  id: "email-password" | "google";
  linked: boolean;
}

export interface AccountProfileDto {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  createdAt: string;
  hasPassword: boolean;
  googleLinked: boolean;
  signInMethods: AccountSignInMethodDto[];
  memberships: ActiveOrganizationMembershipDto[];
}

export interface PersonalBookingSummaryDto {
  totalBookings: number;
  upcomingBookings: number;
  completedBookings: number;
  cancelledBookings: number;
}

export interface PersonalBookingReceiptSummaryDto {
  id: string;
  receiptReference: string;
  amountCents: number;
  currency: string;
  issuedAt: string;
}

export interface PersonalBookingDto {
  id: string;
  reference: string;
  receiptReference: string | null;
  status: TripLifecycleStatus;
  paymentStatus: TripPaymentStatus;
  service: BookingService;
  timing: BookingTiming;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours: number | null;
  scheduledAt: string;
  bookedAt: string;
  vehicleClassSlug: string;
  vehicleClassName: string;
  vehicleModel: string | null;
  pricingKind: PricingKind;
  packageId: string | null;
  fareCents: number;
  currency: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  passengerName: string;
  passengerPhone: string | null;
  isAirportPickup: boolean;
  flightNumber: string | null;
  receipt: PersonalBookingReceiptSummaryDto | null;
}

export interface IndividualReceiptPaymentDto {
  id: string;
  status: PaymentStatus;
  paymentStatus: TripPaymentStatus;
  provider: string;
  paidAt: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
}

export interface IndividualReceiptTripSummaryDto {
  id: string;
  reference: string;
  status: TripLifecycleStatus;
  service: BookingService;
  timing: BookingTiming;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours: number | null;
  scheduledAt: string;
  bookedAt: string;
  vehicleClassSlug: string;
  vehicleClassName: string;
  vehicleModel: string | null;
  passengerName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  isAirportPickup: boolean;
  flightNumber: string | null;
}

export interface IndividualReceiptDto {
  id: string;
  receiptReference: string;
  tripId: string;
  paymentId: string;
  amountCents: number;
  currency: string;
  issuedAt: string;
  payment: IndividualReceiptPaymentDto;
  trip: IndividualReceiptTripSummaryDto;
  snapshot: Prisma.JsonValue;
}

export interface PersonalBookingDetailDto extends PersonalBookingDto {
  payment: IndividualReceiptPaymentDto | null;
}

export interface PaginationMetaDto {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AccountServiceOptions {
  nodeEnv?: Env["NODE_ENV"];
  jwtSecret?: string;
  jwtExpiresIn?: string;
}

const ACCOUNT_PROFILE_SELECT = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  emailVerifiedAt: true,
  passwordHash: true,
  googleSub: true,
  createdAt: true,
  memberships: {
    where: { status: "active" as const },
    orderBy: { createdAt: "asc" as const },
    select: {
      id: true,
      organizationId: true,
      role: true,
      status: true,
      joinedAt: true,
      organization: {
        select: {
          name: true,
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

type AccountProfileRecord = Prisma.UserGetPayload<{
  select: typeof ACCOUNT_PROFILE_SELECT;
}>;

const RECEIPT_SUMMARY_SELECT = {
  id: true,
  receiptReference: true,
  amountCents: true,
  currency: true,
  issuedAt: true,
} satisfies Prisma.ReceiptSelect;

const PERSONAL_BOOKING_SELECT = {
  id: true,
  reference: true,
  status: true,
  paymentStatus: true,
  service: true,
  timing: true,
  pickupLocation: true,
  dropoffLocation: true,
  hours: true,
  scheduledAt: true,
  bookedAt: true,
  vehicleClassSlug: true,
  vehicleClassNameSnapshot: true,
  vehicleModelSnapshot: true,
  pricingKind: true,
  packageId: true,
  fareCents: true,
  currency: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  passengerName: true,
  passengerPhone: true,
  isAirportPickup: true,
  flightNumber: true,
  receipt: {
    select: RECEIPT_SUMMARY_SELECT,
  },
} satisfies Prisma.TripSelect;

type PersonalBookingRecord = Prisma.TripGetPayload<{
  select: typeof PERSONAL_BOOKING_SELECT;
}>;

const SAFE_PAYMENT_SELECT = {
  id: true,
  status: true,
  provider: true,
  paidAt: true,
} satisfies Prisma.PaymentSelect;

const INDIVIDUAL_RECEIPT_SELECT = {
  id: true,
  tripId: true,
  paymentId: true,
  receiptReference: true,
  amountCents: true,
  currency: true,
  issuedAt: true,
  snapshotJson: true,
  payment: {
    select: SAFE_PAYMENT_SELECT,
  },
  trip: {
    select: {
      id: true,
      reference: true,
      status: true,
      paymentStatus: true,
      service: true,
      timing: true,
      pickupLocation: true,
      dropoffLocation: true,
      hours: true,
      scheduledAt: true,
      bookedAt: true,
      vehicleClassSlug: true,
      vehicleClassNameSnapshot: true,
      vehicleModelSnapshot: true,
      passengerName: true,
      contactName: true,
      contactEmail: true,
      contactPhone: true,
      isAirportPickup: true,
      flightNumber: true,
    },
  },
} satisfies Prisma.ReceiptSelect;

type IndividualReceiptRecord = Prisma.ReceiptGetPayload<{
  select: typeof INDIVIDUAL_RECEIPT_SELECT;
}>;

const PERSONAL_BOOKING_DETAIL_SELECT = {
  ...PERSONAL_BOOKING_SELECT,
  receipt: {
    select: INDIVIDUAL_RECEIPT_SELECT,
  },
  payments: {
    where: { status: "succeeded" as const },
    orderBy: { paidAt: "desc" as const },
    take: 1,
    select: SAFE_PAYMENT_SELECT,
  },
} satisfies Prisma.TripSelect;

function extractCardMetadata(snapshot: Prisma.JsonValue): {
  cardBrand: string | null;
  cardLast4: string | null;
} {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    return { cardBrand: null, cardLast4: null };
  }
  const record = snapshot as Record<string, unknown>;
  const cardBrand =
    typeof record.cardBrand === "string" && record.cardBrand.trim().length > 0
      ? record.cardBrand.trim()
      : null;
  const cardLast4 =
    typeof record.cardLast4 === "string" && record.cardLast4.trim().length > 0
      ? record.cardLast4.trim()
      : null;
  return { cardBrand, cardLast4 };
}

function mapAccountProfileDto(record: AccountProfileRecord): AccountProfileDto {
  const hasPassword = record.passwordHash !== null;
  const googleLinked = record.googleSub !== null;

  return {
    id: record.id,
    email: record.email,
    fullName: record.fullName,
    phone: record.phone,
    emailVerified: record.emailVerifiedAt !== null,
    emailVerifiedAt: record.emailVerifiedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    hasPassword,
    googleLinked,
    signInMethods: [
      { id: "email-password", linked: hasPassword },
      { id: "google", linked: googleLinked },
    ],
    memberships: record.memberships.map((membership) => ({
      memberId: membership.id,
      organizationId: membership.organizationId,
      organizationName: membership.organization.name,
      role: membership.role,
      status: "active",
      joinedAt: membership.joinedAt?.toISOString() ?? null,
    })),
  };
}

function mapPersonalBookingDto(
  record: PersonalBookingRecord,
): PersonalBookingDto {
  return {
    id: record.id,
    reference: record.reference,
    receiptReference: record.receipt?.receiptReference ?? null,
    status: record.status,
    paymentStatus: record.paymentStatus,
    service: record.service,
    timing: record.timing,
    pickupLocation: record.pickupLocation,
    dropoffLocation: record.dropoffLocation,
    hours: record.hours,
    scheduledAt: record.scheduledAt.toISOString(),
    bookedAt: record.bookedAt.toISOString(),
    vehicleClassSlug: record.vehicleClassSlug,
    vehicleClassName: record.vehicleClassNameSnapshot,
    vehicleModel: record.vehicleModelSnapshot,
    pricingKind: record.pricingKind,
    packageId: record.packageId,
    fareCents: record.fareCents,
    currency: record.currency.trim(),
    contactName: record.contactName,
    contactEmail: record.contactEmail,
    contactPhone: record.contactPhone,
    passengerName: record.passengerName,
    passengerPhone: record.passengerPhone,
    isAirportPickup: record.isAirportPickup,
    flightNumber: record.flightNumber,
    receipt: record.receipt
      ? {
          id: record.receipt.id,
          receiptReference: record.receipt.receiptReference,
          amountCents: record.receipt.amountCents,
          currency: record.receipt.currency.trim(),
          issuedAt: record.receipt.issuedAt.toISOString(),
        }
      : null,
  };
}

function mapPaymentDto(
  payment: {
    id: string;
    status: PaymentStatus;
    provider: string;
    paidAt: Date | null;
  },
  paymentStatus: TripPaymentStatus,
  snapshot: Prisma.JsonValue,
): IndividualReceiptPaymentDto {
  const { cardBrand, cardLast4 } = extractCardMetadata(snapshot);
  return {
    id: payment.id,
    status: payment.status,
    paymentStatus,
    provider: payment.provider,
    paidAt: payment.paidAt?.toISOString() ?? null,
    cardBrand,
    cardLast4,
  };
}

function mapIndividualReceiptDto(
  record: IndividualReceiptRecord,
): IndividualReceiptDto {
  return {
    id: record.id,
    receiptReference: record.receiptReference,
    tripId: record.tripId,
    paymentId: record.paymentId,
    amountCents: record.amountCents,
    currency: record.currency.trim(),
    issuedAt: record.issuedAt.toISOString(),
    payment: mapPaymentDto(
      record.payment,
      record.trip.paymentStatus,
      record.snapshotJson,
    ),
    trip: {
      id: record.trip.id,
      reference: record.trip.reference,
      status: record.trip.status,
      service: record.trip.service,
      timing: record.trip.timing,
      pickupLocation: record.trip.pickupLocation,
      dropoffLocation: record.trip.dropoffLocation,
      hours: record.trip.hours,
      scheduledAt: record.trip.scheduledAt.toISOString(),
      bookedAt: record.trip.bookedAt.toISOString(),
      vehicleClassSlug: record.trip.vehicleClassSlug,
      vehicleClassName: record.trip.vehicleClassNameSnapshot,
      vehicleModel: record.trip.vehicleModelSnapshot,
      passengerName: record.trip.passengerName,
      contactName: record.trip.contactName,
      contactEmail: record.trip.contactEmail,
      contactPhone: record.trip.contactPhone,
      isAirportPickup: record.trip.isAirportPickup,
      flightNumber: record.trip.flightNumber,
    },
    snapshot: record.snapshotJson,
  };
}

function buildPaginationMeta(
  page: number,
  limit: number,
  total: number,
): PaginationMetaDto {
  return {
    page,
    limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  };
}

function resolveBookingOrderBy(
  sort: ListAccountBookingsQuery["sort"],
): Prisma.TripOrderByWithRelationInput[] {
  switch (sort) {
    case "bookedAt_asc":
      return [{ bookedAt: "asc" }, { reference: "asc" }];
    case "scheduledAt_desc":
      return [{ scheduledAt: "desc" }, { reference: "desc" }];
    case "scheduledAt_asc":
      return [{ scheduledAt: "asc" }, { reference: "asc" }];
    case "bookedAt_desc":
    default:
      return [{ bookedAt: "desc" }, { reference: "desc" }];
  }
}

async function computePersonalSummary(
  userId: string,
): Promise<PersonalBookingSummaryDto> {
  const grouped = await prisma.trip.groupBy({
    by: ["status"],
    where: {
      userId,
      scope: "personal",
    },
    _count: {
      _all: true,
    },
  });

  let totalBookings = 0;
  let upcomingBookings = 0;
  let completedBookings = 0;
  let cancelledBookings = 0;

  for (const row of grouped) {
    const count = row._count._all;
    totalBookings += count;
    if (row.status === "booked" || row.status === "inProgress") {
      upcomingBookings += count;
    } else if (row.status === "completed") {
      completedBookings += count;
    } else if (row.status === "cancelled") {
      cancelledBookings += count;
    }
  }

  return {
    totalBookings,
    upcomingBookings,
    completedBookings,
    cancelledBookings,
  };
}

export function createAccountService(options: AccountServiceOptions = {}) {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;

  async function getProfile(userId: string): Promise<{
    profile: AccountProfileDto;
    summary: PersonalBookingSummaryDto;
  }> {
    const record = await prisma.user.findUnique({
      where: { id: userId },
      select: ACCOUNT_PROFILE_SELECT,
    });

    if (!record) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    const summary = await computePersonalSummary(userId);

    return {
      profile: mapAccountProfileDto(record),
      summary,
    };
  }

  async function updateProfile(
    userId: string,
    input: UpdateProfileBody,
  ): Promise<{ profile: AccountProfileDto }> {
    const data: Prisma.UserUpdateInput = {};
    if (input.fullName !== undefined) {
      data.fullName = input.fullName;
    }
    if (input.phone !== undefined) {
      data.phone = input.phone;
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data,
      select: ACCOUNT_PROFILE_SELECT,
    });

    return {
      profile: mapAccountProfileDto(updated),
    };
  }

  async function changePassword(
    userId: string,
    input: ChangePasswordBody,
  ): Promise<{ token: string; message: string }> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        passwordHash: true,
        tokenVersion: true,
      },
    });

    if (!user) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    if (user.passwordHash === null) {
      throw new AppError({
        statusCode: 400,
        code: "PASSWORD_NOT_SET",
        message:
          "This account does not have a password set. Please use password reset to create one.",
      });
    }

    const isCurrentValid = await verifyPassword(
      input.currentPassword,
      user.passwordHash,
      nodeEnv,
    );

    if (!isCurrentValid) {
      throw new AppError({
        statusCode: 400,
        code: "INVALID_CURRENT_PASSWORD",
        message: "Current password is incorrect",
        fields: {
          currentPassword: ["Current password is incorrect"],
        },
      });
    }

    const newPasswordHash = await hashPassword(input.newPassword, nodeEnv);

    const updated = await prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash: newPasswordHash,
        tokenVersion: { increment: 1 },
      },
      select: {
        id: true,
        tokenVersion: true,
      },
    });

    const token = signAuthToken(
      { sub: updated.id, tokenVersion: updated.tokenVersion },
      { secret: jwtSecret, expiresIn: jwtExpiresIn },
    );

    return {
      token,
      message: "Password updated successfully",
    };
  }

  async function getOverview(userId: string): Promise<{
    summary: PersonalBookingSummaryDto;
    nextUpcomingBooking: PersonalBookingDto | null;
    recentBookings: PersonalBookingDto[];
  }> {
    const summary = await computePersonalSummary(userId);

    const nextUpcomingRow = await prisma.trip.findFirst({
      where: {
        userId,
        scope: "personal",
        status: "booked",
      },
      orderBy: [{ scheduledAt: "asc" }, { reference: "asc" }],
      select: PERSONAL_BOOKING_SELECT,
    });

    const recentRows = await prisma.trip.findMany({
      where: {
        userId,
        scope: "personal",
      },
      orderBy: [{ bookedAt: "desc" }, { reference: "desc" }],
      take: 3,
      select: PERSONAL_BOOKING_SELECT,
    });

    return {
      summary,
      nextUpcomingBooking: nextUpcomingRow
        ? mapPersonalBookingDto(nextUpcomingRow)
        : null,
      recentBookings: recentRows.map(mapPersonalBookingDto),
    };
  }

  async function listBookings(
    userId: string,
    query: ListAccountBookingsQuery,
  ): Promise<{
    bookings: PersonalBookingDto[];
    pagination: PaginationMetaDto;
  }> {
    const where: Prisma.TripWhereInput = {
      userId,
      scope: "personal",
    };

    if (query.status !== "all") {
      where.status = query.status;
    }

    if (query.search) {
      const search = query.search;
      where.OR = [
        { reference: { contains: search, mode: "insensitive" } },
        { pickupLocation: { contains: search, mode: "insensitive" } },
        { dropoffLocation: { contains: search, mode: "insensitive" } },
        { passengerName: { contains: search, mode: "insensitive" } },
        {
          receipt: {
            is: {
              receiptReference: { contains: search, mode: "insensitive" },
            },
          },
        },
      ];
    }

    const total = await prisma.trip.count({ where });
    const rows = await prisma.trip.findMany({
      where,
      orderBy: resolveBookingOrderBy(query.sort),
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: PERSONAL_BOOKING_SELECT,
    });

    return {
      bookings: rows.map(mapPersonalBookingDto),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async function getBookingDetail(
    userId: string,
    referenceOrId: string,
  ): Promise<{
    booking: PersonalBookingDetailDto;
    receipt: IndividualReceiptDto | null;
  }> {
    const row = await prisma.trip.findFirst({
      where: {
        ...(UUID_REGEX.test(referenceOrId)
          ? { id: referenceOrId }
          : { reference: referenceOrId }),
        userId,
        scope: "personal",
      },
      select: PERSONAL_BOOKING_DETAIL_SELECT,
    });

    if (!row) {
      throw new AppError({
        statusCode: 404,
        code: "BOOKING_NOT_FOUND",
        message: "Booking was not found",
      });
    }

    const receipt = row.receipt ? mapIndividualReceiptDto(row.receipt) : null;
    const fallbackPayment = row.payments[0] ?? null;
    const payment =
      receipt?.payment ??
      (fallbackPayment
        ? mapPaymentDto(fallbackPayment, row.paymentStatus, null)
        : null);

    return {
      booking: {
        ...mapPersonalBookingDto(row),
        payment,
      },
      receipt,
    };
  }

  async function listReceipts(
    userId: string,
    query: ListAccountReceiptsQuery,
  ): Promise<{
    receipts: IndividualReceiptDto[];
    pagination: PaginationMetaDto;
  }> {
    const tripFilter: Prisma.TripWhereInput = {
      userId,
      scope: "personal",
    };

    const where: Prisma.ReceiptWhereInput = {
      trip: { is: tripFilter },
    };

    if (query.search) {
      const search = query.search;
      where.OR = [
        { receiptReference: { contains: search, mode: "insensitive" } },
        {
          trip: {
            is: {
              ...tripFilter,
              reference: { contains: search, mode: "insensitive" },
            },
          },
        },
        {
          trip: {
            is: {
              ...tripFilter,
              passengerName: { contains: search, mode: "insensitive" },
            },
          },
        },
        {
          trip: {
            is: {
              ...tripFilter,
              pickupLocation: { contains: search, mode: "insensitive" },
            },
          },
        },
        {
          trip: {
            is: {
              ...tripFilter,
              dropoffLocation: { contains: search, mode: "insensitive" },
            },
          },
        },
      ];
    }

    const total = await prisma.receipt.count({ where });
    const rows = await prisma.receipt.findMany({
      where,
      orderBy: [{ issuedAt: "desc" }, { receiptReference: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: INDIVIDUAL_RECEIPT_SELECT,
    });

    return {
      receipts: rows.map(mapIndividualReceiptDto),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async function getReceiptDetail(
    userId: string,
    idOrReference: string,
  ): Promise<{ receipt: IndividualReceiptDto }> {
    const row = await prisma.receipt.findFirst({
      where: {
        ...(UUID_REGEX.test(idOrReference)
          ? { id: idOrReference }
          : { receiptReference: idOrReference }),
        trip: {
          is: {
            userId,
            scope: "personal",
          },
        },
      },
      select: INDIVIDUAL_RECEIPT_SELECT,
    });

    if (!row) {
      throw new AppError({
        statusCode: 404,
        code: "RECEIPT_NOT_FOUND",
        message: "Receipt was not found",
      });
    }

    return {
      receipt: mapIndividualReceiptDto(row),
    };
  }

  return {
    getProfile,
    updateProfile,
    changePassword,
    getOverview,
    listBookings,
    getBookingDetail,
    listReceipts,
    getReceiptDetail,
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
