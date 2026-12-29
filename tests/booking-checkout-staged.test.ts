import request from "supertest";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import {
  buildCheckoutRequestFingerprint,
  DEFAULT_HOLD_TTL_MS,
  IN_FLIGHT_HOLD_GRACE_MS,
} from "../src/services/booking-checkout.service.js";
import {
  BASE_NOW_MS,
  bookingClock,
  checkoutViaApi,
  createCustomBookingApp,
  createGatedGateway,
  createHoldViaApi,
  createScriptedGateway,
  personalUserA,
  registerBookingCheckoutLifecycle,
  setReferenceCounter,
  TEST_IDEMPOTENCY_PREFIX,
  TEST_RECEIPT_COUNTER_SCOPE,
  TEST_TRIP_COUNTER_SCOPE,
} from "./helpers/booking-checkout.harness.js";

registerBookingCheckoutLifecycle();

describe("BE-004 Staged Checkout, Gateway Isolation & Hold Grace Caps", () => {
  it("persists a pending payment intent in Stage 1, calls the gateway outside the transaction exactly once, and finalizes atomically", async () => {
    const observed: Array<{
      status: string;
      provider: string;
      fingerprint: string | null;
      tripId: string | null;
      trips: number;
    }> = [];
    const { gateway, calls } = createScriptedGateway(async (chargeRequest) => {
      const rows = await prisma.payment.findMany({
        where: { bookingHoldId: chargeRequest.holdId },
        select: {
          status: true,
          provider: true,
          requestFingerprint: true,
          tripId: true,
        },
      });
      const trips = await prisma.trip.count({
        where: { bookingHoldId: chargeRequest.holdId },
      });
      const row = rows[0];
      observed.push({
        status: row?.status ?? "missing",
        provider: row?.provider ?? "missing",
        fingerprint: row?.requestFingerprint ?? null,
        tripId: row?.tripId ?? null,
        trips,
      });
      return {
        status: "succeeded",
        provider: "test-gateway",
        providerReference: "test_ref_stage1",
        card: { brand: "mastercard", last4: "5454" },
      };
    });
    const app = createCustomBookingApp({ paymentGateway: gateway });
    const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;

    const res = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}stage1`,
      { cookie: personalUserA.cookie },
    );

    expect(res.status).toBe(201);
    expect(calls).toHaveLength(1);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({
      status: "pending",
      provider: "pending",
      tripId: null,
      trips: 0,
    });
    expect(observed[0]?.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    const paymentRow = await prisma.payment.findFirst({
      where: { bookingHoldId: holdId },
    });
    expect(paymentRow).toMatchObject({
      status: "succeeded",
      provider: "test-gateway",
      providerReference: "test_ref_stage1",
      tripId: res.body.data.trip.id,
    });
    expect(paymentRow?.requestFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.data.payment).toMatchObject({
      provider: "test-gateway",
      card: { brand: "mastercard", last4: "5454" },
    });

    const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
      prisma.trip.count({ where: { bookingHoldId: holdId } }),
      prisma.payment.count({ where: { bookingHoldId: holdId } }),
      prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
    ]);
    expect([tripsCount, paymentsCount, receiptsCount]).toEqual([1, 1, 1]);
  });

  it("returns immediate 409 PAYMENT_IN_PROGRESS for in-flight duplicate same-key and different-key requests, then 200 replay after finalization", async () => {
    const gated = createGatedGateway();
    const app = createCustomBookingApp({ paymentGateway: gated.gateway });
    const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;
    const sharedKey = `${TEST_IDEMPOTENCY_PREFIX}inflight-key`;

    const firstPromise = request(app)
      .post("/api/v1/booking/payments")
      .set("Cookie", personalUserA.cookie)
      .set("Idempotency-Key", sharedKey)
      .send({ holdId })
      .then((res) => res);

    await gated.entered;

    const duplicateSameKey = await checkoutViaApi(app, holdId, sharedKey, {
      cookie: personalUserA.cookie,
    });
    expect(duplicateSameKey.status).toBe(409);
    expect(duplicateSameKey.body.data.code).toBe("PAYMENT_IN_PROGRESS");

    const duplicateOtherKey = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}inflight-other`,
      { cookie: personalUserA.cookie },
    );
    expect(duplicateOtherKey.status).toBe(409);
    expect(duplicateOtherKey.body.data.code).toBe("PAYMENT_IN_PROGRESS");

    const releaseWhilePending = await request(app)
      .delete(`/api/v1/booking/holds/${holdId}`)
      .set("Cookie", personalUserA.cookie);
    expect(releaseWhilePending.status).toBe(409);
    expect(releaseWhilePending.body.data.code).toBe("PAYMENT_IN_PROGRESS");

    gated.release();
    const firstRes = await firstPromise;
    expect(firstRes.status).toBe(201);
    expect(firstRes.body.data.idempotentReplay).toBe(false);

    const replayRes = await checkoutViaApi(app, holdId, sharedKey, {
      cookie: personalUserA.cookie,
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.data.idempotentReplay).toBe(true);
    expect(replayRes.body.data.trip.reference).toBe(
      firstRes.body.data.trip.reference,
    );

    const afterConsumed = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}after-consumed`,
      { cookie: personalUserA.cookie },
    );
    expect(afterConsumed.status).toBe(409);
    expect(afterConsumed.body.data.code).toBe("HOLD_ALREADY_CONSUMED");

    expect(gated.calls).toHaveLength(1);
  });

  it("rejects concurrent checkouts that reuse the same Idempotency-Key on different holds with 409 IDEMPOTENCY_CONFLICT", async () => {
    const gated = createGatedGateway();
    const app = createCustomBookingApp({ paymentGateway: gated.gateway });
    const holdARes = await createHoldViaApi(
      app,
      { vehicleModelId: "mercedes-e-class" },
      personalUserA.cookie,
    );
    const holdBRes = await createHoldViaApi(
      app,
      { vehicleModelId: "bmw-5-series" },
      personalUserA.cookie,
    );
    expect(holdARes.status).toBe(201);
    expect(holdBRes.status).toBe(201);
    const holdAId = holdARes.body.data.hold.id as string;
    const holdBId = holdBRes.body.data.hold.id as string;
    const sharedKey = `${TEST_IDEMPOTENCY_PREFIX}cross-hold-same-key`;

    const firstPromise = request(app)
      .post("/api/v1/booking/payments")
      .set("Cookie", personalUserA.cookie)
      .set("Idempotency-Key", sharedKey)
      .send({ holdId: holdAId })
      .then((res) => res);

    await gated.entered;

    const conflictingRes = await checkoutViaApi(app, holdBId, sharedKey, {
      cookie: personalUserA.cookie,
    });
    expect(conflictingRes.status).toBe(409);
    expect(conflictingRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

    gated.release();
    const firstRes = await firstPromise;
    expect(firstRes.status).toBe(201);
    expect(gated.calls).toHaveLength(1);

    const [paymentsWithKey, holdBTrips, holdBStatus] = await Promise.all([
      prisma.payment.count({ where: { idempotencyKey: sharedKey } }),
      prisma.trip.count({ where: { bookingHoldId: holdBId } }),
      prisma.bookingHold.findUnique({
        where: { id: holdBId },
        select: { status: true },
      }),
    ]);
    expect(paymentsWithKey).toBe(1);
    expect(holdBTrips).toBe(0);
    expect(holdBStatus?.status).toBe("active");
  });

  it("returns 502 and keeps a pending payment without re-charging when the gateway throws", async () => {
    const { gateway, calls } = createScriptedGateway(() => {
      throw new Error("Simulated PSP timeout");
    });
    const app = createCustomBookingApp({ paymentGateway: gateway });
    const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;
    const key = `${TEST_IDEMPOTENCY_PREFIX}gateway-throws`;

    const res = await checkoutViaApi(app, holdId, key, {
      cookie: personalUserA.cookie,
    });
    expect(res.status).toBe(502);
    expect(res.body.status).toBe("error");
    expect(res.body.code).toBe("PAYMENT_GATEWAY_UNAVAILABLE");

    const [payments, tripsCount, receiptsCount, holdRow] = await Promise.all([
      prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
      prisma.trip.count({ where: { bookingHoldId: holdId } }),
      prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      prisma.bookingHold.findUnique({
        where: { id: holdId },
        select: { status: true },
      }),
    ]);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      status: "pending",
      provider: "pending",
      providerReference: null,
      tripId: null,
      amountCents: holdRes.body.data.hold.quotedFareCents,
    });
    expect(payments[0]?.requestFingerprint).toBe(
      buildCheckoutRequestFingerprint({ holdId, idempotencyKey: key }),
    );
    expect(tripsCount).toBe(0);
    expect(receiptsCount).toBe(0);
    expect(holdRow?.status).toBe("active");

    const retrySame = await checkoutViaApi(app, holdId, key, {
      cookie: personalUserA.cookie,
    });
    expect(retrySame.status).toBe(409);
    expect(retrySame.body.data.code).toBe("PAYMENT_IN_PROGRESS");

    const retryOther = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}gateway-throws-2`,
      { cookie: personalUserA.cookie },
    );
    expect(retryOther.status).toBe(409);
    expect(retryOther.body.data.code).toBe("PAYMENT_IN_PROGRESS");

    const releaseRes = await request(app)
      .delete(`/api/v1/booking/holds/${holdId}`)
      .set("Cookie", personalUserA.cookie);
    expect(releaseRes.status).toBe(409);
    expect(releaseRes.body.data.code).toBe("PAYMENT_IN_PROGRESS");
    expect(calls).toHaveLength(1);
  });

  it("returns reachable 503 CHECKOUT_REFERENCE_EXHAUSTED on trip counter overflow and retains the captured pending payment without re-charging", async () => {
    await setReferenceCounter(TEST_TRIP_COUNTER_SCOPE, 9999);
    const { gateway, calls } = createScriptedGateway(() => ({
      status: "succeeded",
      provider: "test-gateway",
      providerReference: "test_capture_overflow",
      card: { brand: "visa", last4: "4242" },
    }));
    const app = createCustomBookingApp({ paymentGateway: gateway });
    const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;
    const key = `${TEST_IDEMPOTENCY_PREFIX}overflow-trip`;

    const res = await checkoutViaApi(app, holdId, key, {
      cookie: personalUserA.cookie,
    });
    expect(res.status).toBe(503);
    expect(res.body.status).toBe("error");
    expect(res.body.code).toBe("CHECKOUT_REFERENCE_EXHAUSTED");
    expect(calls).toHaveLength(1);

    const [paymentRow, tripCount, receiptCount, holdRow, counterRows] =
      await Promise.all([
        prisma.payment.findFirst({ where: { bookingHoldId: holdId } }),
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
        prisma.bookingHold.findUnique({
          where: { id: holdId },
          select: { status: true },
        }),
        prisma.referenceCounter.findMany({
          where: {
            scope: {
              in: [TEST_TRIP_COUNTER_SCOPE, TEST_RECEIPT_COUNTER_SCOPE],
            },
          },
          orderBy: { scope: "asc" },
        }),
      ]);

    expect(paymentRow).toMatchObject({
      status: "pending",
      provider: "test-gateway",
      providerReference: "test_capture_overflow",
      tripId: null,
    });
    expect(tripCount).toBe(0);
    expect(receiptCount).toBe(0);
    expect(holdRow?.status).toBe("active");
    expect(
      counterRows.map((row) => ({ scope: row.scope, value: row.value })),
    ).toEqual([{ scope: TEST_TRIP_COUNTER_SCOPE, value: 9999 }]);

    const retrySame = await checkoutViaApi(app, holdId, key, {
      cookie: personalUserA.cookie,
    });
    expect(retrySame.status).toBe(409);
    expect(retrySame.body.data.code).toBe("PAYMENT_IN_PROGRESS");
    expect(calls).toHaveLength(1);
  });

  it("rolls back the trip counter increment when receipt reference allocation overflows", async () => {
    await setReferenceCounter(TEST_TRIP_COUNTER_SCOPE, 5);
    await setReferenceCounter(TEST_RECEIPT_COUNTER_SCOPE, 9999);
    const { gateway, calls } = createScriptedGateway(() => ({
      status: "succeeded",
      provider: "test-gateway",
      providerReference: "test_capture_receipt_overflow",
      card: null,
    }));
    const app = createCustomBookingApp({ paymentGateway: gateway });
    const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;

    const res = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}overflow-receipt`,
      { cookie: personalUserA.cookie },
    );
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("CHECKOUT_REFERENCE_EXHAUSTED");
    expect(calls).toHaveLength(1);

    const [counterRows, paymentRow, tripCount] = await Promise.all([
      prisma.referenceCounter.findMany({
        where: {
          scope: {
            in: [TEST_TRIP_COUNTER_SCOPE, TEST_RECEIPT_COUNTER_SCOPE],
          },
        },
        orderBy: { scope: "asc" },
      }),
      prisma.payment.findFirst({ where: { bookingHoldId: holdId } }),
      prisma.trip.count({ where: { bookingHoldId: holdId } }),
    ]);
    expect(
      counterRows.map((row) => ({ scope: row.scope, value: row.value })),
    ).toEqual([
      { scope: TEST_RECEIPT_COUNTER_SCOPE, value: 9999 },
      { scope: TEST_TRIP_COUNTER_SCOPE, value: 5 },
    ]);
    expect(paymentRow).toMatchObject({
      status: "pending",
      provider: "test-gateway",
      providerReference: "test_capture_receipt_overflow",
      tripId: null,
    });
    expect(tripCount).toBe(0);
  });

  it("recomputes time after the Stage-3 lock, refuses confirmation if the hold expired during a slow charge, and keeps the captured pending payment", async () => {
    const { gateway, calls } = createScriptedGateway(() => {
      bookingClock.nowMs =
        BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + IN_FLIGHT_HOLD_GRACE_MS + 5_000;
      return {
        status: "succeeded",
        provider: "test-gateway",
        providerReference: "test_late_capture",
        card: null,
      };
    });
    const app = createCustomBookingApp({ paymentGateway: gateway });
    const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;
    const key = `${TEST_IDEMPOTENCY_PREFIX}expired-during-charge`;

    const res = await checkoutViaApi(app, holdId, key, {
      cookie: personalUserA.cookie,
    });
    expect(res.status).toBe(409);
    expect(res.body.data.code).toBe("PAYMENT_RECONCILIATION_PENDING");
    expect(calls).toHaveLength(1);

    const [holdRow, payments, tripsCount, receiptsCount] = await Promise.all([
      prisma.bookingHold.findUnique({
        where: { id: holdId },
        select: { status: true },
      }),
      prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
      prisma.trip.count({ where: { bookingHoldId: holdId } }),
      prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
    ]);
    expect(holdRow?.status).toBe("expired");
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      status: "pending",
      provider: "test-gateway",
      providerReference: "test_late_capture",
      tripId: null,
    });
    expect(tripsCount).toBe(0);
    expect(receiptsCount).toBe(0);

    const retryRes = await checkoutViaApi(app, holdId, key, {
      cookie: personalUserA.cookie,
    });
    expect(retryRes.status).toBe(409);
    expect(retryRes.body.data.code).toBe("PAYMENT_IN_PROGRESS");
    expect(calls).toHaveLength(1);
  });

  it("never shortens hold expiry during Stage-1 grace extension and extends short remaining TTL for the in-flight capture", async () => {
    const observedExpiries: Array<number | undefined> = [];
    const declineGateway = createScriptedGateway(async (chargeRequest) => {
      const row = await prisma.bookingHold.findUnique({
        where: { id: chargeRequest.holdId },
        select: { expiresAt: true },
      });
      observedExpiries.push(row?.expiresAt.getTime());
      return {
        status: "failed",
        provider: "test-gateway",
        providerReference: `decline_${observedExpiries.length}`,
        card: null,
        failureMessage: "Card declined",
      };
    });

    // Scenario A: 8-minute hold checked out immediately; expiry must remain
    // T+8m rather than being shortened to now + 2m grace.
    const longHoldApp = createCustomBookingApp({
      paymentGateway: declineGateway.gateway,
      holdTtlMs: 8 * 60 * 1000,
    });
    const longHoldRes = await createHoldViaApi(
      longHoldApp,
      {},
      personalUserA.cookie,
    );
    expect(longHoldRes.status).toBe(201);
    const longHoldId = longHoldRes.body.data.hold.id as string;
    bookingClock.nowMs = BASE_NOW_MS + 10_000;

    const declinedLong = await checkoutViaApi(
      longHoldApp,
      longHoldId,
      `${TEST_IDEMPOTENCY_PREFIX}grace-long`,
      { cookie: personalUserA.cookie },
    );
    expect(declinedLong.status).toBe(402);
    expect(declinedLong.body.data.code).toBe("PAYMENT_FAILED");

    const originalLongExpiry = BASE_NOW_MS + 8 * 60 * 1000;
    expect(observedExpiries[0]).toBe(originalLongExpiry);
    const longHoldAfter = await prisma.bookingHold.findUnique({
      where: { id: longHoldId },
      select: { status: true, expiresAt: true },
    });
    expect(longHoldAfter).toEqual({
      status: "active",
      expiresAt: new Date(originalLongExpiry),
    });
    const longPayment = await prisma.payment.findFirst({
      where: { bookingHoldId: longHoldId },
    });
    expect(longPayment).toMatchObject({
      status: "failed",
      provider: "test-gateway",
      providerReference: "decline_1",
    });

    const releaseLong = await request(longHoldApp)
      .delete(`/api/v1/booking/holds/${longHoldId}`)
      .set("Cookie", personalUserA.cookie);
    expect(releaseLong.status).toBe(200);

    // Scenario B: 10-minute hold with 1 minute left at checkout; expiry
    // extends to stage1Now + grace and stays extended after a decline.
    bookingClock.nowMs = BASE_NOW_MS;
    const shortHoldApp = createCustomBookingApp({
      paymentGateway: declineGateway.gateway,
      holdTtlMs: DEFAULT_HOLD_TTL_MS,
    });
    const shortHoldRes = await createHoldViaApi(
      shortHoldApp,
      {},
      personalUserA.cookie,
    );
    expect(shortHoldRes.status).toBe(201);
    const shortHoldId = shortHoldRes.body.data.hold.id as string;
    bookingClock.nowMs = BASE_NOW_MS + 9 * 60 * 1000;

    const declinedShort = await checkoutViaApi(
      shortHoldApp,
      shortHoldId,
      `${TEST_IDEMPOTENCY_PREFIX}grace-short`,
      { cookie: personalUserA.cookie },
    );
    expect(declinedShort.status).toBe(402);
    expect(declinedShort.body.data.code).toBe("PAYMENT_FAILED");

    const extendedExpiry =
      BASE_NOW_MS + 9 * 60 * 1000 + IN_FLIGHT_HOLD_GRACE_MS;
    expect(observedExpiries[1]).toBe(extendedExpiry);
    const shortHoldAfter = await prisma.bookingHold.findUnique({
      where: { id: shortHoldId },
      select: { status: true, expiresAt: true },
    });
    expect(shortHoldAfter).toEqual({
      status: "active",
      expiresAt: new Date(extendedExpiry),
    });

    // Past the original expiry but within the grace extension: still active.
    bookingClock.nowMs = BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + 30_000;
    const holdView = await request(shortHoldApp)
      .get(`/api/v1/booking/holds/${shortHoldId}`)
      .set("Cookie", personalUserA.cookie);
    expect(holdView.status).toBe(200);
    expect(holdView.body.data.hold.status).toBe("active");
    expect(holdView.body.data.hold.expiresAt).toBe(
      new Date(extendedExpiry).toISOString(),
    );
    expect(declineGateway.calls).toHaveLength(2);
  });

  it("caps repeated Stage-1 grace extensions at createdAt + holdTtlMs + IN_FLIGHT_HOLD_GRACE_MS across declined/cancelled retries", async () => {
    const scriptedGateway = createScriptedGateway((chargeRequest) => ({
      status:
        chargeRequest.simulateOutcome === "cancellation"
          ? "cancelled"
          : "failed",
      provider: "test-gateway",
      providerReference: `cap_grace_${chargeRequest.idempotencyKey}`,
      card: null,
      failureMessage:
        chargeRequest.simulateOutcome === "cancellation"
          ? "Cancelled"
          : "Declined",
    }));
    const app = createCustomBookingApp({
      paymentGateway: scriptedGateway.gateway,
      holdTtlMs: DEFAULT_HOLD_TTL_MS,
    });

    const holdRes = await createHoldViaApi(app, {}, personalUserA.cookie);
    expect(holdRes.status).toBe(201);
    const holdId = holdRes.body.data.hold.id as string;
    const maxGraceCeilingMs =
      BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + IN_FLIGHT_HOLD_GRACE_MS;

    // Attempt 1 at T+9m: extends from T+10m to T+11m.
    bookingClock.nowMs = BASE_NOW_MS + 9 * 60 * 1000;
    const attempt1 = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}grace-cap-1`,
      { cookie: personalUserA.cookie, body: { simulateOutcome: "failure" } },
    );
    expect(attempt1.status).toBe(402);

    // Attempt 2 at T+10m30s: reaches ceiling T+12m (never T+12m30s).
    bookingClock.nowMs = BASE_NOW_MS + 10 * 60 * 1000 + 30_000;
    const attempt2 = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}grace-cap-2`,
      { cookie: personalUserA.cookie, body: { simulateOutcome: "failure" } },
    );
    expect(attempt2.status).toBe(402);

    const holdAfterAttempt2 = await prisma.bookingHold.findUnique({
      where: { id: holdId },
      select: { expiresAt: true },
    });
    expect(holdAfterAttempt2?.expiresAt.getTime()).toBe(maxGraceCeilingMs);

    // Attempt 3 at T+11m30s: still strictly capped at T+12m (never T+13m30s).
    bookingClock.nowMs = BASE_NOW_MS + 11 * 60 * 1000 + 30_000;
    const attempt3 = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}grace-cap-3`,
      {
        cookie: personalUserA.cookie,
        body: { simulateOutcome: "cancellation" },
      },
    );
    expect(attempt3.status).toBe(409);
    expect(attempt3.body.data.code).toBe("PAYMENT_CANCELLED");

    const holdAfterAttempt3 = await prisma.bookingHold.findUnique({
      where: { id: holdId },
      select: { status: true, expiresAt: true },
    });
    expect(holdAfterAttempt3).toEqual({
      status: "active",
      expiresAt: new Date(maxGraceCeilingMs),
    });

    // Past T+12m ceiling: hold expires cleanly without calling the gateway.
    bookingClock.nowMs = maxGraceCeilingMs + 1000;
    const attempt4 = await checkoutViaApi(
      app,
      holdId,
      `${TEST_IDEMPOTENCY_PREFIX}grace-cap-4`,
      { cookie: personalUserA.cookie },
    );
    expect(attempt4.status).toBe(410);
    expect(attempt4.body.data.code).toBe("HOLD_EXPIRED");
    expect(scriptedGateway.calls).toHaveLength(3);
  });
});
