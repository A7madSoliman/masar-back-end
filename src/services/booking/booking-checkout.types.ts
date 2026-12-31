import type { Prisma } from "../../generated/prisma/client.js";
import type {
  BookingHoldStatus,
  BookingService,
  BookingTiming,
  PaymentStatus,
  PricingKind,
  TripLifecycleStatus,
  TripPaymentStatus,
  TripScope,
} from "../../generated/prisma/enums.js";
import type {
  PaymentGateway,
  PaymentMethodInput,
  SafeCardMetadata,
} from "../payment-gateway.service.js";

export const DEFAULT_HOLD_TTL_MS = 10 * 60 * 1000;
export const IN_FLIGHT_HOLD_GRACE_MS = 2 * 60 * 1000;
export const MAX_ACTIVE_HOLDS_PER_ACTOR = 5;
export const PENDING_PAYMENT_PROVIDER = "pending";

export interface BookingActor {
  userId: string | null;
  email: string | null;
  fullName?: string | null;
  guestHoldToken?: string | null;
}

export interface BookingHoldDto {
  id: string;
  scope: TripScope;
  organizationId: string | null;
  status: BookingHoldStatus;
  service: BookingService;
  timing: BookingTiming;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours: number | null;
  scheduledAt: string;
  passengers: number;
  luggage: number;
  pricingKind: PricingKind;
  packageId: string | null;
  quotedFareCents: number;
  currency: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  passengerName: string;
  passengerPhone: string | null;
  isAirportPickup: boolean;
  flightNumber: string | null;
  expiresAt: string;
  expiresInMs: number;
  vehicleClass: {
    id: string;
    slug: string;
    nameEn: string;
    nameAr: string;
    nameFr: string;
  };
  vehicleModel: {
    id: string;
    slug: string;
    displayName: string;
    priceDeltaCents: number;
  } | null;
  createdAt: string;
}

export interface CreateHoldResultDto {
  hold: BookingHoldDto;
  guestHoldToken: string | null;
}

export interface ReleaseHoldResultDto {
  id: string;
  status: "released" | "expired";
  releasedAt: string;
}

export interface CheckoutTripDto {
  id: string;
  reference: string;
  scope: TripScope;
  organizationId: string | null;
  requesterMemberId: string | null;
  requesterNameSnapshot: string | null;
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
}

export interface CheckoutPaymentDto {
  id: string;
  tripId: string;
  bookingHoldId: string | null;
  idempotencyKey: string;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  provider: string;
  providerReference: string | null;
  paidAt: string | null;
  card: SafeCardMetadata | null;
}

export interface CheckoutReceiptDto {
  id: string;
  tripId: string;
  paymentId: string;
  receiptReference: string;
  amountCents: number;
  currency: string;
  issuedAt: string;
  snapshot: Prisma.JsonValue;
}

export interface CheckoutResponseDto {
  bookingReference: string;
  confirmedAt: string;
  paymentStatus: "paid";
  idempotentReplay: boolean;
  trip: CheckoutTripDto;
  payment: CheckoutPaymentDto;
  receipt: CheckoutReceiptDto;
}

export interface CheckoutHoldInput {
  holdId: string;
  idempotencyKey: string;
  paymentMethod?: PaymentMethodInput;
  simulateOutcome?: "success" | "failure" | "cancellation";
}

export interface CheckoutHoldHttpResult {
  httpStatus: 200 | 201;
  data: CheckoutResponseDto;
}

export interface BookingCheckoutServiceOptions {
  now?: () => Date;
  holdTtlMs?: number;
  maxActiveHoldsPerActor?: number;
  jwtSecret?: string;
  paymentGateway?: PaymentGateway;
  allowPaymentSimulation?: boolean;
}

export interface CheckoutHoldActionOptions {
  getNow: () => Date;
  holdTtlMs: number;
  jwtSecret: string;
  paymentGateway: PaymentGateway;
}

export type CheckoutTxOutcome =
  | { outcome: "created_success"; payload: CheckoutResponseDto }
  | { outcome: "replayed_success"; payload: CheckoutResponseDto }
  | { outcome: "payment_in_progress" }
  | { outcome: "expired" }
  | { outcome: "released" }
  | { outcome: "reconciliation_pending"; reason: "expired" | "released" }
  | { outcome: "payment_failed"; failureMessage: string }
  | { outcome: "payment_cancelled"; failureMessage: string };

export type CheckoutStage1Result =
  | { kind: "outcome"; outcome: CheckoutTxOutcome }
  | {
      kind: "proceed";
      pendingPaymentId: string;
      amountCents: number;
      currency: string;
    };
