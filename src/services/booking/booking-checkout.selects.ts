import type { Prisma } from "../../generated/prisma/client.js";
import type {
  BookingHoldStatus,
  TripScope,
} from "../../generated/prisma/enums.js";
import { verifyGuestHoldToken } from "../../utils/references.js";
import type { SafeCardMetadata } from "../payment-gateway.service.js";
import {
  IN_FLIGHT_HOLD_GRACE_MS,
  PENDING_PAYMENT_PROVIDER,
} from "./booking-checkout.types.js";
import type {
  BookingActor,
  BookingHoldDto,
  CheckoutResponseDto,
} from "./booking-checkout.types.js";

export const BOOKING_HOLD_BASE_SELECT = {
  id: true,
  userId: true,
  organizationId: true,
  service: true,
  timing: true,
  pickupLocation: true,
  dropoffLocation: true,
  hours: true,
  scheduledAt: true,
  passengersCount: true,
  luggageCount: true,
  vehicleClassId: true,
  vehicleModelId: true,
  pricingKind: true,
  packageId: true,
  quotedFareCents: true,
  currency: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  passengerName: true,
  passengerPhone: true,
  isAirportPickup: true,
  flightNumber: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BookingHoldSelect;

export type HoldBaseRow = Prisma.BookingHoldGetPayload<{
  select: typeof BOOKING_HOLD_BASE_SELECT;
}>;

export const HOLD_VEHICLE_CLASS_SELECT = {
  id: true,
  slug: true,
  nameEn: true,
  nameAr: true,
  nameFr: true,
} satisfies Prisma.VehicleClassSelect;

export const HOLD_VEHICLE_MODEL_SELECT = {
  id: true,
  slug: true,
  displayName: true,
  priceDeltaCents: true,
} satisfies Prisma.VehicleModelSelect;

export const HOLD_ORGANIZATION_SELECT = {
  id: true,
  name: true,
} satisfies Prisma.OrganizationSelect;

export const HOLD_WITH_RELATIONS_SELECT = {
  ...BOOKING_HOLD_BASE_SELECT,
  vehicleClass: {
    select: HOLD_VEHICLE_CLASS_SELECT,
  },
  vehicleModel: {
    select: HOLD_VEHICLE_MODEL_SELECT,
  },
} satisfies Prisma.BookingHoldSelect;

export type HoldWithRelationsRow = Prisma.BookingHoldGetPayload<{
  select: typeof HOLD_WITH_RELATIONS_SELECT;
}>;

export const TRIP_DTO_SELECT = {
  id: true,
  reference: true,
  scope: true,
  organizationId: true,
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
  contactEmail: true,
  contactPhone: true,
  passengerName: true,
  passengerPhone: true,
  isAirportPickup: true,
  flightNumber: true,
} satisfies Prisma.TripSelect;

export type TripDtoRow = Prisma.TripGetPayload<{
  select: typeof TRIP_DTO_SELECT;
}>;

export const PAYMENT_DTO_SELECT = {
  id: true,
  tripId: true,
  bookingHoldId: true,
  idempotencyKey: true,
  amountCents: true,
  currency: true,
  status: true,
  provider: true,
  providerReference: true,
  requestFingerprint: true,
  paidAt: true,
} satisfies Prisma.PaymentSelect;

export type PaymentDtoRow = Prisma.PaymentGetPayload<{
  select: typeof PAYMENT_DTO_SELECT;
}>;

export const RECEIPT_DTO_SELECT = {
  id: true,
  tripId: true,
  paymentId: true,
  receiptReference: true,
  amountCents: true,
  currency: true,
  issuedAt: true,
  snapshotJson: true,
} satisfies Prisma.ReceiptSelect;

export type ReceiptDtoRow = Prisma.ReceiptGetPayload<{
  select: typeof RECEIPT_DTO_SELECT;
}>;

export function isSameHoldOwner(
  hold: { id: string; userId: string | null; contactEmail: string },
  actor: BookingActor,
  jwtSecret: string,
): boolean {
  if (hold.userId !== null) {
    return actor.userId !== null && actor.userId === hold.userId;
  }
  if (!actor.guestHoldToken) {
    return false;
  }
  return verifyGuestHoldToken(
    actor.guestHoldToken,
    hold.id,
    hold.contactEmail,
    jwtSecret,
  );
}

export async function lockBookingHoldRow(
  tx: Prisma.TransactionClient,
  holdId: string,
): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM booking_holds WHERE id = ${holdId}::uuid FOR UPDATE
  `;
}

export async function lockVehicleClassRow(
  tx: Prisma.TransactionClient,
  vehicleClassId: string,
): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM vehicle_classes WHERE id = ${vehicleClassId}::uuid FOR UPDATE
  `;
}

