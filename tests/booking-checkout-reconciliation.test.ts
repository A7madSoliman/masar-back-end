import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { prisma } from "../src/config/prisma.js";
import {
  buildCheckoutRequestFingerprint,
  DEFAULT_HOLD_TTL_MS,
  IN_FLIGHT_HOLD_GRACE_MS,
  resolveCheckoutP2002Error,
} from "../src/services/booking-checkout.service.js";
import type { PaymentMethodInput } from "../src/services/payment-gateway.service.js";
import {
  BASE_NOW_MS,
  bookingClock,
  checkoutViaApi,
  createCustomBookingApp,
  createDeferred,
  createGatedGateway,
  createHoldViaApi,
  createScriptedGateway,
  personalUserA,
  personalUserB,
  registerBookingCheckoutLifecycle,
  setReferenceCounter,
  singleUnitClassId,
  singleUnitModelId,
  TEST_IDEMPOTENCY_PREFIX,
  TEST_TRIP_COUNTER_SCOPE,
  testApp,
} from "./helpers/booking-checkout.harness.js";

registerBookingCheckoutLifecycle();

describe("BE-004 Checkout Reconciliation, Request Fingerprints & P2002 Races", () => {
  it("emits sanitized reconciliation and gateway error logs without card/token/PII leakage on 502, slow-capture 410, and Stage-3 overflow", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const secretToken = "tok_ultra_secret_never_log_987654";

    try {
      // 1. Stage-2 gateway throw -> 502 with sanitized payment_gateway_error log.
      const throwingGateway = createScriptedGateway(() => {
        throw new Error("Simulated upstream gateway timeout");
      });
      const throwingApp = createCustomBookingApp({
        paymentGateway: throwingGateway.gateway,
      });
      const hold1Res = await createHoldViaApi(
        throwingApp,
        {},
        personalUserA.cookie,
      );
      const hold1Id = hold1Res.body.data.hold.id as string;

      const res502 = await checkoutViaApi(
        throwingApp,
        hold1Id,
        `${TEST_IDEMPOTENCY_PREFIX}log-502`,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: {
              type: "card",
              brand: "visa",
              last4: "4242",
              token: secretToken,
            },
          },
        },
      );
      expect(res502.status).toBe(502);

      const payment1 = await prisma.payment.findFirst({
        where: { bookingHoldId: hold1Id },
        select: { id: true },
      });
      const gatewayErrorEntry = errorSpy.mock.calls.find(
        (args) =>
          typeof args[1] === "object" &&
          args[1] !== null &&
          (args[1] as Record<string, unknown>).event ===
            "payment_gateway_error",
      );
      expect(gatewayErrorEntry).toBeDefined();
      expect(gatewayErrorEntry?.[1]).toMatchObject({
        event: "payment_gateway_error",
        paymentId: payment1?.id,
        holdId: hold1Id,
        errorName: "Error",
        errorMessage: "Simulated upstream gateway timeout",
      });

      // 2. Stage-3 slow capture expiry -> 409 PAYMENT_RECONCILIATION_PENDING with payment_reconciliation_required log.
      errorSpy.mockClear();
      const slowGateway = createScriptedGateway(() => {
        bookingClock.nowMs =
          BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + IN_FLIGHT_HOLD_GRACE_MS + 5_000;
        return {
          status: "succeeded",
          provider: "test-gateway",
          providerReference: "test_log_late_capture",
          card: { brand: "visa", last4: "4242" },
        };
      });
      const slowApp = createCustomBookingApp({
        paymentGateway: slowGateway.gateway,
      });
      const hold2Res = await createHoldViaApi(
        slowApp,
        { vehicleModelId: "bmw-5-series" },
        personalUserA.cookie,
      );
      const hold2Id = hold2Res.body.data.hold.id as string;

      const res409 = await checkoutViaApi(
        slowApp,
        hold2Id,
        `${TEST_IDEMPOTENCY_PREFIX}log-409-reconcile`,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: {
              type: "card",
              brand: "visa",
              last4: "4242",
              token: secretToken,
            },
          },
        },
      );
      expect(res409.status).toBe(409);
      expect(res409.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");

      const payment2 = await prisma.payment.findFirst({
        where: { bookingHoldId: hold2Id },
        select: { id: true },
      });
      const lateCaptureLog = errorSpy.mock.calls.find(
        (args) =>
          typeof args[1] === "object" &&
          args[1] !== null &&
          (args[1] as Record<string, unknown>).event ===
            "payment_reconciliation_required",
      );
      expect(lateCaptureLog).toBeDefined();
      expect(lateCaptureLog?.[1]).toMatchObject({
        event: "payment_reconciliation_required",
        paymentId: payment2?.id,
        holdId: hold2Id,
        provider: "test-gateway",
        providerReference: "test_log_late_capture",
        amountCents: hold2Res.body.data.hold.quotedFareCents,
        currency: "USD",
        reason: "hold_expired_during_capture",
        metadataPersisted: true,
      });

      // 3. Stage-3 reference overflow -> 503 with payment_reconciliation_required log.
      errorSpy.mockClear();
      bookingClock.nowMs = BASE_NOW_MS;
      await setReferenceCounter(TEST_TRIP_COUNTER_SCOPE, 9999);
      const overflowGateway = createScriptedGateway(() => ({
        status: "succeeded",
        provider: "test-gateway",
        providerReference: "test_log_overflow_capture",
        card: { brand: "visa", last4: "4242" },
      }));
      const overflowApp = createCustomBookingApp({
        paymentGateway: overflowGateway.gateway,
      });
      const hold3Res = await createHoldViaApi(
        overflowApp,
        { vehicleClassId: "luxury-sedan", vehicleModelId: "bmw-7-series" },
        personalUserA.cookie,
      );
      const hold3Id = hold3Res.body.data.hold.id as string;

      const res503 = await checkoutViaApi(
        overflowApp,
        hold3Id,
        `${TEST_IDEMPOTENCY_PREFIX}log-503`,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: {
              type: "card",
              brand: "visa",
              last4: "4242",
              token: secretToken,
            },
          },
        },
      );
      expect(res503.status).toBe(503);

      const payment3 = await prisma.payment.findFirst({
        where: { bookingHoldId: hold3Id },
        select: { id: true },
      });
      const overflowLog = errorSpy.mock.calls.find(
        (args) =>
          typeof args[1] === "object" &&
          args[1] !== null &&
          (args[1] as Record<string, unknown>).event ===
            "payment_reconciliation_required",
      );
      expect(overflowLog).toBeDefined();
      expect(overflowLog?.[1]).toMatchObject({
        event: "payment_reconciliation_required",
        paymentId: payment3?.id,
        holdId: hold3Id,
        provider: "test-gateway",
        providerReference: "test_log_overflow_capture",
        amountCents: hold3Res.body.data.hold.quotedFareCents,
        currency: "USD",
        reason: "CHECKOUT_REFERENCE_EXHAUSTED",
        metadataPersisted: true,
      });

      const allSerializedLogs = JSON.stringify(errorSpy.mock.calls);
      expect(allSerializedLogs).not.toContain(secretToken);
      expect(allSerializedLogs).not.toContain("4242");
      expect(allSerializedLogs).not.toContain(personalUserA.email);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("serializes Stage-3 finalization on vehicle_classes FOR UPDATE and re-evaluates expiry after the class lock to prevent single-unit oversell", async () => {
    const gated = createGatedGateway();
    const app = createCustomBookingApp({ paymentGateway: gated.gateway });

    const holdARes = await createHoldViaApi(
      app,
      {
        vehicleClassId: singleUnitClassId,
        vehicleModelId: singleUnitModelId,
      },
      personalUserA.cookie,
    );
    expect(holdARes.status).toBe(201);
    const holdAId = holdARes.body.data.hold.id as string;
    const holdAExpiresAtMs = Date.parse(
      holdARes.body.data.hold.expiresAt as string,
    );

    const checkoutPromise = request(app)
      .post("/api/v1/booking/payments")
      .set("Cookie", personalUserA.cookie)
      .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}stage3-class-lock`)
      .send({ holdId: holdAId })
      .then((res) => res);

    await gated.entered;

    const classLocked = createDeferred<void>();
    const releaseClassLock = createDeferred<void>();
    let blockerTxId: string | null = null;

    // Hold the vehicle_classes row lock (simulating a concurrent createHold)
    // while releasing Stage 3 so Stage 3 blocks on vehicle_classes FOR UPDATE.
    const blockerTx = prisma.$transaction(
      async (tx) => {
        const txRows = await tx.$queryRaw<Array<{ txid: string }>>`
          SELECT pg_current_xact_id()::text AS txid
        `;
        blockerTxId = txRows[0]?.txid ?? null;
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM vehicle_classes WHERE id = ${singleUnitClassId}::uuid FOR UPDATE
        `;
        classLocked.resolve();
        await releaseClassLock.promise;
      },
      { maxWait: 5000, timeout: 10000 },
    );

    try {
      await classLocked.promise;
      gated.release();

      // Wait deterministically until Stage 3 is blocked on blockerTx's row lock.
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && blockerTxId !== null) {
        const waitingRows = await prisma.$queryRaw<Array<{ waiting: number }>>`
          SELECT COUNT(*)::int AS waiting
          FROM pg_locks
          WHERE granted = false
            AND locktype = 'transactionid'
            AND transactionid::text = ${blockerTxId}
        `;
        if ((waitingRows[0]?.waiting ?? 0) > 0) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      // Advance clock past holdA expiry while Stage 3 is waiting on vehicle_classes.
      bookingClock.nowMs = holdAExpiresAtMs + 1000;
    } finally {
      releaseClassLock.resolve();
      await blockerTx;
    }

    const checkoutRes = await checkoutPromise;
    expect(checkoutRes.status).toBe(409);
    expect(checkoutRes.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");

    // Because Stage 3 refused to confirm past expiry after acquiring the class
    // lock, personalUserB can cleanly claim the single unit with zero oversell.
    const holdBRes = await createHoldViaApi(
      app,
      {
        vehicleClassId: singleUnitClassId,
        vehicleModelId: singleUnitModelId,
        contactEmail: personalUserB.email,
      },
      personalUserB.cookie,
    );
    expect(holdBRes.status).toBe(201);

    const [activeTrips, activeHolds] = await Promise.all([
      prisma.trip.count({
        where: {
          vehicleClassId: singleUnitClassId,
          status: { in: ["booked", "inProgress"] },
        },
      }),
      prisma.bookingHold.count({
        where: {
          vehicleClassId: singleUnitClassId,
          status: "active",
          expiresAt: { gt: new Date(bookingClock.nowMs) },
        },
      }),
    ]);
    expect(activeTrips).toBe(0);
    expect(activeHolds).toBe(1);
  });

  it("returns 409 PAYMENT_RECONCILIATION_PENDING, persists providerReference, and logs hold_released_during_capture when a hold is released mid-capture", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { gateway, calls } = createScriptedGateway(
        async (chargeRequest) => {
          await prisma.bookingHold.update({
            where: { id: chargeRequest.holdId },
            data: { status: "released" },
          });
          return {
            status: "succeeded",
            provider: "test-gateway",
            providerReference: "test_released_during_capture",
            card: { brand: "visa", last4: "4242" },
          };
        },
      );
      const app = createCustomBookingApp({ paymentGateway: gateway });
      const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const res = await checkoutViaApi(
        app,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}released-during-charge`,
        { cookie: personalUserA.cookie },
      );
      expect(res.status).toBe(409);
      expect(res.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");
      expect(calls).toHaveLength(1);

      const [holdRow, payments, tripCount] = await Promise.all([
        prisma.bookingHold.findUnique({
          where: { id: holdId },
          select: { status: true },
        }),
        prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
      ]);
      expect(holdRow?.status).toBe("released");
      expect(payments).toHaveLength(1);
      expect(payments[0]).toMatchObject({
        status: "pending",
        provider: "test-gateway",
        providerReference: "test_released_during_capture",
        tripId: null,
      });
      expect(tripCount).toBe(0);

      const reconcileLog = errorSpy.mock.calls.find(
        (args) =>
          typeof args[1] === "object" &&
          args[1] !== null &&
          (args[1] as Record<string, unknown>).event ===
            "payment_reconciliation_required",
      );
      expect(reconcileLog).toBeDefined();
      expect(reconcileLog?.[1]).toMatchObject({
        event: "payment_reconciliation_required",
        paymentId: payments[0]?.id,
        holdId,
        provider: "test-gateway",
        providerReference: "test_released_during_capture",
        reason: "hold_released_during_capture",
        metadataPersisted: true,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("validates Idempotency-Key replay payloads with a stored request fingerprint and falls back safely for legacy null rows", async () => {
    const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
    const holdId = holdRes.body.data.hold.id as string;
    const key = `${TEST_IDEMPOTENCY_PREFIX}fingerprint-replay`;
    const token = "tok_opaque_secret_value_123";
    const paymentMethod: PaymentMethodInput = {
      type: "card",
      brand: "visa",
      last4: "9876",
      token,
    };

    const firstRes = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
      body: { paymentMethod, simulateOutcome: "success" },
    });
    expect(firstRes.status).toBe(201);
    expect(firstRes.body.data.payment.card).toEqual({
      brand: "visa",
      last4: "9876",
    });
    expect(firstRes.body.data.receipt.snapshot).toMatchObject({
      cardBrand: "visa",
      cardLast4: "9876",
    });

    const expectedFingerprint = buildCheckoutRequestFingerprint({
      holdId,
      idempotencyKey: key,
      paymentMethod,
      simulateOutcome: "success",
    });
    expect(expectedFingerprint).not.toBe(
      buildCheckoutRequestFingerprint({
        holdId,
        idempotencyKey: key,
        paymentMethod: { ...paymentMethod, token: "tok_other_value_456" },
        simulateOutcome: "success",
      }),
    );

    const paymentRow = await prisma.payment.findFirst({
      where: { bookingHoldId: holdId },
    });
    expect(paymentRow?.requestFingerprint).toBe(expectedFingerprint);
    expect(JSON.stringify(paymentRow)).not.toContain(token);

    const identicalReplay = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
      body: { paymentMethod, simulateOutcome: "success" },
    });
    expect(identicalReplay.status).toBe(200);
    expect(identicalReplay.body.data.idempotentReplay).toBe(true);

    const omittedPayload = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
    });
    expect(omittedPayload.status).toBe(409);
    expect(omittedPayload.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    const changedToken = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
      body: {
        paymentMethod: { ...paymentMethod, token: "tok_other_value_456" },
        simulateOutcome: "success",
      },
    });
    expect(changedToken.status).toBe(409);
    expect(changedToken.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    const changedOutcome = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
      body: { paymentMethod, simulateOutcome: "failure" },
    });
    expect(changedOutcome.status).toBe(409);
    expect(changedOutcome.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    const changedCard = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
      body: {
        paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
        simulateOutcome: "success",
      },
    });
    expect(changedCard.status).toBe(409);
    expect(changedCard.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    // Legacy/seeded rows without a fingerprint fall back to safe card metadata.
    await prisma.payment.update({
      where: { id: paymentRow!.id },
      data: { requestFingerprint: null },
    });
    const legacyReplay = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
      body: {
        paymentMethod: {
          type: "card",
          brand: "visa",
          last4: "9876",
          token: "tok_other_value_456",
        },
        simulateOutcome: "failure",
      },
    });
    expect(legacyReplay.status).toBe(200);
    expect(legacyReplay.body.data.idempotentReplay).toBe(true);
    expect(legacyReplay.body.data.payment.card).toEqual({
      brand: "visa",
      last4: "9876",
    });

    const legacyMismatch = await checkoutViaApi(testApp, holdId, key, {
      cookie: personalUserA.cookie,
      body: {
        paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
      },
    });
    expect(legacyMismatch.status).toBe(409);
    expect(legacyMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("returns a uniform 409 IDEMPOTENCY_CONFLICT message for cross-actor replays regardless of whether holdId matches", async () => {
    const holdARes = await createHoldViaApi(
      testApp,
      { vehicleModelId: "mercedes-e-class" },
      personalUserA.cookie,
    );
    const holdBRes = await createHoldViaApi(
      testApp,
      { vehicleModelId: "bmw-5-series" },
      personalUserB.cookie,
    );
    expect(holdARes.status).toBe(201);
    expect(holdBRes.status).toBe(201);
    const holdAId = holdARes.body.data.hold.id as string;
    const holdBId = holdBRes.body.data.hold.id as string;
    const key = `${TEST_IDEMPOTENCY_PREFIX}uniform-oracle`;

    const ownerCheckout = await checkoutViaApi(testApp, holdAId, key, {
      cookie: personalUserA.cookie,
    });
    expect(ownerCheckout.status).toBe(201);

    const attackerSameHold = await checkoutViaApi(testApp, holdAId, key, {
      cookie: personalUserB.cookie,
    });
    const attackerDifferentHold = await checkoutViaApi(testApp, holdBId, key, {
      cookie: personalUserB.cookie,
    });

    expect(attackerSameHold.status).toBe(409);
    expect(attackerDifferentHold.status).toBe(409);
    expect(attackerSameHold.body).toEqual(attackerDifferentHold.body);
    expect(attackerSameHold.body.data.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("rejects mismatched replay payloads with 409 IDEMPOTENCY_CONFLICT for failed, cancelled, and in-flight pending payments", async () => {
    const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;

    // 1. Failed payment fingerprint mismatch
    const failedKey = `${TEST_IDEMPOTENCY_PREFIX}fp-failed`;
    const failedOriginal = await checkoutViaApi(testApp, holdId, failedKey, {
      cookie: personalUserA.cookie,
      body: {
        paymentMethod: { type: "card", brand: "visa", last4: "4242" },
        simulateOutcome: "failure",
      },
    });
    expect(failedOriginal.status).toBe(402);

    const failedIdenticalReplay = await checkoutViaApi(
      testApp,
      holdId,
      failedKey,
      {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
          simulateOutcome: "failure",
        },
      },
    );
    expect(failedIdenticalReplay.status).toBe(402);

    const failedMismatch = await checkoutViaApi(testApp, holdId, failedKey, {
      cookie: personalUserA.cookie,
      body: {
        paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
        simulateOutcome: "failure",
      },
    });
    expect(failedMismatch.status).toBe(409);
    expect(failedMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    // 2. Cancelled payment fingerprint mismatch
    const cancelledKey = `${TEST_IDEMPOTENCY_PREFIX}fp-cancelled`;
    const cancelledOriginal = await checkoutViaApi(
      testApp,
      holdId,
      cancelledKey,
      {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
          simulateOutcome: "cancellation",
        },
      },
    );
    expect(cancelledOriginal.status).toBe(409);
    expect(cancelledOriginal.body.data.code).toBe("PAYMENT_CANCELLED");

    const cancelledMismatch = await checkoutViaApi(
      testApp,
      holdId,
      cancelledKey,
      {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "amex", last4: "3782" },
          simulateOutcome: "cancellation",
        },
      },
    );
    expect(cancelledMismatch.status).toBe(409);
    expect(cancelledMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    // 3. In-flight pending payment fingerprint mismatch
    const gated = createGatedGateway();
    const gatedApp = createCustomBookingApp({
      paymentGateway: gated.gateway,
    });
    const pendingKey = `${TEST_IDEMPOTENCY_PREFIX}fp-pending`;
    const inFlightPromise = request(gatedApp)
      .post("/api/v1/booking/payments")
      .set("Cookie", personalUserA.cookie)
      .set("Idempotency-Key", pendingKey)
      .send({
        holdId,
        paymentMethod: { type: "card", brand: "visa", last4: "4242" },
      })
      .then((res) => res);

    await gated.entered;

    const pendingMismatch = await checkoutViaApi(gatedApp, holdId, pendingKey, {
      cookie: personalUserA.cookie,
      body: {
        paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
      },
    });
    expect(pendingMismatch.status).toBe(409);
    expect(pendingMismatch.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    const pendingIdentical = await checkoutViaApi(
      gatedApp,
      holdId,
      pendingKey,
      {
        cookie: personalUserA.cookie,
        body: {
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
        },
      },
    );
    expect(pendingIdentical.status).toBe(409);
    expect(pendingIdentical.body.data.code).toBe("PAYMENT_IN_PROGRESS");

    gated.release();
    const completed = await inFlightPromise;
    expect(completed.status).toBe(201);
    expect(gated.calls).toHaveLength(1);
  });

  it("enforces the one-pending-payment-per-hold unique index and maps P2002 races to PAYMENT_IN_PROGRESS and IDEMPOTENCY_CONFLICT", async () => {
    const holdARes = await createHoldViaApi(
      testApp,
      { vehicleModelId: "mercedes-e-class" },
      personalUserA.cookie,
    );
    const holdBRes = await createHoldViaApi(
      testApp,
      { vehicleModelId: "bmw-5-series" },
      personalUserA.cookie,
    );
    expect(holdARes.status).toBe(201);
    expect(holdBRes.status).toBe(201);
    const holdAId = holdARes.body.data.hold.id as string;
    const holdBId = holdBRes.body.data.hold.id as string;
    const firstKey = `${TEST_IDEMPOTENCY_PREFIX}p2002-pending-a`;

    const pendingA = await prisma.payment.create({
      data: {
        bookingHoldId: holdAId,
        idempotencyKey: firstKey,
        amountCents: 5000,
        currency: "USD",
        status: "pending",
        provider: "pending",
        requestFingerprint: "a".repeat(64),
      },
      select: { id: true },
    });

    let pendingError: unknown;
    try {
      await prisma.payment.create({
        data: {
          bookingHoldId: holdAId,
          idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}p2002-pending-b`,
          amountCents: 5000,
          currency: "USD",
          status: "pending",
          provider: "pending",
          requestFingerprint: "b".repeat(64),
        },
      });
    } catch (err) {
      pendingError = err;
    }
    expect(pendingError).toBeDefined();
    expect(resolveCheckoutP2002Error(pendingError)).toMatchObject({
      statusCode: 409,
      code: "PAYMENT_IN_PROGRESS",
    });

    let keyError: unknown;
    try {
      await prisma.payment.create({
        data: {
          bookingHoldId: holdBId,
          idempotencyKey: firstKey,
          amountCents: 5000,
          currency: "USD",
          status: "pending",
          provider: "pending",
          requestFingerprint: "c".repeat(64),
        },
      });
    } catch (err) {
      keyError = err;
    }
    expect(keyError).toBeDefined();
    expect(resolveCheckoutP2002Error(keyError)).toMatchObject({
      statusCode: 409,
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(
      resolveCheckoutP2002Error(new Error("not a Prisma error")),
    ).toBeNull();
    expect(await prisma.payment.count({ where: { id: pendingA.id } })).toBe(1);
  });
});
