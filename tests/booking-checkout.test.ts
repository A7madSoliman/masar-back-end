import request from "supertest";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { DEFAULT_HOLD_TTL_MS } from "../src/services/booking-checkout.service.js";
import {
  BASE_NOW_MS,
  bookingClock,
  buildHoldPayload,
  checkoutViaApi,
  corpActiveMember,
  corpDisabledMember,
  corpOrgAId,
  corpOtherOrgMember,
  corpPendingMember,
  createHoldViaApi,
  ORG_A_NAME,
  personalUserA,
  personalUserB,
  registerBookingCheckoutLifecycle,
  singleUnitClassId,
  singleUnitModelId,
  TEST_EMAIL_DOMAIN,
  TEST_IDEMPOTENCY_PREFIX,
  TEST_RECEIPT_COUNTER_SCOPE,
  TEST_TRIP_COUNTER_SCOPE,
  testApp,
} from "./helpers/booking-checkout.harness.js";

registerBookingCheckoutLifecycle();

describe("BE-004 Atomic Prepaid Checkout, Auth, Idempotency & Concurrency", () => {
  describe("Atomic Checkout Happy Paths (Personal & Corporate)", () => {
    it("atomically consumes personal hold, creates 1 trip (MSR), 1 payment (succeeded), and 1 receipt (RCP) via /payments and ignores tampered amounts", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload({ contactEmail: "tampered@evil.example" }));

      expect(holdRes.status).toBe(201);
      expect(holdRes.body.data.hold.contactEmail).toBe(personalUserA.email);
      const holdId = holdRes.body.data.hold.id as string;
      const quotedFareCents = holdRes.body.data.hold.quotedFareCents as number;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}personal-pay-1`)
        .send({
          holdId,
          amountCents: 100,
          fareCents: 100,
          paymentMethod: {
            type: "card",
            brand: "visa",
            last4: "4242",
          },
        });

      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.status).toBe("success");
      const data = checkoutRes.body.data;
      expect(data.idempotentReplay).toBe(false);
      expect(data.paymentStatus).toBe("paid");
      expect(data.bookingReference).toMatch(/^MSR-\d{8}-\d{4}$/);
      expect(data.trip).toMatchObject({
        scope: "personal",
        organizationId: null,
        requesterMemberId: null,
        status: "booked",
        paymentStatus: "paid",
        fareCents: quotedFareCents,
        currency: "USD",
        contactEmail: personalUserA.email,
      });
      expect(data.payment).toMatchObject({
        status: "succeeded",
        amountCents: quotedFareCents,
        currency: "USD",
        card: { brand: "visa", last4: "4242" },
      });
      expect(data.receipt.receiptReference).toMatch(/^RCP-\d{6}-\d{4}$/);
      expect(data.receipt.amountCents).toBe(quotedFareCents);
      expect(data.receipt.snapshot.contactEmail).toBe(personalUserA.email);

      const holdInDb = await prisma.bookingHold.findUnique({
        where: { id: holdId },
        select: { status: true, vehicleClassId: true, vehicleModelId: true },
      });
      expect(holdInDb?.status).toBe("consumed");

      const tripInDb = await prisma.trip.findUnique({
        where: { id: data.trip.id },
        select: { vehicleClassId: true, vehicleModelId: true },
      });
      expect(tripInDb).toEqual({
        vehicleClassId: holdInDb?.vehicleClassId,
        vehicleModelId: holdInDb?.vehicleModelId,
      });

      // Releasing an already-consumed hold returns 409 HOLD_ALREADY_CONSUMED
      const releaseConsumedRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseConsumedRes.status).toBe(409);
      expect(releaseConsumedRes.body.data.code).toBe("HOLD_ALREADY_CONSUMED");
    });

    it("keeps a fixed-package hold price-frozen through checkout even if the package price changes or is deactivated", async () => {
      const original = await prisma.mobilityPackage.findUniqueOrThrow({
        where: { slug: "ramses" },
      });
      try {
        const holdRes = await request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", personalUserA.cookie)
          .send(
            buildHoldPayload({
              packageId: "ramses",
              vehicleModelId: null,
              expectedFareCents: 8500,
            }),
          );
        expect(holdRes.status).toBe(201);
        const holdId = holdRes.body.data.hold.id as string;
        expect(holdRes.body.data.hold.quotedFareCents).toBe(8500);

        // Mutate price and deactivate package after hold creation.
        await prisma.mobilityPackage.update({
          where: { slug: "ramses" },
          data: { baseFareCents: 15000, isActive: false },
        });

        // New hold attempts must fail with 409 PACKAGE_INACTIVE.
        const blockedHold = await request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", personalUserA.cookie)
          .send(
            buildHoldPayload({
              packageId: "ramses",
              vehicleModelId: null,
            }),
          );
        expect(blockedHold.status).toBe(409);
        expect(blockedHold.body.data.code).toBe("PACKAGE_INACTIVE");

        // Existing hold completes checkout at its locked 8500-cent quote.
        const checkoutRes = await checkoutViaApi(
          testApp,
          holdId,
          `${TEST_IDEMPOTENCY_PREFIX}frozen-pkg-pay-1`,
          { cookie: personalUserA.cookie },
        );
        expect(checkoutRes.status).toBe(201);
        expect(checkoutRes.body.data.trip.fareCents).toBe(8500);
        expect(checkoutRes.body.data.trip.packageId).toBe("ramses");
        expect(checkoutRes.body.data.payment.amountCents).toBe(8500);
      } finally {
        await prisma.mobilityPackage.update({
          where: { slug: "ramses" },
          data: {
            baseFareCents: original.baseFareCents,
            isActive: original.isActive,
          },
        });
      }
    });

    it("creates a scoped corporate trip and receipt for an active corporate member via /checkout alias", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", corpActiveMember.cookie)
        .send(
          buildHoldPayload({
            scope: "corporate",
            organizationId: corpOrgAId,
            contactName: corpActiveMember.fullName,
            contactEmail: corpActiveMember.email,
          }),
        );

      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/checkout")
        .set("Cookie", corpActiveMember.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}corp-pay-1`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.data.trip).toMatchObject({
        scope: "corporate",
        organizationId: corpOrgAId,
        requesterNameSnapshot: "Omar Active",
        status: "booked",
        paymentStatus: "paid",
      });
      expect(checkoutRes.body.data.trip.requesterMemberId).toBeTruthy();
      expect(checkoutRes.body.data.receipt.snapshot.organizationName).toBe(
        ORG_A_NAME,
      );
    });
  });

  describe("Corporate Authorization & Cross-Tenant IDOR Prevention", () => {
    it("rejects unauthenticated, non-member, disabled, pending, and cross-tenant corporate hold requests with zero DB rows", async () => {
      const unauthRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .send(
          buildHoldPayload({
            scope: "corporate",
            organizationId: corpOrgAId,
          }),
        );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.body.data.code).toBe("UNAUTHORIZED");

      for (const actor of [
        personalUserA,
        corpDisabledMember,
        corpPendingMember,
        corpOtherOrgMember,
      ]) {
        const res = await request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", actor.cookie)
          .send(
            buildHoldPayload({
              scope: "corporate",
              organizationId: corpOrgAId,
              contactEmail: actor.email,
            }),
          );
        expect(res.status).toBe(403);
        expect(res.body.data.code).toBe("CORPORATE_MEMBERSHIP_REQUIRED");
      }

      const holdsCount = await prisma.bookingHold.count({
        where: { organizationId: corpOrgAId },
      });
      expect(holdsCount).toBe(0);
    });

    it("rejects corporate checkout if membership was disabled between hold creation and checkout", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", corpActiveMember.cookie)
        .send(
          buildHoldPayload({
            scope: "corporate",
            organizationId: corpOrgAId,
            contactEmail: corpActiveMember.email,
          }),
        );
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      // Disable member before checkout
      await prisma.organizationMember.updateMany({
        where: {
          organizationId: corpOrgAId,
          userId: corpActiveMember.id,
        },
        data: { status: "disabled" },
      });

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", corpActiveMember.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}disabled-checkout`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(403);
      expect(checkoutRes.body.data.code).toBe("CORPORATE_MEMBERSHIP_REQUIRED");

      const [tripsCount, paymentsCount, receiptsCount, holdRow] =
        await Promise.all([
          prisma.trip.count({ where: { bookingHoldId: holdId } }),
          prisma.payment.count({ where: { bookingHoldId: holdId } }),
          prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
          prisma.bookingHold.findUnique({
            where: { id: holdId },
            select: { status: true },
          }),
        ]);

      expect(tripsCount).toBe(0);
      expect(paymentsCount).toBe(0);
      expect(receiptsCount).toBe(0);
      expect(holdRow?.status).toBe("active");
    });

    it("prevents User B from checking out User A's hold", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdId = holdRes.body.data.hold.id as string;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserB.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}idor-checkout`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(404);
      expect(checkoutRes.body.data.code).toBe("HOLD_NOT_FOUND");

      const [paymentsCount, tripsCount] = await Promise.all([
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
      ]);
      expect(paymentsCount).toBe(0);
      expect(tripsCount).toBe(0);
    });
  });

  describe("Expired Hold Rejection", () => {
    it("rejects checkout of an expired hold with 410 HOLD_EXPIRED, marks hold expired, and creates zero trips/payments/receipts", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      // Advance clock past hold expiration
      bookingClock.nowMs = BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + 1000;

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}expired-pay`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(410);
      expect(checkoutRes.body.data.code).toBe("HOLD_EXPIRED");

      const [holdRow, tripsCount, paymentsCount, receiptsCount] =
        await Promise.all([
          prisma.bookingHold.findUnique({
            where: { id: holdId },
            select: { status: true },
          }),
          prisma.trip.count({ where: { bookingHoldId: holdId } }),
          prisma.payment.count({ where: { bookingHoldId: holdId } }),
          prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
        ]);

      expect(holdRow?.status).toBe("expired");
      expect(tripsCount).toBe(0);
      expect(paymentsCount).toBe(0);
      expect(receiptsCount).toBe(0);
    });
  });

  describe("Idempotency-Key Replay & Conflict", () => {
    it("rejects missing, malformed, or mismatched Idempotency-Key with 400 VALIDATION_ERROR", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdId = holdRes.body.data.hold.id as string;

      const missingRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .send({ holdId });
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.data.code).toBe("VALIDATION_ERROR");

      const shortRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", "short")
        .send({ holdId });
      expect(shortRes.status).toBe(400);
      expect(shortRes.body.data.code).toBe("VALIDATION_ERROR");

      const mismatchRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}header-key-1`)
        .send({
          holdId,
          idempotencyKey: `${TEST_IDEMPOTENCY_PREFIX}body-key-2`,
        });
      expect(mismatchRes.status).toBe(400);
      expect(mismatchRes.body.data.code).toBe("VALIDATION_ERROR");
    });

    it("replays identical successful checkout on repeated Idempotency-Key and returns 409 IDEMPOTENCY_CONFLICT on reuse with different hold, actor, or card", async () => {
      const holdARes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdAId = holdARes.body.data.hold.id as string;

      const holdBRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload({ vehicleModelId: "bmw-5-series" }));
      const holdBId = holdBRes.body.data.hold.id as string;

      const key = `${TEST_IDEMPOTENCY_PREFIX}replay-key-01`;
      const firstRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({
          holdId: holdAId,
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
        });
      expect(firstRes.status).toBe(201);
      expect(firstRes.body.data.idempotentReplay).toBe(false);

      const replayRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({
          holdId: holdAId,
          paymentMethod: { type: "card", brand: "visa", last4: "4242" },
        });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.data.idempotentReplay).toBe(true);
      expect(replayRes.body.data.trip.reference).toBe(
        firstRes.body.data.trip.reference,
      );
      expect(replayRes.body.data.payment.id).toBe(
        firstRes.body.data.payment.id,
      );
      expect(replayRes.body.data.receipt.receiptReference).toBe(
        firstRes.body.data.receipt.receiptReference,
      );

      // Different hold -> 409 IDEMPOTENCY_CONFLICT
      const diffHoldRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({ holdId: holdBId });
      expect(diffHoldRes.status).toBe(409);
      expect(diffHoldRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      // Different actor -> 409 IDEMPOTENCY_CONFLICT
      const diffActorRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserB.cookie)
        .set("Idempotency-Key", key)
        .send({ holdId: holdAId });
      expect(diffActorRes.status).toBe(409);
      expect(diffActorRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      // Different card metadata -> 409 IDEMPOTENCY_CONFLICT
      const diffPayloadRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", key)
        .send({
          holdId: holdAId,
          paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
        });
      expect(diffPayloadRes.status).toBe(409);
      expect(diffPayloadRes.body.data.code).toBe("IDEMPOTENCY_CONFLICT");

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdAId } }),
        prisma.payment.count({ where: { bookingHoldId: holdAId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdAId } } }),
      ]);
      expect(tripsCount).toBe(1);
      expect(paymentsCount).toBe(1);
      expect(receiptsCount).toBe(1);
    });
  });

  describe("Concurrency / Race Condition Protection", () => {
    it("allows exactly 1 success and 1 409 when two checkouts race on the same hold with different idempotency keys", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const [res1, res2] = await Promise.all([
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}race-checkout-1`)
          .send({ holdId }),
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}race-checkout-2`)
          .send({ holdId }),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const conflictRes = res1.status === 409 ? res1 : res2;
      // The loser either sees the winner's in-flight pending payment while the
      // gateway call is running, or the already-consumed hold after finalization.
      expect(["PAYMENT_IN_PROGRESS", "HOLD_ALREADY_CONSUMED"]).toContain(
        conflictRes.body.data.code,
      );

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      ]);
      expect(tripsCount).toBe(1);
      expect(paymentsCount).toBe(1);
      expect(receiptsCount).toBe(1);
    });

    it("serializes two simultaneous checkouts with the same Idempotency-Key into 1 creation and either 1 replay or an in-flight 409 retried into a replay", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      const holdId = holdRes.body.data.hold.id as string;
      const sharedKey = `${TEST_IDEMPOTENCY_PREFIX}race-same-key`;

      const [res1, res2] = await Promise.all([
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", sharedKey)
          .send({ holdId }),
        request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", sharedKey)
          .send({ holdId }),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      const winner = res1.status === 201 ? res1 : res2;

      if (statuses[0] === 200) {
        expect(statuses).toEqual([200, 201]);
        expect(res1.body.data.trip.reference).toBe(
          res2.body.data.trip.reference,
        );
      } else {
        // While Stage 2/3 is in flight the duplicate request gets an immediate
        // 409 PAYMENT_IN_PROGRESS; retrying after finalization returns a 200 replay.
        expect(statuses).toEqual([201, 409]);
        const conflictRes = res1.status === 409 ? res1 : res2;
        expect(conflictRes.body.data.code).toBe("PAYMENT_IN_PROGRESS");

        const replayRes = await request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", sharedKey)
          .send({ holdId });
        expect(replayRes.status).toBe(200);
        expect(replayRes.body.data.idempotentReplay).toBe(true);
        expect(replayRes.body.data.trip.reference).toBe(
          winner.body.data.trip.reference,
        );
      }

      const [tripsCount, paymentsCount, receiptsCount] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
      ]);
      expect(tripsCount).toBe(1);
      expect(paymentsCount).toBe(1);
      expect(receiptsCount).toBe(1);
    });

    it("allows exactly 1 success and 1 409 when two holds race for the last remaining unit", async () => {
      const [res1, res2] = await Promise.all([
        request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", personalUserA.cookie)
          .send(
            buildHoldPayload({
              vehicleClassId: singleUnitClassId,
              vehicleModelId: singleUnitModelId,
              contactEmail: `race1${TEST_EMAIL_DOMAIN}`,
            }),
          ),
        request(testApp)
          .post("/api/v1/booking/holds")
          .set("Cookie", personalUserB.cookie)
          .send(
            buildHoldPayload({
              vehicleClassId: singleUnitClassId,
              vehicleModelId: singleUnitModelId,
              contactEmail: `race2${TEST_EMAIL_DOMAIN}`,
            }),
          ),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const conflictRes = res1.status === 409 ? res1 : res2;
      expect(conflictRes.body.data.code).toBe("VEHICLE_UNAVAILABLE");

      const activeHoldsCount = await prisma.bookingHold.count({
        where: {
          vehicleClassId: singleUnitClassId,
          status: "active",
        },
      });
      expect(activeHoldsCount).toBe(1);
    });
  });

  describe("Payment Decline, Cancellation & Data Safety", () => {
    it("records failed/cancelled attempts with tripId=null, creates zero trips/receipts, permits retry, and never stores raw PAN/CVV", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(buildHoldPayload());
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const rawPan = "4111111111114242";
      const rawCvv = "987";

      const failedRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}declined-1`)
        .send({
          holdId,
          simulateOutcome: "failure",
          cardNumber: rawPan,
          cvv: rawCvv,
          paymentMethod: {
            type: "card",
            brand: "visa",
            last4: "4242",
          },
        });

      expect(failedRes.status).toBe(402);
      expect(failedRes.body.status).toBe("fail");
      expect(failedRes.body.data.code).toBe("PAYMENT_FAILED");

      const cancelledRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}cancelled-1`)
        .send({
          holdId,
          simulateOutcome: "cancellation",
        });

      expect(cancelledRes.status).toBe(409);
      expect(cancelledRes.body.status).toBe("fail");
      expect(cancelledRes.body.data.code).toBe("PAYMENT_CANCELLED");

      const [midTrips, midReceipts, midPayments] = await Promise.all([
        prisma.trip.count({ where: { bookingHoldId: holdId } }),
        prisma.receipt.count({ where: { trip: { bookingHoldId: holdId } } }),
        prisma.payment.findMany({
          where: { bookingHoldId: holdId },
          orderBy: { createdAt: "asc" },
          select: { status: true, tripId: true, providerReference: true },
        }),
      ]);

      expect(midTrips).toBe(0);
      expect(midReceipts).toBe(0);
      expect(midPayments).toHaveLength(2);
      expect(midPayments.map((p) => p.status)).toEqual(["failed", "cancelled"]);
      expect(midPayments.every((p) => p.tripId === null)).toBe(true);

      // Hold remains active so retry with new Idempotency-Key succeeds
      const retrySuccessRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}retry-success-1`)
        .send({
          holdId,
          simulateOutcome: "success",
          cardNumber: rawPan,
          cvv: rawCvv,
          paymentMethod: {
            type: "card",
            brand: "visa",
            last4: "4242",
          },
        });

      expect(retrySuccessRes.status).toBe(201);
      expect(retrySuccessRes.body.data.paymentStatus).toBe("paid");

      const [allPayments, finalTrip, finalReceipt] = await Promise.all([
        prisma.payment.findMany({ where: { bookingHoldId: holdId } }),
        prisma.trip.findUnique({ where: { bookingHoldId: holdId } }),
        prisma.receipt.findFirst({
          where: { trip: { bookingHoldId: holdId } },
        }),
      ]);

      expect(allPayments).toHaveLength(3);
      const serializedDb = JSON.stringify({
        allPayments,
        finalTrip,
        finalReceipt,
      });
      expect(serializedDb).not.toContain(rawPan);
      expect(serializedDb).not.toContain(`"${rawCvv}"`);
      expect(serializedDb).not.toContain("cardNumber");
      expect(serializedDb).not.toContain("cvv");

      const snapshot = finalReceipt?.snapshotJson as Record<string, unknown>;
      expect(snapshot.cardBrand).toBe("visa");
      expect(snapshot.cardLast4).toBe("4242");
    });
  });

  describe("Payment Card Metadata Validation & Receipt Truthfulness", () => {
    it("rejects invalid or missing last4 with 400 VALIDATION_ERROR at paymentMethod.last4 before opening any payment intent", async () => {
      const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      const invalidPaymentMethods: Array<Record<string, unknown>> = [
        { type: "card", brand: "visa", last4: "12ab" },
        { type: "card", brand: "visa", last4: "12" },
        { type: "card", brand: "visa", last4: "" },
        { type: "card", brand: "visa" },
      ];

      for (const [index, paymentMethod] of invalidPaymentMethods.entries()) {
        const res = await request(testApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set(
            "Idempotency-Key",
            `${TEST_IDEMPOTENCY_PREFIX}invalid-card-${index}`,
          )
          .send({ holdId, paymentMethod });

        expect(res.status, JSON.stringify(paymentMethod)).toBe(400);
        expect(res.body.status).toBe("fail");
        expect(res.body.data.code).toBe("VALIDATION_ERROR");
        expect(
          res.body.data.fields?.["paymentMethod.last4"],
          JSON.stringify(paymentMethod),
        ).toEqual(["last4 must be exactly 4 digits"]);
      }

      const [paymentCount, hold] = await Promise.all([
        prisma.payment.count({ where: { bookingHoldId: holdId } }),
        prisma.bookingHold.findUniqueOrThrow({
          where: { id: holdId },
          select: { status: true },
        }),
      ]);
      expect(paymentCount).toBe(0);
      expect(hold.status).toBe("active");
    });

    it("persists and replays the actual card last4 on payment, receipt snapshot, and idempotent retries", async () => {
      const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const key = `${TEST_IDEMPOTENCY_PREFIX}truthful-5555`;
      const body = {
        paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
      };

      const firstRes = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body,
      });
      expect(firstRes.status).toBe(201);
      expect(firstRes.body.data.payment.card).toEqual({
        brand: "mastercard",
        last4: "5555",
      });
      expect(firstRes.body.data.receipt.snapshot).toMatchObject({
        cardBrand: "mastercard",
        cardLast4: "5555",
      });

      const storedReceipt = await prisma.receipt.findFirstOrThrow({
        where: { trip: { bookingHoldId: holdId } },
        select: { snapshotJson: true },
      });
      expect(storedReceipt.snapshotJson).toMatchObject({
        cardBrand: "mastercard",
        cardLast4: "5555",
      });
      expect(JSON.stringify(storedReceipt.snapshotJson)).not.toContain("4242");

      const replayRes = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
        body,
      });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.data.idempotentReplay).toBe(true);
      expect(replayRes.body.data.payment.card).toEqual({
        brand: "mastercard",
        last4: "5555",
      });
      expect(replayRes.body.data.receipt.snapshot).toMatchObject({
        cardBrand: "mastercard",
        cardLast4: "5555",
      });

      const secondHoldRes = await createHoldViaApi(
        testApp,
        { vehicleModelId: "bmw-5-series" },
        personalUserA.cookie,
      );
      expect(secondHoldRes.status).toBe(201);
      const secondRes = await checkoutViaApi(
        testApp,
        secondHoldRes.body.data.hold.id as string,
        `${TEST_IDEMPOTENCY_PREFIX}truthful-9876`,
        {
          cookie: personalUserA.cookie,
          body: {
            paymentMethod: { type: "card", brand: "amex", last4: "9876" },
          },
        },
      );
      expect(secondRes.status).toBe(201);
      expect(secondRes.body.data.payment.card).toEqual({
        brand: "amex",
        last4: "9876",
      });
      expect(secondRes.body.data.receipt.snapshot).toMatchObject({
        cardBrand: "amex",
        cardLast4: "9876",
      });
    });

    it("keeps card-less checkout truthful with null card metadata and no fabricated 4242", async () => {
      const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const key = `${TEST_IDEMPOTENCY_PREFIX}cardless-truthful`;

      const firstRes = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(firstRes.status).toBe(201);
      expect(firstRes.body.data.payment.card).toBeNull();
      expect(firstRes.body.data.receipt.snapshot).toMatchObject({
        cardBrand: null,
        cardLast4: null,
      });

      const storedReceipt = await prisma.receipt.findFirstOrThrow({
        where: { trip: { bookingHoldId: holdId } },
        select: { snapshotJson: true },
      });
      expect(storedReceipt.snapshotJson).toMatchObject({
        cardBrand: null,
        cardLast4: null,
      });
      expect(JSON.stringify(storedReceipt.snapshotJson)).not.toContain("4242");

      const replayRes = await checkoutViaApi(testApp, holdId, key, {
        cookie: personalUserA.cookie,
      });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.data.idempotentReplay).toBe(true);
      expect(replayRes.body.data.payment.card).toBeNull();
      expect(replayRes.body.data.receipt.snapshot).toMatchObject({
        cardBrand: null,
        cardLast4: null,
      });
    });
  });

  describe("Deterministic Reference Counters", () => {
    it("allocates sequential deterministic trip and receipt references atomically across concurrent checkouts", async () => {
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

      const [resA, resB] = await Promise.all([
        checkoutViaApi(testApp, holdAId, `${TEST_IDEMPOTENCY_PREFIX}refs-a`, {
          cookie: personalUserA.cookie,
        }),
        checkoutViaApi(testApp, holdBId, `${TEST_IDEMPOTENCY_PREFIX}refs-b`, {
          cookie: personalUserA.cookie,
        }),
      ]);
      expect(resA.status).toBe(201);
      expect(resB.status).toBe(201);

      const allocated = [resA.body.data, resB.body.data].map((data) => ({
        trip: data.trip.reference as string,
        receipt: data.receipt.receiptReference as string,
      }));
      expect(allocated.map((item) => item.trip).sort()).toEqual([
        "MSR-20280710-0001",
        "MSR-20280710-0002",
      ]);
      expect(allocated.map((item) => item.receipt).sort()).toEqual([
        "RCP-202807-0001",
        "RCP-202807-0002",
      ]);
      for (const item of allocated) {
        expect(item.trip.slice(-4)).toBe(item.receipt.slice(-4));
      }

      const counterRows = await prisma.referenceCounter.findMany({
        where: {
          scope: { in: [TEST_TRIP_COUNTER_SCOPE, TEST_RECEIPT_COUNTER_SCOPE] },
        },
        orderBy: { scope: "asc" },
      });
      expect(
        counterRows.map((row) => ({ scope: row.scope, value: row.value })),
      ).toEqual([
        { scope: TEST_RECEIPT_COUNTER_SCOPE, value: 2 },
        { scope: TEST_TRIP_COUNTER_SCOPE, value: 2 },
      ]);
    });
  });
});