export async function incrementReferenceCounter(
  tx: Prisma.TransactionClient,
  scope: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ value: number }>>`
    INSERT INTO "reference_counters" ("scope", "value", "updated_at")
    VALUES (${scope}, 1, NOW())
    ON CONFLICT ("scope") DO UPDATE
    SET "value" = "reference_counters"."value" + 1,
        "updated_at" = NOW()
    RETURNING "value"
  `;
  return rows[0]?.value ?? 0;
}

export function mapHoldToDto(
  hold: HoldWithRelationsRow,
  now: Date,
): BookingHoldDto {
  const effectiveStatus: BookingHoldStatus =
    hold.status === "active" && hold.expiresAt.getTime() <= now.getTime()
      ? "expired"
      : hold.status;
  const expiresInMs =
    effectiveStatus === "active"
      ? Math.max(0, hold.expiresAt.getTime() - now.getTime())
      : 0;

  return {
    id: hold.id,
    scope: hold.organizationId ? "corporate" : "personal",
    organizationId: hold.organizationId,
    status: effectiveStatus,
    service: hold.service,
    timing: hold.timing,
    pickupLocation: hold.pickupLocation,
    dropoffLocation: hold.dropoffLocation,
    hours: hold.hours,
    scheduledAt: hold.scheduledAt.toISOString(),
    passengers: hold.passengersCount,
    luggage: hold.luggageCount,
    pricingKind: hold.pricingKind,
    packageId: hold.packageId,
    quotedFareCents: hold.quotedFareCents,
    currency: hold.currency.trim(),
    contactName: hold.contactName,
    contactEmail: hold.contactEmail,
    contactPhone: hold.contactPhone,
    passengerName: hold.passengerName,
    passengerPhone: hold.passengerPhone,
    isAirportPickup: hold.isAirportPickup,
    flightNumber: hold.flightNumber,
    expiresAt: hold.expiresAt.toISOString(),
    expiresInMs,
    vehicleClass: hold.vehicleClass,
    vehicleModel: hold.vehicleModel,
    createdAt: hold.createdAt.toISOString(),
  };
}

export function extractCardFromReceiptSnapshot(
  snapshot: Prisma.JsonValue,
): SafeCardMetadata | null {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    return null;
  }
  const record = snapshot as Record<string, unknown>;
  const brand =
    typeof record.cardBrand === "string" ? record.cardBrand : undefined;
  const last4 =
    typeof record.cardLast4 === "string" ? record.cardLast4 : undefined;
  if (!brand || !last4) {
    return null;
  }
  return { brand, last4 };
}

export function computeInFlightGraceExpiry(
  hold: { createdAt: Date; expiresAt: Date },
  now: Date,
  holdTtlMs: number,
): Date {
  const maxGraceExpiresAtMs =
    hold.createdAt.getTime() + holdTtlMs + IN_FLIGHT_HOLD_GRACE_MS;
  return new Date(
    Math.max(
      hold.expiresAt.getTime(),
      Math.min(maxGraceExpiresAtMs, now.getTime() + IN_FLIGHT_HOLD_GRACE_MS),
    ),
  );
}

export function buildPendingPaymentCreateData(params: {
  hold: { id: string; quotedFareCents: number; currency: string };
  idempotencyKey: string;
  requestFingerprint: string;
}): Prisma.PaymentUncheckedCreateInput {
  return {
    tripId: null,
    bookingHoldId: params.hold.id,
    idempotencyKey: params.idempotencyKey,
    amountCents: params.hold.quotedFareCents,
    currency: params.hold.currency.trim(),
    status: "pending",
    provider: PENDING_PAYMENT_PROVIDER,
    providerReference: null,
    requestFingerprint: params.requestFingerprint,
    paidAt: null,
  };
}

export function buildTripCreateData(params: {
  hold: HoldBaseRow;
  tripReference: string;
  scope: TripScope;
  organizationId: string | null;
  requesterMemberId: string | null;
  requesterNameSnapshot: string | null;
  vehicleClass: { slug: string; nameEn: string };
  vehicleModel: { displayName: string } | null;
  currency: string;
  now: Date;
}): Prisma.TripUncheckedCreateInput {
  const {
    hold,
    tripReference,
    scope,
    organizationId,
    requesterMemberId,
    requesterNameSnapshot,
    vehicleClass,
    vehicleModel,
    currency,
    now,
  } = params;

  return {
    reference: tripReference,
    scope,
    bookingHoldId: hold.id,
    userId: hold.userId,
    organizationId,
    requesterMemberId,
    service: hold.service,
    timing: hold.timing,
    status: "booked",
    paymentStatus: "paid",
    pickupLocation: hold.pickupLocation,
    dropoffLocation: hold.dropoffLocation,
    hours: hold.hours,
    scheduledAt: hold.scheduledAt,
    bookedAt: now,
    vehicleClassId: hold.vehicleClassId,
    vehicleModelId: hold.vehicleModelId,
    vehicleClassSlug: vehicleClass.slug,
    vehicleClassNameSnapshot: vehicleClass.nameEn,
    vehicleModelSnapshot: vehicleModel?.displayName ?? null,
    pricingKind: hold.pricingKind,
    packageId: hold.packageId,
    fareCents: hold.quotedFareCents,
    currency,
    requesterNameSnapshot,
    contactName: hold.contactName,
    contactEmail: hold.contactEmail,
    contactPhone: hold.contactPhone,
    passengerName: hold.passengerName,
    passengerPhone: hold.passengerPhone,
    isAirportPickup: hold.isAirportPickup,
    flightNumber: hold.flightNumber,
  };
}

