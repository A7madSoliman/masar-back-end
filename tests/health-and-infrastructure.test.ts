import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { resolveSeedConfig } from "../prisma/seed.js";
import { createApp } from "../src/app.js";
import { envSchema } from "../src/config/env.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import { getHealthStatus } from "../src/services/health.service.js";
import { parseDurationToMs } from "../src/utils/duration.js";

const testApp = createApp({
  nodeEnv: "test",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  registerExtraRoutes: (app) => {
    app.post("/__test/validate", (req, res) => {
      const schema = z.object({ email: z.email() });
      const parsed = schema.parse(req.body);
      res.json({ status: "success", data: parsed });
    });
    app.get("/__test/boom", () => {
      throw new Error("Sensitive database stack detail");
    });
  },
});

const prodApp = createApp({
  nodeEnv: "production",
  frontendOrigin: "http://localhost:3000",
  enableRateLimit: false,
  registerExtraRoutes: (app) => {
    app.get("/__test/boom", () => {
      throw new Error("Sensitive database stack detail");
    });
  },
});

afterAll(async () => {
  await disconnectPrisma();
});

describe("BE-001 Core Express & PostgreSQL Infrastructure", () => {
  it("GET /health and GET /ready return 200 JSend success with connected database", async () => {
    for (const path of ["/health", "/ready"]) {
      const res = await request(testApp).get(path);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("success");
      expect(res.body.data.status).toBe("ok");
      expect(res.body.data.database).toBe("connected");
      expect(typeof res.body.data.uptimeSeconds).toBe("number");
      expect(typeof res.body.data.timestamp).toBe("string");
    }
  });

  it("returns 404 JSend fail for unknown routes", async () => {
    const res = await request(testApp).get("/api/v1/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      status: "fail",
      data: {
        code: "ROUTE_NOT_FOUND",
        message: "Route GET /api/v1/does-not-exist not found",
      },
    });
  });

  it("applies Helmet security headers and hides x-powered-by", async () => {
    const res = await request(testApp).get("/health");

    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-dns-prefetch-control"]).toBe("off");
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("enforces strict CORS with credentials only for FRONTEND_ORIGIN", async () => {
    const allowedRes = await request(testApp)
      .get("/health")
      .set("Origin", "http://localhost:3000");

    expect(allowedRes.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(allowedRes.headers["access-control-allow-credentials"]).toBe("true");

    const untrustedRes = await request(testApp)
      .get("/health")
      .set("Origin", "https://evil.example");

    expect(untrustedRes.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("returns 400 JSend fail on malformed JSON request body", async () => {
    const res = await request(testApp)
      .post("/__test/validate")
      .set("Content-Type", "application/json")
      .send('{"email": invalid}');

    expect(res.status).toBe(400);
    expect(res.body.status).toBe("fail");
    expect(res.body.data.code).toBe("INVALID_JSON");
  });

  it("maps ZodError to 400 JSend fail with field errors", async () => {
    const res = await request(testApp)
      .post("/__test/validate")
      .send({ email: "not-an-email" });

    expect(res.status).toBe(400);
    expect(res.body.status).toBe("fail");
    expect(res.body.data.code).toBe("VALIDATION_ERROR");
    expect(res.body.data.fields.email).toBeDefined();
  });

  it("hides err.stack and internal message in production error responses", async () => {
    const res = await request(prodApp).get("/__test/boom");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      status: "error",
      message: "Internal server error",
      code: "INTERNAL_ERROR",
    });
    expect(res.body.stack).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain("Sensitive database");
  });

  it("enforces PostgreSQL CHECK constraint on trips scope and organization_id", async () => {
    await expect(
      prisma.trip.create({
        data: {
          reference: "MSR-20261226-9991",
          scope: "corporate",
          organizationId: null,
          service: "pointToPoint",
          timing: "scheduled",
          status: "booked",
          paymentStatus: "paid",
          pickupLocation: "Cairo Airport",
          dropoffLocation: "Zamalek",
          scheduledAt: new Date("2026-12-27T10:00:00Z"),
          bookedAt: new Date("2026-12-26T10:00:00Z"),
          vehicleClassSlug: "executive-sedan",
          vehicleClassNameSnapshot: "Executive Sedan",
          pricingKind: "customQuote",
          fareCents: 12000,
          currency: "USD",
          contactName: "Constraint Test",
          contactEmail: "constraint@test.example",
          contactPhone: "+201000000000",
          passengerName: "Constraint Test",
        },
      }),
    ).rejects.toThrow();

    const tempOrg = await prisma.organization.create({
      data: { name: "Constraint Check Org" },
    });

    try {
      await expect(
        prisma.trip.create({
          data: {
            reference: "MSR-20261226-9992",
            scope: "personal",
            organizationId: tempOrg.id,
            service: "pointToPoint",
            timing: "scheduled",
            status: "booked",
            paymentStatus: "paid",
            pickupLocation: "Cairo Airport",
            dropoffLocation: "Maadi",
            scheduledAt: new Date("2026-12-27T10:00:00Z"),
            bookedAt: new Date("2026-12-26T10:00:00Z"),
            vehicleClassSlug: "executive-sedan",
            vehicleClassNameSnapshot: "Executive Sedan",
            pricingKind: "customQuote",
            fareCents: 10000,
            currency: "USD",
            contactName: "Constraint Test",
            contactEmail: "constraint@test.example",
            contactPhone: "+201000000000",
            passengerName: "Constraint Test",
          },
        }),
      ).rejects.toThrow();
    } finally {
      await prisma.organization.delete({ where: { id: tempOrg.id } });
    }
  });

  it("exempts GET /health from baseline rate limiting and enforces its own dedicated healthLimit", async () => {
    const rateLimitedApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: true,
      rateLimit: {
        windowMs: 60_000,
        baselineLimit: 2,
      },
      registerExtraRoutes: (app) => {
        app.get("/__test/ping", (_req, res) => {
          res.status(200).json({ status: "success", data: { pong: true } });
        });
      },
    });

    for (let i = 0; i < 5; i += 1) {
      const healthRes = await request(rateLimitedApp).get(
        i % 2 === 0 ? "/health" : "/ready",
      );
      expect(healthRes.status).toBe(200);
      expect(healthRes.body.data.status).toBe("ok");
    }

    expect((await request(rateLimitedApp).get("/__test/ping")).status).toBe(
      200,
    );
    expect((await request(rateLimitedApp).get("/__test/ping")).status).toBe(
      200,
    );
    const limitedRes = await request(rateLimitedApp).get("/__test/ping");
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

    // Dedicated healthLimit enforces its own ceiling independently of baselineLimit.
    const dedicatedHealthApp = createApp({
      nodeEnv: "test",
      frontendOrigin: "http://localhost:3000",
      enableRateLimit: true,
      rateLimit: {
        windowMs: 60_000,
        baselineLimit: 20,
        healthLimit: 3,
      },
      registerExtraRoutes: (app) => {
        app.get("/__test/ping", (_req, res) => {
          res.status(200).json({ status: "success", data: { pong: true } });
        });
      },
    });

    for (let i = 0; i < 3; i += 1) {
      expect(
        (await request(dedicatedHealthApp).get(i === 1 ? "/ready" : "/health"))
          .status,
      ).toBe(200);
    }
    const healthThrottled = await request(dedicatedHealthApp).get("/health");
    expect(healthThrottled.status).toBe(429);
    expect(healthThrottled.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

    const readyThrottled = await request(dedicatedHealthApp).get("/ready");
    expect(readyThrottled.status).toBe(429);
    expect(readyThrottled.body.data.code).toBe("RATE_LIMIT_EXCEEDED");

    // Non-health traffic remains unaffected by the dedicated /health ceiling.
    expect((await request(dedicatedHealthApp).get("/__test/ping")).status).toBe(
      200,
    );
  });

  it("returns 503 DATABASE_UNAVAILABLE on /health DB failure and bounded probe timeout without unhandledRejection", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const querySpy = vi
      .spyOn(prisma, "$queryRaw")
      .mockRejectedValueOnce(new Error("Simulated DB failure"))
      .mockRejectedValueOnce(new Error("Simulated DB failure on /ready"));

    try {
      for (const path of ["/health", "/ready"]) {
        const res = await request(prodApp).get(path);
        expect(res.status).toBe(503);
        expect(res.body).toEqual({
          status: "error",
          message: "Database connectivity check failed",
          code: "DATABASE_UNAVAILABLE",
        });
      }
    } finally {
      querySpy.mockRestore();
      errorSpy.mockRestore();
    }

    let rejectLate!: (err: Error) => void;
    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      await expect(
        getHealthStatus({
          timeoutMs: 25,
          checkDatabase: () =>
            new Promise((_resolve, reject) => {
              rejectLate = reject;
            }),
        }),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: "DATABASE_UNAVAILABLE",
      });

      // Trigger a late rejection after timeout settled and verify it is safely handled.
      rejectLate(new Error("Late DB error after probe timeout"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("maps oversized JSON bodies to 413 PAYLOAD_TOO_LARGE and unsupported charsets to 415 without leaking stack", async () => {
    const oversizedPayload = JSON.stringify({ data: "x".repeat(120 * 1024) });
    const tooLargeRes = await request(prodApp)
      .post("/__test/validate")
      .set("Content-Type", "application/json")
      .send(oversizedPayload);

    expect(tooLargeRes.status).toBe(413);
    expect(tooLargeRes.body).toEqual({
      status: "fail",
      data: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request payload exceeds the maximum allowed size",
      },
    });
    expect(tooLargeRes.body.stack).toBeUndefined();

    const badCharsetRes = await request(prodApp)
      .post("/__test/validate")
      .set("Content-Type", "application/json; charset=iso-8859-1")
      .send('{"email":"user@example.com"}');

    expect(badCharsetRes.status).toBe(415);
    expect(badCharsetRes.body).toEqual({
      status: "fail",
      data: {
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Unsupported request charset or content encoding",
      },
    });

    const badEncodingRes = await request(prodApp)
      .post("/__test/validate")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "unsupported-encoding")
      .send('{"email":"user@example.com"}');

    expect(badEncodingRes.status).toBe(415);
    expect(badEncodingRes.body).toEqual({
      status: "fail",
      data: {
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Unsupported request charset or content encoding",
      },
    });
  });

  it("enforces all 9 numeric CHECK constraints with exact PostgreSQL constraint identity and cleans up fixtures", async () => {
    const uniqueSuffix = Date.now();
    const fixtureSlugPrefix = `infra-chk-${uniqueSuffix}-`;
    const fixtureEmailSuffix = `${uniqueSuffix}@infra-chk.example`;

    async function expectPgCheckViolation(
      operation: Promise<unknown>,
      expectedConstraint: string,
    ): Promise<void> {
      let caught: unknown;
      try {
        await operation;
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      const details =
        caught instanceof Error
          ? `${caught.message} ${JSON.stringify(caught, Object.getOwnPropertyNames(caught))}`
          : String(caught);
      expect(details).toContain(expectedConstraint);
      expect(details).toMatch(/23514|violates check constraint/i);
    }

    try {
      await expectPgCheckViolation(
        prisma.user.create({
          data: {
            email: `neg-tv-${fixtureEmailSuffix}`,
            fullName: "Negative Token Version",
            tokenVersion: -1,
          },
        }),
        "users_token_version_non_negative_check",
      );

      await expectPgCheckViolation(
        prisma.verificationToken.create({
          data: {
            email: `neg-att-${fixtureEmailSuffix}`,
            purpose: "email_verification",
            tokenHash: "a".repeat(64),
            attempts: -1,
            expiresAt: new Date(Date.now() + 60_000),
          },
        }),
        "verification_tokens_attempts_non_negative_check",
      );

      await expectPgCheckViolation(
        prisma.vehicleClass.create({
          data: {
            slug: `${fixtureSlugPrefix}neg-pax`,
            nameEn: "Invalid",
            nameAr: "غير صالح",
            nameFr: "Invalide",
            maxPassengers: 0,
            maxLuggage: 1,
            baseFareCents: 1000,
            hourlyRateCents: 500,
          },
        }),
        "vehicle_classes_max_passengers_positive_check",
      );

      await expectPgCheckViolation(
        prisma.vehicleClass.create({
          data: {
            slug: `${fixtureSlugPrefix}neg-lug`,
            nameEn: "Invalid",
            nameAr: "غير صالح",
            nameFr: "Invalide",
            maxPassengers: 2,
            maxLuggage: -1,
            baseFareCents: 1000,
            hourlyRateCents: 500,
          },
        }),
        "vehicle_classes_max_luggage_non_negative_check",
      );

      await expectPgCheckViolation(
        prisma.vehicleClass.create({
          data: {
            slug: `${fixtureSlugPrefix}zero-base`,
            nameEn: "Invalid",
            nameAr: "غير صالح",
            nameFr: "Invalide",
            maxPassengers: 2,
            maxLuggage: 1,
            baseFareCents: 0,
            hourlyRateCents: 500,
          },
        }),
        "vehicle_classes_base_fare_cents_positive_check",
      );

      await expectPgCheckViolation(
        prisma.vehicleClass.create({
          data: {
            slug: `${fixtureSlugPrefix}zero-hr`,
            nameEn: "Invalid",
            nameAr: "غير صالح",
            nameFr: "Invalide",
            maxPassengers: 2,
            maxLuggage: 1,
            baseFareCents: 1000,
            hourlyRateCents: 0,
          },
        }),
        "vehicle_classes_hourly_rate_cents_positive_check",
      );

      const validClass = await prisma.vehicleClass.create({
        data: {
          slug: `${fixtureSlugPrefix}valid`,
          nameEn: "Valid Check Class",
          nameAr: "فئة صالحة",
          nameFr: "Classe valide",
          maxPassengers: 3,
          maxLuggage: 2,
          baseFareCents: 5000,
          hourlyRateCents: 2500,
        },
      });

      await expectPgCheckViolation(
        prisma.vehicleModel.create({
          data: {
            vehicleClassId: validClass.id,
            slug: `${fixtureSlugPrefix}neg-delta`,
            displayName: "Negative Delta Model",
            priceDeltaCents: -100,
          },
        }),
        "vehicle_models_price_delta_cents_non_negative_check",
      );

      await expectPgCheckViolation(
        prisma.bookingHold.create({
          data: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo",
            dropoffLocation: "Giza",
            scheduledAt: new Date("2028-01-01T10:00:00Z"),
            passengersCount: 0,
            luggageCount: 1,
            vehicleClassId: validClass.id,
            pricingKind: "customQuote",
            quotedFareCents: 5000,
            contactName: "Check User",
            contactEmail: `hold-pax-${fixtureEmailSuffix}`,
            contactPhone: "+201000000000",
            passengerName: "Check User",
            expiresAt: new Date("2028-01-01T10:10:00Z"),
          },
        }),
        "booking_holds_passengers_count_positive_check",
      );

      await expectPgCheckViolation(
        prisma.bookingHold.create({
          data: {
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Cairo",
            dropoffLocation: "Giza",
            scheduledAt: new Date("2028-01-01T10:00:00Z"),
            passengersCount: 1,
            luggageCount: -1,
            vehicleClassId: validClass.id,
            pricingKind: "customQuote",
            quotedFareCents: 5000,
            contactName: "Check User",
            contactEmail: `hold-lug-${fixtureEmailSuffix}`,
            contactPhone: "+201000000000",
            passengerName: "Check User",
            expiresAt: new Date("2028-01-01T10:10:00Z"),
          },
        }),
        "booking_holds_luggage_count_non_negative_check",
      );
    } finally {
      await prisma.bookingHold.deleteMany({
        where: { contactEmail: { endsWith: fixtureEmailSuffix } },
      });
      await prisma.vehicleModel.deleteMany({
        where: { slug: { startsWith: fixtureSlugPrefix } },
      });
      await prisma.vehicleClass.deleteMany({
        where: { slug: { startsWith: fixtureSlugPrefix } },
      });
      await prisma.verificationToken.deleteMany({
        where: { email: { endsWith: fixtureEmailSuffix } },
      });
      await prisma.user.deleteMany({
        where: { email: { endsWith: fixtureEmailSuffix } },
      });
    }
  });

  it("verifies partial availability indexes via pg_indexes and deterministic unambiguous trip model backfill", async () => {
    const indexes = await prisma.$queryRaw<
      Array<{ indexname: string; indexdef: string }>
    >`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'booking_holds_active_class_scheduled_idx',
          'trips_active_class_scheduled_idx'
        )
    `;

    const byName = new Map(indexes.map((row) => [row.indexname, row.indexdef]));
    const holdsIdx = byName.get("booking_holds_active_class_scheduled_idx");
    const tripsIdx = byName.get("trips_active_class_scheduled_idx");

    expect(holdsIdx).toBeDefined();
    expect(holdsIdx).toContain("(vehicle_class_id, scheduled_at)");
    expect(holdsIdx).toMatch(/WHERE.*status = 'active'/i);

    expect(tripsIdx).toBeDefined();
    expect(tripsIdx).toContain("(vehicle_class_id, scheduled_at)");
    expect(tripsIdx).toMatch(/WHERE.*booked.*inProgress/i);

    // Exercise the exact deterministic backfill SQL on isolated legacy trips:
    // 1) exact slug match (even when display_name is duplicated),
    // 2) unambiguous display_name match,
    // 3) ambiguous duplicate display_name (must remain NULL),
    // 4) class-only trip with NULL model snapshot (must remain NULL).
    const suffix = Date.now();
    const classSlug = `infra-bf-${suffix}`;
    const refPrefix = "MSR-20980101-";

    const testClass = await prisma.vehicleClass.create({
      data: {
        slug: classSlug,
        nameEn: "Backfill Test Class",
        nameAr: "فئة اختبار",
        nameFr: "Classe test",
        maxPassengers: 4,
        maxLuggage: 3,
        baseFareCents: 10000,
        hourlyRateCents: 5000,
      },
    });

    try {
      const [uniqueModel, dupModelA] = await Promise.all([
        prisma.vehicleModel.create({
          data: {
            vehicleClassId: testClass.id,
            slug: `${classSlug}-unique`,
            displayName: "Unique Backfill Model",
            priceDeltaCents: 1000,
          },
        }),
        prisma.vehicleModel.create({
          data: {
            vehicleClassId: testClass.id,
            slug: `${classSlug}-dup-a`,
            displayName: "Shared Duplicate Display Name",
            priceDeltaCents: 1000,
          },
        }),
        prisma.vehicleModel.create({
          data: {
            vehicleClassId: testClass.id,
            slug: `${classSlug}-dup-b`,
            displayName: "Shared Duplicate Display Name",
            priceDeltaCents: 1500,
          },
        }),
      ]);

      const baseTripData = {
        scope: "personal" as const,
        organizationId: null,
        service: "pointToPoint" as const,
        timing: "scheduled" as const,
        status: "booked" as const,
        paymentStatus: "paid" as const,
        pickupLocation: "Cairo",
        dropoffLocation: "Giza",
        scheduledAt: new Date("2028-02-01T10:00:00Z"),
        vehicleClassId: null,
        vehicleModelId: null,
        vehicleClassSlug: classSlug,
        vehicleClassNameSnapshot: "Backfill Test Class",
        pricingKind: "customQuote" as const,
        fareCents: 10000,
        currency: "USD",
        contactName: "Backfill Test",
        contactEmail: `bf-${suffix}@infra-chk.example`,
        contactPhone: "+201000000000",
        passengerName: "Backfill Test",
      };

      const [slugTrip, uniqueNameTrip, ambiguousNameTrip, classOnlyTrip] =
        await Promise.all([
          prisma.trip.create({
            data: {
              ...baseTripData,
              reference: `${refPrefix}0001`,
              vehicleModelSnapshot: dupModelA.slug,
            },
          }),
          prisma.trip.create({
            data: {
              ...baseTripData,
              reference: `${refPrefix}0002`,
              vehicleModelSnapshot: uniqueModel.displayName,
            },
          }),
          prisma.trip.create({
            data: {
              ...baseTripData,
              reference: `${refPrefix}0003`,
              vehicleModelSnapshot: "Shared Duplicate Display Name",
            },
          }),
          prisma.trip.create({
            data: {
              ...baseTripData,
              reference: `${refPrefix}0004`,
              vehicleModelSnapshot: null,
            },
          }),
        ]);

      await prisma.$executeRaw`
        UPDATE "trips" AS t
        SET "vehicle_class_id" = vc."id"
        FROM "vehicle_classes" AS vc
        WHERE t."vehicle_class_id" IS NULL
          AND t."vehicle_class_slug" = vc."slug"
      `;

      await prisma.$executeRaw`
        UPDATE "trips" AS t
        SET "vehicle_model_id" = vm."id"
        FROM "vehicle_models" AS vm
        WHERE t."vehicle_model_id" IS NULL
          AND t."vehicle_class_id" IS NOT NULL
          AND t."vehicle_model_snapshot" IS NOT NULL
          AND vm."vehicle_class_id" = t."vehicle_class_id"
          AND vm."slug" = t."vehicle_model_snapshot"
      `;

      await prisma.$executeRaw`
        UPDATE "trips" AS t
        SET "vehicle_model_id" = matched."model_id"
        FROM (
          SELECT
            "vehicle_class_id",
            "display_name",
            MIN("id"::text)::uuid AS "model_id"
          FROM "vehicle_models"
          GROUP BY "vehicle_class_id", "display_name"
          HAVING COUNT(*) = 1
        ) AS matched
        WHERE t."vehicle_model_id" IS NULL
          AND t."vehicle_class_id" IS NOT NULL
          AND t."vehicle_model_snapshot" IS NOT NULL
          AND matched."vehicle_class_id" = t."vehicle_class_id"
          AND matched."display_name" = t."vehicle_model_snapshot"
      `;

      const refreshed = await prisma.trip.findMany({
        where: {
          id: {
            in: [
              slugTrip.id,
              uniqueNameTrip.id,
              ambiguousNameTrip.id,
              classOnlyTrip.id,
            ],
          },
        },
        select: { id: true, vehicleClassId: true, vehicleModelId: true },
      });
      const byId = new Map(refreshed.map((row) => [row.id, row]));

      expect(byId.get(slugTrip.id)).toEqual({
        id: slugTrip.id,
        vehicleClassId: testClass.id,
        vehicleModelId: dupModelA.id,
      });
      expect(byId.get(uniqueNameTrip.id)).toEqual({
        id: uniqueNameTrip.id,
        vehicleClassId: testClass.id,
        vehicleModelId: uniqueModel.id,
      });
      expect(byId.get(ambiguousNameTrip.id)).toEqual({
        id: ambiguousNameTrip.id,
        vehicleClassId: testClass.id,
        vehicleModelId: null,
      });
      expect(byId.get(classOnlyTrip.id)).toEqual({
        id: classOnlyTrip.id,
        vehicleClassId: testClass.id,
        vehicleModelId: null,
      });
    } finally {
      await prisma.trip.deleteMany({
        where: { reference: { startsWith: refPrefix } },
      });
      await prisma.vehicleModel.deleteMany({
        where: { vehicleClassId: testClass.id },
      });
      await prisma.vehicleClass.delete({ where: { id: testClass.id } });
    }
  });

  it("enforces BE-004 payment fingerprint and reference counter CHECK constraints plus the pending-payment partial unique index", async () => {
    async function capturePgError(
      operation: Promise<unknown>,
    ): Promise<string> {
      try {
        await operation;
        return "";
      } catch (err) {
        return err instanceof Error
          ? `${err.message} ${JSON.stringify(err, Object.getOwnPropertyNames(err))}`
          : String(err);
      }
    }

    const badFingerprintError = await capturePgError(
      prisma.payment.create({
        data: {
          idempotencyKey: `infra-fp-${Date.now()}`,
          amountCents: 5000,
          currency: "USD",
          status: "pending",
          provider: "pending",
          requestFingerprint: "not-a-sha256-hex",
        },
      }),
    );
    expect(badFingerprintError).toContain(
      "payments_request_fingerprint_format_check",
    );
    expect(badFingerprintError).toMatch(/23514|violates check constraint/i);

    const negativeCounterError = await capturePgError(
      prisma.referenceCounter.create({
        data: { scope: `infra:negative:${Date.now()}`, value: -1 },
      }),
    );
    expect(negativeCounterError).toContain(
      "reference_counters_value_non_negative_check",
    );
    expect(negativeCounterError).toMatch(/23514|violates check constraint/i);

    const indexRows = await prisma.$queryRaw<
      Array<{ indexname: string; indexdef: string }>
    >`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'payments_booking_hold_id_pending_key'
    `;
    expect(indexRows).toHaveLength(1);
    expect(indexRows[0]?.indexdef).toContain("(booking_hold_id)");
    expect(indexRows[0]?.indexdef).toMatch(/WHERE.*status = 'pending'/i);
  });

  it("enforces seed production hard-refusal and non-default SEED_DEV_PASSWORD", () => {
    const validBaseEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "development",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/masar_dev",
      SEED_DEV_PASSWORD: "CustomStrongSeedPass123",
    };

    expect(resolveSeedConfig(validBaseEnv)).toEqual({
      databaseUrl: "postgresql://postgres:postgres@localhost:5432/masar_dev",
      devPassword: "CustomStrongSeedPass123",
    });

    expect(() =>
      resolveSeedConfig({
        ...validBaseEnv,
        NODE_ENV: "production",
      }),
    ).toThrow(/production/i);

    expect(() =>
      resolveSeedConfig({
        ...validBaseEnv,
        SEED_DEV_PASSWORD: "",
      }),
    ).toThrow(/SEED_DEV_PASSWORD/);

    expect(() =>
      resolveSeedConfig({
        ...validBaseEnv,
        SEED_DEV_PASSWORD: "MasarDev123!",
      }),
    ).toThrow(/SEED_DEV_PASSWORD/);

    expect(() =>
      resolveSeedConfig({
        ...validBaseEnv,
        SEED_DEV_PASSWORD: "replace-with-dev-seed-password-123",
      }),
    ).toThrow(/SEED_DEV_PASSWORD/);
  });

  it("validates production JWT_SECRET, canonical HTTPS FRONTEND_ORIGIN for CORS, and JWT_EXPIRES_IN duration grammar", async () => {
    const validProdEnv = {
      NODE_ENV: "production",
      PORT: "4000",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/masar",
      FRONTEND_ORIGIN: "HTTPS://Masar.Example",
      JWT_SECRET: "prod-jwt-secret-high-entropy-value-9876543210",
      JWT_EXPIRES_IN: "7d",
      OTP_PEPPER: "prod-otp-pepper-high-entropy-value-9876543210",
    };

    const parsedUpper = envSchema.safeParse(validProdEnv);
    expect(parsedUpper.success).toBe(true);
    if (parsedUpper.success) {
      expect(parsedUpper.data.FRONTEND_ORIGIN).toBe("https://masar.example");
    }

    const parsedTrailingSlash = envSchema.safeParse({
      ...validProdEnv,
      FRONTEND_ORIGIN: "https://masar.example/",
    });
    expect(parsedTrailingSlash.success).toBe(true);
    if (parsedTrailingSlash.success) {
      expect(parsedTrailingSlash.data.FRONTEND_ORIGIN).toBe(
        "https://masar.example",
      );

      const corsApp = createApp({
        nodeEnv: "production",
        frontendOrigin: parsedTrailingSlash.data.FRONTEND_ORIGIN,
        enableRateLimit: false,
      });
      const corsRes = await request(corsApp)
        .get("/health")
        .set("Origin", "https://masar.example");
      expect(corsRes.headers["access-control-allow-origin"]).toBe(
        "https://masar.example",
      );
      expect(corsRes.headers["access-control-allow-credentials"]).toBe("true");
    }

    // Reject path, query, hash, and credentials in FRONTEND_ORIGIN.
    for (const badOrigin of [
      "https://masar.example/app",
      "https://masar.example/?a=1",
      "https://masar.example/?",
      "https://masar.example/#section",
      "https://masar.example/#",
      "https://user:pass@masar.example",
      "http://masar.example",
    ]) {
      expect(
        envSchema.safeParse({
          ...validProdEnv,
          FRONTEND_ORIGIN: badOrigin,
        }).success,
      ).toBe(false);
    }

    // Placeholder / low-entropy JWT_SECRET rejected in production.
    for (const badSecret of [
      "replace-with-at-least-32-random-characters-in-your-env",
      "ci-only-masar-jwt-secret-key-never-used-in-production",
      "REPLACE-WITH-CUSTOM-JWT-SECRET-VALUE-1234567890",
      "z".repeat(40),
    ]) {
      expect(
        envSchema.safeParse({
          ...validProdEnv,
          JWT_SECRET: badSecret,
        }).success,
      ).toBe(false);
    }

    // Invalid or unitless JWT_EXPIRES_IN rejected in all environments.
    for (const badDuration of ["7days", "3600", "0d", "-5m", "abc", ""]) {
      expect(parseDurationToMs(badDuration)).toBeUndefined();
      expect(
        envSchema.safeParse({
          ...validProdEnv,
          JWT_EXPIRES_IN: badDuration,
        }).success,
      ).toBe(false);
    }

    expect(parseDurationToMs("15m")).toBe(15 * 60 * 1000);
    expect(parseDurationToMs("12h")).toBe(12 * 60 * 60 * 1000);
    expect(parseDurationToMs("7d")).toBe(7 * 24 * 60 * 60 * 1000);
  });
});
