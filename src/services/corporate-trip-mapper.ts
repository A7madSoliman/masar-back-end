import type { Prisma } from "../generated/prisma/client.js";
import type {
  BookingService,
  BookingTiming,
  PricingKind,
  TripLifecycleStatus,
  TripPaymentStatus,
} from "../generated/prisma/enums.js";
import type { PaginationMetaDto } from "./account.service.js";

export interface CorporateTripReceiptSummaryDto {
  id: string;
  receiptReference: string;
  amountCents: number;
  currency: string;
  issuedAt: string;
}

export interface CorporateTripDto {
  id: string;
  organizationId: string;
  reference: string;
  receiptReference: string | null;
  requesterMemberId: string | null;
  requesterName: string;
  passengerName: string;
  passengerPhone: string | null;
  bookedForSomeoneElse: boolean;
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
  isAirportPickup: boolean;
  flightNumber: string | null;
}

export interface CorporateTripDetailDto extends CorporateTripDto {
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  receipt: CorporateTripReceiptSummaryDto | null;
}

export const CORPORATE_TRIP_SELECT = {
  id: true,
  organizationId: true,
  reference: true,
  requesterMemberId: true,
  requesterNameSnapshot: true,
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
  passengerName: true,
  passengerPhone: true,
  isAirportPickup: true,
  flightNumber: true,
  requesterMember: {
    select: {
      displayName: true,
      user: { select: { fullName: true } },
    },
  },
  receipt: { select: { receiptReference: true } },
} satisfies Prisma.TripSelect;

export type CorporateTripRecord = Prisma.TripGetPayload<{
  select: typeof CORPORATE_TRIP_SELECT;
}>;

export const CORPORATE_TRIP_DETAIL_SELECT = {
  ...CORPORATE_TRIP_SELECT,
  contactEmail: true,
  contactPhone: true,
  receipt: {
    select: {
      id: true,
      receiptReference: true,
      amountCents: true,
      currency: true,
      issuedAt: true,
    },
  },
} satisfies Prisma.TripSelect;

export type CorporateTripDetailRecord = Prisma.TripGetPayload<{
  select: typeof CORPORATE_TRIP_DETAIL_SELECT;
}>;

export function getUtcMonthString(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function getUtcMonthBounds(month: string): {
  start: Date;
  nextStart: Date;
} {
  const [yearPart, monthPart] = month.split("-");
  const year = Number(yearPart);
  const monthNumber = Number(monthPart);
  return {
    start: new Date(Date.UTC(year, monthNumber - 1, 1, 0, 0, 0, 0)),
    nextStart: new Date(Date.UTC(year, monthNumber, 1, 0, 0, 0, 0)),
  };
}

export function buildPaginationMeta(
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

function normalizeComparableName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function mapCorporateTripDto(
  record: CorporateTripRecord,
): CorporateTripDto {
  const requesterName =
    record.requesterNameSnapshot?.trim() ||
    record.requesterMember?.user?.fullName?.trim() ||
    record.requesterMember?.displayName?.trim() ||
    record.contactName;

  const bookedForSomeoneElse =
    normalizeComparableName(record.passengerName) !==
    normalizeComparableName(requesterName);

  return {
    id: record.id,
    organizationId: record.organizationId ?? "",
    reference: record.reference,
    receiptReference: record.receipt?.receiptReference ?? null,
    requesterMemberId: record.requesterMemberId,
    requesterName,
    passengerName: record.passengerName,
    passengerPhone: record.passengerPhone,
    bookedForSomeoneElse,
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
    isAirportPickup: record.isAirportPickup,
    flightNumber: record.flightNumber,
  };
}

export function mapCorporateTripDetailDto(
  record: CorporateTripDetailRecord,
): CorporateTripDetailDto {
  return {
    ...mapCorporateTripDto(record),
    contactName: record.contactName,
    contactEmail: record.contactEmail,
    contactPhone: record.contactPhone,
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
