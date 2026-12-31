import request from "supertest";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import {
  DEFAULT_HOLD_TTL_MS,
  MAX_ACTIVE_HOLDS_PER_ACTOR,
} from "../src/services/booking-checkout.service.js";
import { computeRouteFactorCents } from "../src/services/pricing.service.js";

const ON_DEMAND_PREMIUM_CENTS = 1500;
import {
  BASE_NOW_MS,
  bookingClock,
  buildHoldPayload,
  checkoutViaApi,
  createCustomBookingApp,
  createHoldViaApi,
  personalUserA,
  personalUserB,
  registerBookingCheckoutLifecycle,
  SCHEDULED_AT,
  singleUnitClassId,
  singleUnitModelId,
  TEST_EMAIL_DOMAIN,
  TEST_IDEMPOTENCY_PREFIX,
  testApp,
} from "./helpers/booking-checkout.harness.js";

registerBookingCheckoutLifecycle();

describe("BE-004 Booking Holds, Privacy, Caps & Rate Limiting", () => {
  describe("Hold Lifecycle & Availability Impact", () => {
    it("creates scheduled and onDemand holds with server-computed fare and deterministic TTL, stripping tampered amounts", async () => {
      const routeFactor = computeRouteFactorCents("Cairo Airport", "Zamalek");
      const expectedScheduledFare = 8500 + routeFactor + 1500;
      const expectedOnDemandFare = 8500 + routeFactor + ON_DEMAND_PREMIUM_CENTS;

      const scheduledRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            quotedFareCents: 1,
            fareCents: 1,
            amountCents: 1,
            status: "consumed",
          }),
        );

      expect(scheduledRes.status).toBe(201);
      expect(scheduledRes.body.status).toBe("success");
      expect(scheduledRes.body.data.guestHoldToken).toBeNull();
      expect(scheduledRes.body.data.hold).toMatchObject({
        scope: "personal",
        organizationId: null,
        status: "active",
        service: "pointToPoint",
        timing: "scheduled",
        quotedFareCents: expectedScheduledFare,
        currency: "USD",
        passengerName: "Tarek Personal",
        isAirportPickup: true,
        flightNumber: "MS778",
        expiresAt: new Date(BASE_NOW_MS + DEFAULT_HOLD_TTL_MS).toISOString(),
        expiresInMs: DEFAULT_HOLD_TTL_MS,
      });

      const onDemandRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            timing: "onDemand",
            scheduledAt: null,
            vehicleModelId: null,
            isAirportPickup: false,
            flightNumber: null,
          }),
        );

      expect(onDemandRes.status).toBe(201);
      expect(onDemandRes.body.data.hold).toMatchObject({
        timing: "onDemand",
        status: "active",
        quotedFareCents: expectedOnDemandFare,
        vehicleModel: null,
      });
    });

    it("uses the authenticated account email authoritatively through checkout", async () => {
      const holdRes = await createHoldViaApi(
        testApp,
        { contactEmail: "tampered@evil.example" },
        personalUserA.cookie,
      );

      expect(holdRes.status).toBe(201);
      expect(holdRes.body.data.hold.contactEmail).toBe(personalUserA.email);

      const holdId = holdRes.body.data.hold.id as string;
      const checkoutRes = await checkoutViaApi(
        testApp,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}session-email`,
        { cookie: personalUserA.cookie },
      );

      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.data.trip.contactEmail).toBe(personalUserA.email);
      expect(checkoutRes.body.data.receipt.snapshot.contactEmail).toBe(
        personalUserA.email,
      );
    });

    it("rejects onDemand hold with vehicleModelId with 422 MODEL_NOT_ALLOWED_FOR_ON_DEMAND", async () => {
      const res = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            timing: "onDemand",
            scheduledAt: null,
            vehicleModelId: "mercedes-e-class",
          }),
        );

      expect(res.status).toBe(422);
      expect(res.body.status).toBe("fail");
      expect(res.body.data.code).toBe("MODEL_NOT_ALLOWED_FOR_ON_DEMAND");
      expect(res.body.data.fields.vehicleModelId).toBeDefined();

      const count = await prisma.bookingHold.count({
        where: { userId: personalUserA.id },
      });
      expect(count).toBe(0);
    });

    it("rejects luggage-only over-capacity holds with 422 CAPACITY_EXCEEDED", async () => {
      const res = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            passengers: 2,
            luggage: 3,
            vehicleClassId: "executive-sedan",
            vehicleModelId: "mercedes-e-class",
          }),
        );

      expect(res.status).toBe(422);
      expect(res.body.status).toBe("fail");
      expect(res.body.data.code).toBe("CAPACITY_EXCEEDED");
      expect(res.body.data.fields.luggage).toEqual([
        "Selected vehicle class allows at most 2 bags",
      ]);
      expect(res.body.data.fields.passengers).toBeUndefined();

      const count = await prisma.bookingHold.count({
        where: { userId: personalUserA.id },
      });
      expect(count).toBe(0);
    });

    it("reduces availability while held, rejects overlapping holds, restores availability on release, and blocks unauthorized access/release", async () => {
      const holdRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserA.cookie)
        .send(
          buildHoldPayload({
            vehicleClassId: singleUnitClassId,
            vehicleModelId: singleUnitModelId,
          }),
        );

      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;

      // Search reflects zero remaining units for the single-unit test class
      const searchHeldRes = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
        });

      expect(searchHeldRes.status).toBe(200);
      const heldClass = searchHeldRes.body.data.classes.find(
        (c: { id: string }) => c.id === singleUnitClassId,
      );
      expect(heldClass.available).toBe(false);
      expect(heldClass.availableUnits).toBe(0);

      // Overlapping hold request fails with 409 VEHICLE_UNAVAILABLE
      const conflictHoldRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserB.cookie)
        .send(
          buildHoldPayload({
            vehicleClassId: singleUnitClassId,
            vehicleModelId: singleUnitModelId,
            scheduledAt: "2028-07-10T13:00:00.000Z",
            contactEmail: `mona${TEST_EMAIL_DOMAIN}`,
          }),
        );

      expect(conflictHoldRes.status).toBe(409);
      expect(conflictHoldRes.body.data.code).toBe("VEHICLE_UNAVAILABLE");

      // Owner can read the hold; another user is forbidden
      const ownerGetRes = await request(testApp)
        .get(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(ownerGetRes.status).toBe(200);
      expect(ownerGetRes.body.data.hold.id).toBe(holdId);

      const otherGetRes = await request(testApp)
        .get(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserB.cookie);
      expect(otherGetRes.status).toBe(404);
      expect(otherGetRes.body.data.code).toBe("HOLD_NOT_FOUND");

      // Another user cannot release someone else's hold
      const otherReleaseRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserB.cookie);
      expect(otherReleaseRes.status).toBe(404);
      expect(otherReleaseRes.body.data.code).toBe("HOLD_NOT_FOUND");

      // Owner releases the hold -> immediately restores availability
      const releaseRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseRes.status).toBe(200);
      expect(releaseRes.body.data.status).toBe("released");

      const searchAfterRelease = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: SCHEDULED_AT,
          passengers: 2,
          luggage: 1,
        });

      const restoredClass = searchAfterRelease.body.data.classes.find(
        (c: { id: string }) => c.id === singleUnitClassId,
      );
      expect(restoredClass.available).toBe(true);
      expect(restoredClass.availableUnits).toBe(1);

      // Re-holding now succeeds
      const newHoldRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .set("Cookie", personalUserB.cookie)
        .send(
          buildHoldPayload({
            vehicleClassId: singleUnitClassId,
            vehicleModelId: singleUnitModelId,
            contactEmail: `mona${TEST_EMAIL_DOMAIN}`,
          }),
        );
      expect(newHoldRes.status).toBe(201);
    });

    it("supports guest hold lifecycle with HMAC guestHoldToken and rejects missing or invalid tokens", async () => {
      const createRes = await request(testApp)
        .post("/api/v1/booking/holds")
        .send(
          buildHoldPayload({
            contactName: "Guest Traveler",
            contactEmail: `guest${TEST_EMAIL_DOMAIN}`,
          }),
        );

      expect(createRes.status).toBe(201);
      expect(createRes.body.data.hold.contactEmail).toBe(
        `guest${TEST_EMAIL_DOMAIN}`,
      );
      const holdId = createRes.body.data.hold.id as string;
      const guestHoldToken = createRes.body.data.guestHoldToken as string;
      expect(guestHoldToken).toBeTruthy();

      const missingTokenGet = await request(testApp).get(
        `/api/v1/booking/holds/${holdId}`,
      );
      expect(missingTokenGet.status).toBe(404);
      expect(missingTokenGet.body.data.code).toBe("HOLD_NOT_FOUND");

      const badTokenDelete = await request(testApp)
        .delete(`/api/v1/booking/holds/${holdId}`)
        .set("X-Hold-Token", "0".repeat(guestHoldToken.length));
      expect(badTokenDelete.status).toBe(404);
      expect(badTokenDelete.body.data.code).toBe("HOLD_NOT_FOUND");

      const validGet = await request(testApp)
        .get(`/api/v1/booking/holds/${holdId}`)
        .set("X-Hold-Token", guestHoldToken);
      expect(validGet.status).toBe(200);
      expect(validGet.body.data.hold.id).toBe(holdId);

      const checkoutRes = await request(testApp)
        .post("/api/v1/booking/payments")
        .set("X-Hold-Token", guestHoldToken)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}guest-pay-1`)
        .send({ holdId });

      expect(checkoutRes.status).toBe(201);
      expect(checkoutRes.body.data.paymentStatus).toBe("paid");
      expect(checkoutRes.body.data.trip.scope).toBe("personal");
    });
  });

  describe("Hold Authorization Privacy & Active Hold Cap", () => {
    it("returns indistinguishable 404 HOLD_NOT_FOUND for nonexistent, unauthorized-user, and unauthenticated-guest hold access", async () => {
      const holdRes = await createHoldViaApi(testApp, {}, personalUserA.cookie);
      expect(holdRes.status).toBe(201);
      const holdId = holdRes.body.data.hold.id as string;
      const guestHoldRes = await createHoldViaApi(testApp, {
        timing: "onDemand",
        scheduledAt: null,
        vehicleModelId: null,
        isAirportPickup: false,
        flightNumber: null,
        contactName: "Guest Privacy",
        contactEmail: `guest.privacy${TEST_EMAIL_DOMAIN}`,
      });
      expect(guestHoldRes.status).toBe(201);
      const guestHoldId = guestHoldRes.body.data.hold.id as string;
      const missingId = "00000000-0000-4000-8000-000000000000";
      const expectedNotFoundBody = {
        status: "fail",
        data: { code: "HOLD_NOT_FOUND", message: "Booking hold was not found" },
      };

      const responses = await Promise.all([
        request(testApp)
          .get(`/api/v1/booking/holds/${missingId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp)
          .get(`/api/v1/booking/holds/${holdId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp)
          .delete(`/api/v1/booking/holds/${missingId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp)
          .delete(`/api/v1/booking/holds/${holdId}`)
          .set("Cookie", personalUserB.cookie),
        request(testApp).get(`/api/v1/booking/holds/${guestHoldId}`),
        request(testApp).delete(`/api/v1/booking/holds/${guestHoldId}`),
      ]);
      for (const res of responses) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual(expectedNotFoundBody);
      }
      expect(
        new Set(responses.map((res) => JSON.stringify(res.body))).size,
      ).toBe(1);

      const checkoutRes = await checkoutViaApi(
        testApp,
        holdId,
        `${TEST_IDEMPOTENCY_PREFIX}privacy-checkout`,
        { cookie: personalUserB.cookie },
      );
      expect(checkoutRes.status).toBe(404);
      expect(checkoutRes.body).toEqual(expectedNotFoundBody);
      expect(
        await prisma.payment.count({ where: { bookingHoldId: holdId } }),
      ).toBe(0);
      const guestRow = await prisma.bookingHold.findUnique({
        where: { id: guestHoldId },
        select: { status: true },
      });
      expect(guestRow?.status).toBe("active");
    });

    it("caps active holds at MAX_ACTIVE_HOLDS_PER_ACTOR (5) for authenticated users and ignores released or expired holds", async () => {
      expect(MAX_ACTIVE_HOLDS_PER_ACTOR).toBe(5);
      const heldIds: string[] = [];
      for (let index = 0; index < MAX_ACTIVE_HOLDS_PER_ACTOR; index += 1) {
        const res = await createHoldViaApi(
          testApp,
          {
            scheduledAt: `2028-07-${String(11 + index).padStart(2, "0")}T12:00:00.000Z`,
            contactEmail: `cap-user-${index}${TEST_EMAIL_DOMAIN}`,
          },
          personalUserA.cookie,
        );
        expect(res.status).toBe(201);
        heldIds.push(res.body.data.hold.id as string);
      }

      const sixth = await createHoldViaApi(
        testApp,
        { scheduledAt: "2028-07-16T12:00:00.000Z" },
        personalUserA.cookie,
      );
      expect(sixth.status).toBe(429);
      expect(sixth.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
      expect(
        await prisma.bookingHold.count({
          where: { userId: personalUserA.id, status: "active" },
        }),
      ).toBe(5);

      const releaseRes = await request(testApp)
        .delete(`/api/v1/booking/holds/${heldIds[0]}`)
        .set("Cookie", personalUserA.cookie);
      expect(releaseRes.status).toBe(200);
      const afterRelease = await createHoldViaApi(
        testApp,
        { scheduledAt: "2028-07-16T12:00:00.000Z" },
        personalUserA.cookie,
      );
      expect(afterRelease.status).toBe(201);

      bookingClock.nowMs = BASE_NOW_MS + DEFAULT_HOLD_TTL_MS + 1000;
      const afterExpiry = await createHoldViaApi(
        testApp,
        { scheduledAt: "2028-07-17T12:00:00.000Z" },
        personalUserA.cookie,
      );
      expect(afterExpiry.status).toBe(201);
    });

    it("supports configurable maxActiveHoldsPerActor and keys guest caps by normalized contactEmail", async () => {
      const cappedApp = createCustomBookingApp({
        maxActiveHoldsPerActor: 2,
      });
      const guestEmail = `guest.cap${TEST_EMAIL_DOMAIN}`;

      const firstGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-11T12:00:00.000Z",
        contactEmail: guestEmail.toUpperCase(),
      });
      expect(firstGuest.status).toBe(201);
      expect(firstGuest.body.data.hold.contactEmail).toBe(guestEmail);
      const secondGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-12T12:00:00.000Z",
        contactEmail: guestEmail,
      });
      expect(secondGuest.status).toBe(201);
      const thirdGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-13T12:00:00.000Z",
        contactEmail: `  ${guestEmail.toUpperCase()}  `,
      });
      expect(thirdGuest.status).toBe(429);
      expect(thirdGuest.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
      const otherGuest = await createHoldViaApi(cappedApp, {
        scheduledAt: "2028-07-13T12:00:00.000Z",
        contactEmail: `other.guest${TEST_EMAIL_DOMAIN}`,
      });
      expect(otherGuest.status).toBe(201);

      const firstUserHold = await createHoldViaApi(
        cappedApp,
        {
          scheduledAt: "2028-07-11T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
          contactEmail: `cap-a${TEST_EMAIL_DOMAIN}`,
        },
        personalUserA.cookie,
      );
      expect(firstUserHold.status).toBe(201);
      const secondUserHold = await createHoldViaApi(
        cappedApp,
        {
          scheduledAt: "2028-07-12T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
          contactEmail: `cap-b${TEST_EMAIL_DOMAIN}`,
        },
        personalUserA.cookie,
      );
      expect(secondUserHold.status).toBe(201);
      const thirdUserHold = await createHoldViaApi(
        cappedApp,
        {
          scheduledAt: "2028-07-13T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
          contactEmail: `cap-c${TEST_EMAIL_DOMAIN}`,
        },
        personalUserA.cookie,
      );
      expect(thirdUserHold.status).toBe(429);
      expect(thirdUserHold.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
    });

    it("enforces maxActiveHoldsPerActor atomically across 5 concurrent createHold requests via per-actor advisory locking", async () => {
      const cappedApp = createCustomBookingApp({
        maxActiveHoldsPerActor: 2,
      });

      const responses = await Promise.all(
        [0, 1, 2, 3, 4].map((index) =>
          createHoldViaApi(
            cappedApp,
            {
              scheduledAt: `2028-07-${String(20 + index).padStart(2, "0")}T12:00:00.000Z`,
              contactEmail: `concurrent-cap-${index}${TEST_EMAIL_DOMAIN}`,
            },
            personalUserA.cookie,
          ),
        ),
      );

      const statuses = responses.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 201, 429, 429, 429]);

      for (const res of responses.filter((item) => item.status === 429)) {
        expect(res.body.data.code).toBe("TOO_MANY_ACTIVE_HOLDS");
      }

      const activeHoldsCount = await prisma.bookingHold.count({
        where: { userId: personalUserA.id, status: "active" },
      });
      expect(activeHoldsCount).toBe(2);
    });
  });

  describe("Booking Schedule Time Rules", () => {
    it("rejects past scheduledAt for search/revalidate/hold and ignores client scheduledAt for onDemand", async () => {
      const pastScheduledAt = "2028-07-10T08:00:00.000Z";

      const searchPast = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: pastScheduledAt,
          passengers: 2,
          luggage: 1,
        });
      expect(searchPast.status).toBe(422);
      expect(searchPast.body.data.code).toBe("SCHEDULED_AT_IN_PAST");
      expect(searchPast.body.data.fields.scheduledAt).toBeDefined();

      const revalidatePast = await request(testApp)
        .post("/api/v1/booking/revalidate")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: pastScheduledAt,
          passengers: 2,
          luggage: 1,
          vehicleClassId: "executive-sedan",
          vehicleModelId: "mercedes-e-class",
        });
      expect(revalidatePast.status).toBe(422);
      expect(revalidatePast.body.data.code).toBe("SCHEDULED_AT_IN_PAST");

      const holdPast = await createHoldViaApi(
        testApp,
        { scheduledAt: pastScheduledAt },
        personalUserA.cookie,
      );
      expect(holdPast.status).toBe(422);
      expect(holdPast.body.data.code).toBe("SCHEDULED_AT_IN_PAST");
      expect(
        await prisma.bookingHold.count({ where: { userId: personalUserA.id } }),
      ).toBe(0);

      const skewScheduledAt = new Date(
        BASE_NOW_MS - 2 * 60 * 1000,
      ).toISOString();
      const searchWithinSkew = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: skewScheduledAt,
          passengers: 2,
          luggage: 1,
        });
      expect(searchWithinSkew.status).toBe(200);
      const holdWithinSkew = await createHoldViaApi(
        testApp,
        { scheduledAt: skewScheduledAt, vehicleModelId: "bmw-5-series" },
        personalUserA.cookie,
      );
      expect(holdWithinSkew.status).toBe(201);
      expect(holdWithinSkew.body.data.hold.scheduledAt).toBe(skewScheduledAt);

      const onDemandSearch = await request(testApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "onDemand",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: "2030-01-01T00:00:00.000Z",
          passengers: 2,
          luggage: 1,
        });
      expect(onDemandSearch.status).toBe(200);
      expect(onDemandSearch.body.data.scheduledAt).toBe(
        new Date(BASE_NOW_MS).toISOString(),
      );

      const onDemandHold = await createHoldViaApi(
        testApp,
        {
          timing: "onDemand",
          scheduledAt: "2030-01-01T00:00:00.000Z",
          vehicleClassId: "luxury-sedan",
          vehicleModelId: null,
          isAirportPickup: false,
          flightNumber: null,
        },
        personalUserA.cookie,
      );
      expect(onDemandHold.status).toBe(201);
      expect(onDemandHold.body.data.hold.timing).toBe("onDemand");
      expect(onDemandHold.body.data.hold.scheduledAt).toBe(
        new Date(BASE_NOW_MS).toISOString(),
      );
    });
  });

  describe("Booking Rate Limiting", () => {
    it("enforces dedicated hold and payment limiters and shares the payment bucket across /payments and /checkout", async () => {
      const limitedApp = createCustomBookingApp({
        enableRateLimit: true,
        rateLimit: {
          windowMs: 60_000,
          baselineLimit: 500,
          bookingHoldLimit: 2,
          bookingPaymentLimit: 2,
        },
      });

      for (let index = 0; index < 2; index += 1) {
        const res = await createHoldViaApi(
          limitedApp,
          {
            scheduledAt: `2028-07-${String(11 + index).padStart(2, "0")}T12:00:00.000Z`,
            vehicleModelId: "bmw-5-series",
          },
          personalUserA.cookie,
        );
        expect(res.status).toBe(201);
      }
      const holdLimited = await createHoldViaApi(
        limitedApp,
        {
          scheduledAt: "2028-07-15T12:00:00.000Z",
          vehicleModelId: "bmw-5-series",
        },
        personalUserA.cookie,
      );
      expect(holdLimited.status).toBe(429);
      expect(holdLimited.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      for (let index = 0; index < 2; index += 1) {
        const invalidPayment = await request(limitedApp)
          .post("/api/v1/booking/payments")
          .set("Cookie", personalUserA.cookie)
          .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}limit-${index}`)
          .send({});
        expect(invalidPayment.status).toBe(400);
        expect(invalidPayment.body.data.code).toBe("VALIDATION_ERROR");
      }
      const checkoutLimited = await request(limitedApp)
        .post("/api/v1/booking/checkout")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}limit-checkout`)
        .send({});
      expect(checkoutLimited.status).toBe(429);
      expect(checkoutLimited.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      const paymentsLimited = await request(limitedApp)
        .post("/api/v1/booking/payments")
        .set("Cookie", personalUserA.cookie)
        .set("Idempotency-Key", `${TEST_IDEMPOTENCY_PREFIX}limit-third`)
        .send({});
      expect(paymentsLimited.status).toBe(429);
      expect(paymentsLimited.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      // Search is not part of the hold/payment buckets.
      const searchRes = await request(limitedApp)
        .post("/api/v1/booking/search")
        .send({
          service: "pointToPoint",
          timing: "scheduled",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: "2028-07-16T12:00:00.000Z",
          passengers: 2,
          luggage: 1,
        });
      expect(searchRes.status).toBe(200);
    });

    it("keys booking limiters by IPv6 /56 subnet so rotating addresses in one subnet share a bucket while another subnet is unaffected", async () => {
      const limitedApp = createCustomBookingApp({
        enableRateLimit: true,
        trustProxy: 1,
        rateLimit: {
          windowMs: 60_000,
          baselineLimit: 500,
          bookingHoldLimit: 2,
        },
      });
      const sendHold = (ip: string) =>
        request(limitedApp)
          .post("/api/v1/booking/holds")
          .set("X-Forwarded-For", ip)
          .send({});

      expect((await sendHold("2001:db8:abcd:1200::1")).status).toBe(400);
      expect((await sendHold("2001:db8:abcd:1200::2")).status).toBe(400);

      const thirdSameSubnet = await sendHold("2001:db8:abcd:12ff::9");
      expect(thirdSameSubnet.status).toBe(429);
      expect(thirdSameSubnet.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

      const otherSubnet = await sendHold("2001:db8:1300::1");
      expect(otherSubnet.status).toBe(400);
      expect(otherSubnet.body.data.code).toBe("VALIDATION_ERROR");
    });
  });
});
