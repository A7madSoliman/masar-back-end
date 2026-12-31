import { prisma } from "../../config/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type {
  BookingService,
  BookingTiming,
  PricingKind,
  TripLifecycleStatus,
  TripPaymentStatus,
} from "../../generated/prisma/enums.js";
import { AppError } from "../../utils/app-error.js";
import {
  buildPaginationMeta,
  type PaginationMetaDto,
} from "../../utils/pagination.js";
import { hasSearchableToken } from "../../utils/search.js";
import {
  UUID_REGEX,
  type ListAccountBookingsQuery,
  type ListAccountReceiptsQuery,
} from "../../validators/account.validator.js";
import {
  computePersonalSummary,
  type PersonalBookingSummaryDto,
} from "./account-profile.service.js";
import {
  INDIVIDUAL_RECEIPT_LIST_SELECT,
  INDIVIDUAL_RECEIPT_SELECT,
  mapIndividualReceiptDto,
  mapIndividualReceiptListItemDto,
  mapPaymentDto,
  SAFE_PAYMENT_SELECT,
  type IndividualReceiptDto,
  type IndividualReceiptListItemDto,
  type IndividualReceiptPaymentDto,
} from "./account-receipt-mapper.js";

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

export interface PersonalBookingDetailDto extends PersonalBookingDto {
  payment: IndividualReceiptPaymentDto | null;
}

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

export const PERSONAL_BOOKING_DETAIL_SELECT = {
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

type PersonalBookingDetailRecord = Prisma.TripGetPayload<{
  select: typeof PERSONAL_BOOKING_DETAIL_SELECT;
}>;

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

export function mapPersonalBookingDetailDto(
  record: PersonalBookingDetailRecord,
): PersonalBookingDetailDto {
  const receipt = record.receipt
    ? mapIndividualReceiptDto(record.receipt)
    : null;
  const fallbackPayment = record.payments[0] ?? null;
  const payment =
    receipt?.payment ??
    (fallbackPayment
      ? mapPaymentDto(fallbackPayment, record.paymentStatus, null)
      : null);

  return {
    ...mapPersonalBookingDto(record),
    payment,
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

export function createAccountBookingsReceiptsActions() {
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
    if (query.search && !hasSearchableToken(query.search)) {
      return {
        bookings: [],
        pagination: buildPaginationMeta(query.page, query.limit, 0),
      };
    }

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

    return {
      booking: mapPersonalBookingDetailDto(row),
      receipt: row.receipt ? mapIndividualReceiptDto(row.receipt) : null,
    };
  }

  async function listReceipts(
    userId: string,
    query: ListAccountReceiptsQuery,
  ): Promise<{
    receipts: IndividualReceiptListItemDto[];
    pagination: PaginationMetaDto;
  }> {
    if (query.search && !hasSearchableToken(query.search)) {
      return {
        receipts: [],
        pagination: buildPaginationMeta(query.page, query.limit, 0),
      };
    }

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
      select: INDIVIDUAL_RECEIPT_LIST_SELECT,
    });

    return {
      receipts: rows.map(mapIndividualReceiptListItemDto),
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
    getOverview,
    listBookings,
    getBookingDetail,
    listReceipts,
    getReceiptDetail,
  };
}
