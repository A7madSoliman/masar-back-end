import type { Prisma } from "../../generated/prisma/client.js";
import type {
  BookingService,
  BookingTiming,
  PaymentStatus,
  PricingKind,
  TripLifecycleStatus,
  TripPaymentStatus,
} from "../../generated/prisma/enums.js";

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

export interface IndividualReceiptSnapshotDto {
  tripReference: string;
  receiptReference: string;
  scope: "personal";
  passengerName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours: number | null;
  service: BookingService;
  timing: BookingTiming;
  scheduledAt: string;
  bookedAt: string;
  vehicleClass: string;
  vehicleClassSlug: string;
  vehicleModel: string | null;
  pricingKind: PricingKind;
  packageId: string | null;
  amountCents: number;
  currency: string;
  paymentStatus: TripPaymentStatus;
  provider: string;
  cardBrand: string | null;
  cardLast4: string | null;
}

export interface IndividualReceiptListTripSummaryDto {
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
}

export interface IndividualReceiptListItemDto {
  id: string;
  receiptReference: string;
  tripId: string;
  paymentId: string;
  amountCents: number;
  currency: string;
  issuedAt: string;
  payment: IndividualReceiptPaymentDto;
  trip: IndividualReceiptListTripSummaryDto;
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
  snapshot: IndividualReceiptSnapshotDto;
}

export const SAFE_PAYMENT_SELECT = {
  id: true,
  status: true,
  provider: true,
  paidAt: true,
} satisfies Prisma.PaymentSelect;

export const INDIVIDUAL_RECEIPT_LIST_SELECT = {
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
    },
  },
} satisfies Prisma.ReceiptSelect;

export type IndividualReceiptListRecord = Prisma.ReceiptGetPayload<{
  select: typeof INDIVIDUAL_RECEIPT_LIST_SELECT;
}>;

export const INDIVIDUAL_RECEIPT_SELECT = {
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
      pricingKind: true,
      packageId: true,
      passengerName: true,
      contactName: true,
      contactEmail: true,
      contactPhone: true,
      isAirportPickup: true,
      flightNumber: true,
    },
  },
} satisfies Prisma.ReceiptSelect;

export type IndividualReceiptRecord = Prisma.ReceiptGetPayload<{
  select: typeof INDIVIDUAL_RECEIPT_SELECT;
}>;

export function extractCardMetadata(snapshot: Prisma.JsonValue): {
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

export function mapPaymentDto(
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

function asRecord(value: Prisma.JsonValue): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readSnapshotString(
  record: Record<string, unknown> | null,
  key: string,
  fallback: string,
): string {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

function readSnapshotNullableString(
  record: Record<string, unknown> | null,
  key: string,
  fallback: string | null,
): string | null {
  if (!record || !(key in record)) {
    return fallback;
  }
  const value = record[key];
  if (value === null) {
    return null;
  }
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

function readSnapshotNullableInt(
  record: Record<string, unknown> | null,
  key: string,
  fallback: number | null,
): number | null {
  if (!record || !(key in record)) {
    return fallback;
  }
  const value = record[key];
  if (value === null) {
    return null;
  }
  return typeof value === "number" && Number.isInteger(value)
    ? value
    : fallback;
}

export function projectSafeReceiptSnapshot(
  record: IndividualReceiptRecord,
): IndividualReceiptSnapshotDto {
  const raw = asRecord(record.snapshotJson);
  const { cardBrand, cardLast4 } = extractCardMetadata(record.snapshotJson);
  const currency = readSnapshotString(
    raw,
    "currency",
    record.currency.trim(),
  ).trim();
  const amountValue = raw?.amountCents;
  const amountCents =
    typeof amountValue === "number" &&
    Number.isInteger(amountValue) &&
    amountValue > 0
      ? amountValue
      : record.amountCents;

  return {
    tripReference: readSnapshotString(
      raw,
      "tripReference",
      record.trip.reference,
    ),
    receiptReference: readSnapshotString(
      raw,
      "receiptReference",
      record.receiptReference,
    ),
    scope: "personal",
    passengerName: readSnapshotString(
      raw,
      "passengerName",
      record.trip.passengerName,
    ),
    contactName: readSnapshotString(
      raw,
      "contactName",
      record.trip.contactName,
    ),
    contactEmail: readSnapshotString(
      raw,
      "contactEmail",
      record.trip.contactEmail,
    ),
    contactPhone: readSnapshotString(
      raw,
      "contactPhone",
      record.trip.contactPhone,
    ),
    pickupLocation: readSnapshotString(
      raw,
      "pickupLocation",
      record.trip.pickupLocation,
    ),
    dropoffLocation: readSnapshotNullableString(
      raw,
      "dropoffLocation",
      record.trip.dropoffLocation,
    ),
    hours: readSnapshotNullableInt(raw, "hours", record.trip.hours),
    service: record.trip.service,
    timing: record.trip.timing,
    scheduledAt: readSnapshotString(
      raw,
      "scheduledAt",
      record.trip.scheduledAt.toISOString(),
    ),
    bookedAt: readSnapshotString(
      raw,
      "bookedAt",
      record.trip.bookedAt.toISOString(),
    ),
    vehicleClass: readSnapshotString(
      raw,
      "vehicleClass",
      record.trip.vehicleClassNameSnapshot,
    ),
    vehicleClassSlug: readSnapshotString(
      raw,
      "vehicleClassSlug",
      record.trip.vehicleClassSlug,
    ),
    vehicleModel: readSnapshotNullableString(
      raw,
      "vehicleModel",
      record.trip.vehicleModelSnapshot,
    ),
    pricingKind: record.trip.pricingKind,
    packageId: readSnapshotNullableString(
      raw,
      "packageId",
      record.trip.packageId,
    ),
    amountCents,
    currency,
    paymentStatus: record.trip.paymentStatus,
    provider: readSnapshotString(raw, "provider", record.payment.provider),
    cardBrand,
    cardLast4,
  };
}

export function mapIndividualReceiptListItemDto(
  record: IndividualReceiptListRecord,
): IndividualReceiptListItemDto {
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
    },
  };
}

export function mapIndividualReceiptDto(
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
    snapshot: projectSafeReceiptSnapshot(record),
  };
}
