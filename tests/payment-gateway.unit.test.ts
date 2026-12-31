import { describe, expect, it } from "vitest";
import {
  createSimulatedPaymentGateway,
  type PaymentChargeRequest,
  type PaymentMethodInput,
} from "../src/services/payment-gateway.service.js";

const gateway = createSimulatedPaymentGateway({ allowSimulation: true });

function chargeRequest(
  paymentMethod?: PaymentMethodInput,
): PaymentChargeRequest {
  return {
    holdId: "00000000-0000-4000-8000-000000000001",
    amountCents: 12000,
    currency: "USD",
    idempotencyKey: "gateway-unit-key-0001",
    ...(paymentMethod ? { paymentMethod } : {}),
  };
}

describe("simulated payment gateway safe card metadata", () => {
  it("never fabricates card metadata when paymentMethod is absent or last4 is invalid", async () => {
    const absent = await gateway.charge(chargeRequest());
    expect(absent.status).toBe("succeeded");
    expect(absent.card).toBeNull();

    for (const paymentMethod of [
      { type: "card" } as const,
      { type: "card", brand: "visa" } as const,
      { type: "card", brand: "visa", last4: "" } as const,
      { type: "card", brand: "visa", last4: "12" } as const,
      { type: "card", brand: "visa", last4: "12ab" } as const,
      { type: "card", brand: "visa", last4: "42420" } as const,
    ]) {
      const result = await gateway.charge(
        chargeRequest(paymentMethod as PaymentMethodInput),
      );
      expect(result.status, JSON.stringify(paymentMethod)).toBe("succeeded");
      expect(result.card, JSON.stringify(paymentMethod)).toBeNull();
    }
  });

  it("returns the actual submitted last4 and neutral card brand when brand is omitted", async () => {
    const explicitBrand = await gateway.charge(
      chargeRequest({ type: "card", brand: "mastercard", last4: "5555" }),
    );
    expect(explicitBrand.status).toBe("succeeded");
    expect(explicitBrand.card).toEqual({
      brand: "mastercard",
      last4: "5555",
    });

    const trimmedActual = await gateway.charge(
      chargeRequest({ type: "card", last4: " 9876 " }),
    );
    expect(trimmedActual.card).toEqual({ brand: "card", last4: "9876" });

    const unknownBrand = await gateway.charge(
      chargeRequest({
        type: "card",
        brand: "discover",
        last4: "9876",
      }),
    );
    expect(unknownBrand.card).toEqual({ brand: "card", last4: "9876" });
  });

  it("preserves simulated decline and cancellation outcomes", async () => {
    const declinedByLast4 = await gateway.charge(
      chargeRequest({ type: "card", brand: "visa", last4: "0002" }),
    );
    expect(declinedByLast4.status).toBe("failed");
    expect(declinedByLast4.failureCode).toBe("CARD_DECLINED");
    expect(declinedByLast4.card).toEqual({ brand: "visa", last4: "0002" });

    const declinedByToken = await gateway.charge(
      chargeRequest({
        type: "card",
        brand: "visa",
        last4: "5555",
        token: "tok_declined",
      }),
    );
    expect(declinedByToken.status).toBe("failed");
    expect(declinedByToken.failureCode).toBe("CARD_DECLINED");

    const cancelled = await gateway.charge(
      chargeRequest({
        type: "card",
        brand: "amex",
        last4: "3782",
        token: "tok_cancelled",
      }),
    );
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.failureCode).toBe("PAYMENT_CANCELLED");
    expect(cancelled.card).toEqual({ brand: "amex", last4: "3782" });
  });
});
