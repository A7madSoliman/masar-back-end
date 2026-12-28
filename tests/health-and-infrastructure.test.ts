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
  it("GET /health returns 200 JSend success with connected database", async () => {
    const res = await request(testApp).get("/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("success");
    expect(res.body.data.status).toBe("ok");
    expect(res.body.data.database).toBe("connected");
    expect(typeof res.body.data.uptimeSeconds).toBe("number");
    expect(typeof res.body.data.timestamp).toBe("string");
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

  it("exempts GET /health from baseline rate limiting while rate-limiting non-health routes", async () => {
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
      const healthRes = await request(rateLimitedApp).get("/health");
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
  });

  it("returns 503 DATABASE_UNAVAILABLE on /health DB failure and bounded probe timeout without unhandledRejection", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const querySpy = vi
      .spyOn(prisma, "$queryRaw")
      .mockRejectedValueOnce(new Error("Simulated DB failure"));

    try {
      const res = await request(prodApp).get("/health");
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: "error",
        message: "Database connectivity check failed",
        code: "DATABASE_UNAVAILABLE",
      });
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

  it("enforces all 9 numeric CHECK constraints on users, verification_tokens, vehicle_classes, vehicle_models, and booking_holds", async () => {
    const uniqueSuffix = Date.now();

    await expect(
      prisma.user.create({
        data: {
          email: `neg-tv-${uniqueSuffix}@infra-test.example`,
          fullName: "Negative Token Version",
          tokenVersion: -1,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.verificationToken.create({
        data: {
          email: `neg-att-${uniqueSuffix}@infra-test.example`,
          purpose: "email_verification",
          tokenHash: "a".repeat(64),
          attempts: -1,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.vehicleClass.create({
        data: {
          slug: `infra-neg-pax-${uniqueSuffix}`,
          nameEn: "Invalid",
          nameAr: "غير صالح",
          nameFr: "Invalide",
          maxPassengers: 0,
          maxLuggage: 1,
          baseFareCents: 1000,
          hourlyRateCents: 500,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.vehicleClass.create({
        data: {
          slug: `infra-neg-lug-${uniqueSuffix}`,
          nameEn: "Invalid",
          nameAr: "غير صالح",
          nameFr: "Invalide",
          maxPassengers: 2,
          maxLuggage: -1,
          baseFareCents: 1000,
          hourlyRateCents: 500,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.vehicleClass.create({
        data: {
          slug: `infra-zero-base-${uniqueSuffix}`,
          nameEn: "Invalid",
          nameAr: "غير صالح",
          nameFr: "Invalide",
          maxPassengers: 2,
          maxLuggage: 1,
          baseFareCents: 0,
          hourlyRateCents: 500,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.vehicleClass.create({
        data: {
          slug: `infra-zero-hr-${uniqueSuffix}`,
          nameEn: "Invalid",
          nameAr: "غير صالح",
          nameFr: "Invalide",
          maxPassengers: 2,
          maxLuggage: 1,
          baseFareCents: 1000,
          hourlyRateCents: 0,
        },
      }),
    ).rejects.toThrow();

    const validClass = await prisma.vehicleClass.create({
      data: {
        slug: `infra-valid-cls-${uniqueSuffix}`,
        nameEn: "Valid Check Class",
        nameAr: "فئة صالحة",
        nameFr: "Classe valide",
        maxPassengers: 3,
        maxLuggage: 2,
        baseFareCents: 5000,
        hourlyRateCents: 2500,
      },
    });

    try {
      await expect(
        prisma.vehicleModel.create({
          data: {
            vehicleClassId: validClass.id,
            slug: `infra-neg-delta-${uniqueSuffix}`,
            displayName: "Negative Delta Model",
            priceDeltaCents: -100,
          },
        }),
      ).rejects.toThrow();

      await expect(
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
            contactEmail: `hold-pax-${uniqueSuffix}@infra-test.example`,
            contactPhone: "+201000000000",
            passengerName: "Check User",
            expiresAt: new Date("2028-01-01T10:10:00Z"),
          },
        }),
      ).rejects.toThrow();

      await expect(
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
            contactEmail: `hold-lug-${uniqueSuffix}@infra-test.example`,
            contactPhone: "+201000000000",
            passengerName: "Check User",
            expiresAt: new Date("2028-01-01T10:10:00Z"),
          },
        }),
      ).rejects.toThrow();
    } finally {
      await prisma.vehicleClass.delete({ where: { id: validClass.id } });
    }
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

  it("validates production JWT_SECRET, HTTPS FRONTEND_ORIGIN, and JWT_EXPIRES_IN duration grammar", () => {
    const validProdEnv = {
      NODE_ENV: "production",
      PORT: "4000",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/masar",
      FRONTEND_ORIGIN: "HTTPS://masar.example",
      JWT_SECRET: "prod-jwt-secret-high-entropy-value-9876543210",
      JWT_EXPIRES_IN: "7d",
      OTP_PEPPER: "prod-otp-pepper-high-entropy-value-9876543210",
    };

    expect(envSchema.safeParse(validProdEnv).success).toBe(true);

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

    // Non-HTTPS FRONTEND_ORIGIN rejected in production.
    expect(
      envSchema.safeParse({
        ...validProdEnv,
        FRONTEND_ORIGIN: "http://masar.example",
      }).success,
    ).toBe(false);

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
