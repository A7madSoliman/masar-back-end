import crypto from "node:crypto";
import { env } from "../config/env.js";

export type PaymentGatewayOutcome = "succeeded" | "failed" | "cancelled";

export interface SafeCardMetadata {
  brand: string;
  last4: string;
}

export interface PaymentMethodInput {
  type: "card";
  brand?: string;
  last4?: string;
  token?: string;
}

export interface PaymentChargeRequest {
  holdId: string;
  amountCents: number;
  currency: string;
  idempotencyKey: string;
  paymentMethod?: PaymentMethodInput;
  simulateOutcome?: "success" | "failure" | "cancellation";
}

export interface PaymentChargeResult {
  status: PaymentGatewayOutcome;
  provider: string;
  providerReference: string;
  card: SafeCardMetadata | null;
  failureCode?: string;
  failureMessage?: string;
}

export interface PaymentGateway {
  charge(request: PaymentChargeRequest): Promise<PaymentChargeResult>;
}

export interface SimulatedPaymentGatewayOptions {
  allowSimulation?: boolean;
}

const ALLOWED_CARD_BRANDS = new Set(["visa", "mastercard", "amex", "card"]);

function extractSafeCardMetadata(
  paymentMethod?: PaymentMethodInput,
): SafeCardMetadata | null {
  if (!paymentMethod) {
    return null;
  }
  const rawLast4 = paymentMethod.last4?.trim() ?? "";
  if (!/^\d{4}$/.test(rawLast4)) {
    return null;
  }
  const rawBrand = paymentMethod.brand?.trim().toLowerCase() ?? "card";
  const brand = ALLOWED_CARD_BRANDS.has(rawBrand) ? rawBrand : "card";
  return { brand, last4: rawLast4 };
}

/**
 * Sandbox/test-mode payment gateway adapter.
 * Never accepts, persists, or logs raw PANs, CVVs, or full card numbers.
 * Replace this adapter with a live PSP implementation behind the same PaymentGateway interface.
 */
export function createSimulatedPaymentGateway(
  options: SimulatedPaymentGatewayOptions = {},
): PaymentGateway {
  const allowSimulation =
    options.allowSimulation ?? env.NODE_ENV !== "production";

  return {
    async charge(request: PaymentChargeRequest): Promise<PaymentChargeResult> {
      const provider = "simulated";
      const providerReference = `sim_${crypto.randomBytes(12).toString("hex")}`;
      const card = extractSafeCardMetadata(request.paymentMethod);

      if (allowSimulation) {
        if (
          request.simulateOutcome === "failure" ||
          request.paymentMethod?.token === "tok_declined" ||
          request.paymentMethod?.last4 === "0002"
        ) {
          return {
            status: "failed",
            provider,
            providerReference,
            card,
            failureCode: "CARD_DECLINED",
            failureMessage: "Payment was declined by the payment provider",
          };
        }

        if (
          request.simulateOutcome === "cancellation" ||
          request.paymentMethod?.token === "tok_cancelled"
        ) {
          return {
            status: "cancelled",
            provider,
            providerReference,
            card,
            failureCode: "PAYMENT_CANCELLED",
            failureMessage: "Payment was cancelled before completion",
          };
        }
      } else if (
        request.paymentMethod?.token === "tok_declined" ||
        request.paymentMethod?.token === "tok_cancelled"
      ) {
        return {
          status: "failed",
          provider,
          providerReference,
          card,
          failureCode: "INVALID_PAYMENT_TOKEN",
          failureMessage: "Payment token is not valid in this environment",
        };
      }

      return {
        status: "succeeded",
        provider,
        providerReference,
        card,
      };
    },
  };
}
