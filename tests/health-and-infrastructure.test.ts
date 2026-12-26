import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";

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
});