export function buildReceiptSnapshotJson(params: {
  trip: TripDtoRow;
  payment: PaymentDtoRow;
  receiptReference: string;
  organizationName: string | null;
  requesterNameSnapshot: string | null;
  currency: string;
  card: SafeCardMetadata | null;
}): Prisma.InputJsonObject {
  const {
    trip,
    payment,
    receiptReference,
    organizationName,
    requesterNameSnapshot,
    currency,
    card,
  } = params;

  return {
    tripReference: trip.reference,
    receiptReference,
    scope: trip.scope,
    organizationName,
    requesterName: requesterNameSnapshot,
    passengerName: trip.passengerName,
    contactName: trip.contactName,
    contactEmail: trip.contactEmail,
    contactPhone: trip.contactPhone,
    pickupLocation: trip.pickupLocation,
    dropoffLocation: trip.dropoffLocation,
    hours: trip.hours,
    service: trip.service,
    timing: trip.timing,
    scheduledAt: trip.scheduledAt.toISOString(),
    bookedAt: trip.bookedAt.toISOString(),
    vehicleClass: trip.vehicleClassNameSnapshot,
    vehicleClassSlug: trip.vehicleClassSlug,
    vehicleModel: trip.vehicleModelSnapshot,
    pricingKind: trip.pricingKind,
    packageId: trip.packageId,
    amountCents: trip.fareCents,
    currency,
    paymentStatus: "paid",
    provider: payment.provider,
    providerReference: payment.providerReference,
    cardBrand: card?.brand ?? null,
    cardLast4: card?.last4 ?? null,
  };
}

export function buildCheckoutResponseDto(
  trip: TripDtoRow,
  payment: PaymentDtoRow,
  receipt: ReceiptDtoRow,
  card: SafeCardMetadata | null,
  idempotentReplay: boolean,
): CheckoutResponseDto {
  const confirmedAt = (payment.paidAt ?? trip.bookedAt).toISOString();

  return {
    bookingReference: trip.reference,
    confirmedAt,
    paymentStatus: "paid",
    idempotentReplay,
    trip: {
      id: trip.id,
      reference: trip.reference,
      scope: trip.scope,
      organizationId: trip.organizationId,
      requesterMemberId: trip.requesterMemberId,
      requesterNameSnapshot: trip.requesterNameSnapshot,
      status: trip.status,
      paymentStatus: trip.paymentStatus,
      service: trip.service,
      timing: trip.timing,
      pickupLocation: trip.pickupLocation,
      dropoffLocation: trip.dropoffLocation,
      hours: trip.hours,
      scheduledAt: trip.scheduledAt.toISOString(),
      bookedAt: trip.bookedAt.toISOString(),
      vehicleClassSlug: trip.vehicleClassSlug,
      vehicleClassName: trip.vehicleClassNameSnapshot,
      vehicleModel: trip.vehicleModelSnapshot,
      pricingKind: trip.pricingKind,
      packageId: trip.packageId,
      fareCents: trip.fareCents,
      currency: trip.currency.trim(),
      contactName: trip.contactName,
      contactEmail: trip.contactEmail,
      contactPhone: trip.contactPhone,
      passengerName: trip.passengerName,
      passengerPhone: trip.passengerPhone,
      isAirportPickup: trip.isAirportPickup,
      flightNumber: trip.flightNumber,
    },
    payment: {
      id: payment.id,
      tripId: trip.id,
      bookingHoldId: payment.bookingHoldId,
      idempotencyKey: payment.idempotencyKey,
      amountCents: payment.amountCents,
      currency: payment.currency.trim(),
      status: payment.status,
      provider: payment.provider,
      providerReference: payment.providerReference,
      paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
      card,
    },
    receipt: {
      id: receipt.id,
      tripId: receipt.tripId,
      paymentId: receipt.paymentId,
      receiptReference: receipt.receiptReference,
      amountCents: receipt.amountCents,
      currency: receipt.currency.trim(),
      issuedAt: receipt.issuedAt.toISOString(),
      snapshot: receipt.snapshotJson,
    },
  };
}
