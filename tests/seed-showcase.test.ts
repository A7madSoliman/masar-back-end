import bcrypt from "bcrypt";
import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCatalog } from "../prisma/seed-catalog.js";
import {
  resetPublicShowcase,
  resolveShowcaseSeedConfig,
  seedShowcase,
  type ShowcaseSeedConfig,
} from "../prisma/seed-showcase.js";
import {
  PRIVATE_SYNTHETIC_EMPLOYEES,
  PUBLIC_DEMO_EMAIL,
  PUBLIC_DEMO_FULL_NAME,
  PUBLIC_DEMO_ORG_NAME,
  PUBLIC_SYNTHETIC_EMPLOYEES,
  SHOWCASE_PRIVATE_IDS,
  SHOWCASE_PUBLIC_IDS,
} from "../prisma/showcase-data.js";
import { createApp } from "../src/app.js";
import { disconnectPrisma, prisma } from "../src/config/prisma.js";
import {
  formatReceiptReference,
  formatTripReference,
} from "../src/utils/references.js";

const TEST_DB_URL = "postgresql://postgres:postgres@localhost:5432/masar_test";
const DEMO_PASS_1 = "DemoShowcasePass1!";
const DEMO_PASS_2 = "DemoShowcasePass2!";
const OWNER_INITIAL_PASS = "OwnerInitialPass1!";
const OWNER_RESET_PASS = "OwnerResetPass2!";
const FIXED_NOW = new Date("2026-08-18T12:00:00.000Z");

async function cleanupTestEntities(emails: string[], orgIds: string[]) {
  const users = await prisma.user.findMany({
    where: { email: { in: emails } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const trips = await prisma.trip.findMany({
    where: {
      OR: [
        { organizationId: { in: orgIds } },
        ...(userIds.length > 0 ? [{ userId: { in: userIds } }] : []),
      ],
    },
    select: { id: true },
  });
  const tripIds = trips.map((t) => t.id);

  const holds = await prisma.bookingHold.findMany({
    where: {
      OR: [
        { organizationId: { in: orgIds } },
        ...(userIds.length > 0 ? [{ userId: { in: userIds } }] : []),
      ],
    },
    select: { id: true },
  });
  const holdIds = holds.map((h) => h.id);

  await prisma.$transaction(async (tx) => {
    if (tripIds.length > 0) {
      await tx.receipt.deleteMany({ where: { tripId: { in: tripIds } } });
    }
    if (tripIds.length > 0 || holdIds.length > 0) {
      await tx.payment.deleteMany({
        where: {
          OR: [
            ...(tripIds.length > 0 ? [{ tripId: { in: tripIds } }] : []),
            ...(holdIds.length > 0 ? [{ bookingHoldId: { in: holdIds } }] : []),
          ],
        },
      });
    }
    if (tripIds.length > 0) {
      await tx.trip.deleteMany({ where: { id: { in: tripIds } } });
    }
    if (holdIds.length > 0) {
      await tx.bookingHold.deleteMany({ where: { id: { in: holdIds } } });
    }
    await tx.verificationToken.deleteMany({
      where: {
        OR: [
          { email: { in: emails } },
          ...(userIds.length > 0 ? [{ userId: { in: userIds } }] : []),
          { organizationMember: { organizationId: { in: orgIds } } },
        ],
      },
    });
    await tx.organizationMember.deleteMany({
      where: { organizationId: { in: orgIds } },
    });
    await tx.inquiry.deleteMany({
      where: {
        OR: [
          { email: { in: emails } },
          ...(userIds.length > 0 ? [{ userId: { in: userIds } }] : []),
        ],
      },
    });
    await tx.organization.deleteMany({ where: { id: { in: orgIds } } });
    if (userIds.length > 0) {
      await tx.user.deleteMany({ where: { id: { in: userIds } } });
    }
  });
}

describe("Production-safe portfolio showcase seed & public reset (BE-009)", () => {
  const runSuffix = crypto.randomBytes(4).toString("hex");
  const ownerEmail = `owner.${runSuffix}@showcase-test.example`;
  const freshOwnerEmail = `fresh-owner.${runSuffix}@showcase-test.example`;
  const organicEmail = `organic.${runSuffix}@showcase-test.example`;
  const organicOrgId = crypto.randomUUID();
  const allSyntheticEmails = [
    PUBLIC_DEMO_EMAIL,
    ...PUBLIC_SYNTHETIC_EMPLOYEES.map((e) => e.email),
    ...PRIVATE_SYNTHETIC_EMPLOYEES.map((e) => e.email),
    ownerEmail,
    freshOwnerEmail,
    organicEmail,
  ];
  const allOrgIds = [
    SHOWCASE_PUBLIC_IDS.org,
    SHOWCASE_PRIVATE_IDS.org,
    organicOrgId,
  ];

  beforeAll(async () => {
    await seedCatalog(prisma);
    await cleanupTestEntities(allSyntheticEmails, allOrgIds);
  });

  afterAll(async () => {
    await cleanupTestEntities(allSyntheticEmails, allOrgIds);
    await disconnectPrisma();
  });

  describe("resolveShowcaseSeedConfig gating & validation", () => {
    it("refuses execution in all environments unless ALLOW_PRODUCTION_SHOWCASE_SEED is literally 'true'", () => {
      for (const nodeEnv of ["development", "test", "production"]) {
        expect(() =>
          resolveShowcaseSeedConfig({
            NODE_ENV: nodeEnv,
            DATABASE_URL: TEST_DB_URL,
            SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          }),
        ).toThrow(/ALLOW_PRODUCTION_SHOWCASE_SEED/);
      }

      for (const badFlag of [" true", "true ", " true ", "TRUE", "1"]) {
        expect(() =>
          resolveShowcaseSeedConfig({
            NODE_ENV: "production",
            DATABASE_URL: TEST_DB_URL,
            ALLOW_PRODUCTION_SHOWCASE_SEED: badFlag,
            SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          }),
        ).toThrow(/ALLOW_PRODUCTION_SHOWCASE_SEED/);
      }
    });

    it("refuses pooled (-pooler) Neon URLs unless explicitly overridden", () => {
      const pooledUrl =
        "postgresql://user:pass@ep-cool-host-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
      expect(() =>
        resolveShowcaseSeedConfig({
          NODE_ENV: "production",
          DATABASE_URL: pooledUrl,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
        }),
      ).toThrow(/-pooler/);

      expect(
        resolveShowcaseSeedConfig({
          NODE_ENV: "production",
          DATABASE_URL: pooledUrl,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          ALLOW_POOLED_DATABASE_URL: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
        }).databaseUrl,
      ).toBe(pooledUrl);
    });

    it("enforces strong SHOWCASE_DEMO_PASSWORD and rejects overlapping OWNER_ADMIN_EMAIL", () => {
      expect(() =>
        resolveShowcaseSeedConfig({
          NODE_ENV: "production",
          DATABASE_URL: TEST_DB_URL,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: "password123",
        }),
      ).toThrow(/SHOWCASE_DEMO_PASSWORD/);

      expect(() =>
        resolveShowcaseSeedConfig({
          NODE_ENV: "production",
          DATABASE_URL: TEST_DB_URL,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          OWNER_ADMIN_EMAIL: PUBLIC_DEMO_EMAIL,
          OWNER_ADMIN_PASSWORD: OWNER_INITIAL_PASS,
        }),
      ).toThrow(/overlap/i);

      expect(() =>
        resolveShowcaseSeedConfig({
          NODE_ENV: "production",
          DATABASE_URL: TEST_DB_URL,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          OWNER_ADMIN_EMAIL: ownerEmail,
          OWNER_ADMIN_RESET_PASSWORD: "true",
        }),
      ).toThrow(/OWNER_ADMIN_PASSWORD/);
    });

    it("ignores OWNER_ADMIN_* completely in --reset-public mode", () => {
      const config = resolveShowcaseSeedConfig(
        {
          NODE_ENV: "production",
          DATABASE_URL: TEST_DB_URL,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          OWNER_ADMIN_EMAIL: "not-even-valid",
        },
        ["--reset-public"],
      );
      expect(config.mode).toBe("reset-public");
      expect(config.owner).toBeUndefined();
    });

    it("validates OWNER_ADMIN_FULL_NAME during config resolution and accepts hyphenated/accented names", () => {
      const baseEnv = {
        NODE_ENV: "test",
        DATABASE_URL: TEST_DB_URL,
        ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
        SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
        OWNER_ADMIN_EMAIL: ownerEmail,
      };

      for (const invalidName of [
        "AB",
        "A".repeat(81),
        "Owner123",
        "<script>alert(1)</script>",
        "Иван Петров",
        "Owner  Name",
        "Owner-",
        "Owner--Name",
      ]) {
        expect(
          () =>
            resolveShowcaseSeedConfig({
              ...baseEnv,
              OWNER_ADMIN_FULL_NAME: invalidName,
            }),
          invalidName,
        ).toThrow(/OWNER_ADMIN_FULL_NAME/);
      }

      const hyphenated = resolveShowcaseSeedConfig({
        ...baseEnv,
        OWNER_ADMIN_FULL_NAME: "  E\u0301lodie Lefèvre-Martin  ",
      });
      expect(hyphenated.owner?.fullName).toBe("Élodie Lefèvre-Martin");
    });
  });

  describe("idempotent seeding, owner preservation, isolation, and public-only reset", () => {
    it("seeds both orgs idempotently, preserves existing owner & organic sentinels, and isolates --reset-public", async () => {
      // 1. Seed unrelated organic sentinel rows AND an existing owner user with organic data.
      const vehicleClass = await prisma.vehicleClass.findUniqueOrThrow({
        where: { slug: "executive-sedan" },
      });

      const organicOrg = await prisma.organization.create({
        data: {
          id: organicOrgId,
          name: "Organic Client Corp",
          taxId: "999-001",
        },
      });
      const organicUser = await prisma.user.create({
        data: {
          email: organicEmail,
          fullName: "Organic Customer",
          phone: "+201009998877",
          emailVerifiedAt: new Date("2026-07-01T10:00:00Z"),
          passwordHash: await bcrypt.hash("OrganicPass1!", 4),
        },
      });

      // Plant an organic trip & receipt on FIXED_NOW's date/month to prove zero reference collision.
      const organicTripRef = formatTripReference(FIXED_NOW, 1);
      const organicReceiptRef = formatReceiptReference(FIXED_NOW, 1);
      const existingOrganicRef = await prisma.trip.findUnique({
        where: { reference: organicTripRef },
      });
      const sentinelTripRef = existingOrganicRef
        ? formatTripReference(FIXED_NOW, 8991)
        : organicTripRef;
      const existingOrganicRcp = await prisma.receipt.findUnique({
        where: { receiptReference: organicReceiptRef },
      });
      const sentinelReceiptRef = existingOrganicRcp
        ? formatReceiptReference(FIXED_NOW, 8991)
        : organicReceiptRef;

      const organicTrip = await prisma.trip.create({
        data: {
          reference: sentinelTripRef,
          scope: "personal",
          userId: organicUser.id,
          service: "pointToPoint",
          timing: "scheduled",
          status: "booked",
          paymentStatus: "paid",
          pickupLocation: "Organic Origin",
          dropoffLocation: "Organic Destination",
          scheduledAt: new Date("2026-09-01T10:00:00Z"),
          bookedAt: FIXED_NOW,
          vehicleClassId: vehicleClass.id,
          vehicleClassSlug: vehicleClass.slug,
          vehicleClassNameSnapshot: vehicleClass.nameEn,
          pricingKind: "customQuote",
          fareCents: 12300,
          currency: "USD",
          contactName: organicUser.fullName,
          contactEmail: organicUser.email,
          contactPhone: organicUser.phone ?? "+201009998877",
          passengerName: organicUser.fullName,
        },
      });
      const organicPayment = await prisma.payment.create({
        data: {
          tripId: organicTrip.id,
          idempotencyKey: `organic-sentinel-${runSuffix}`,
          amountCents: 12300,
          currency: "USD",
          status: "succeeded",
          provider: "simulated",
          providerReference: `sim_${sentinelTripRef}`,
          paidAt: FIXED_NOW,
        },
      });
      const organicReceipt = await prisma.receipt.create({
        data: {
          tripId: organicTrip.id,
          paymentId: organicPayment.id,
          receiptReference: sentinelReceiptRef,
          amountCents: 12300,
          currency: "USD",
          issuedAt: FIXED_NOW,
          snapshotJson: { marker: "organic-sentinel" },
        },
      });
      const organicInquiry = await prisma.inquiry.create({
        data: {
          reference: `INQ-20260818-${String(Math.floor(1000 + Math.random() * 8000))}`,
          userId: organicUser.id,
          topic: "general",
          fullName: organicUser.fullName,
          email: organicUser.email,
          phone: "+201009998877",
          message: "Organic inquiry sentinel message",
          locale: "en",
        },
      });

      // Pre-create existing owner user with existing passwordHash, googleSub, phone, verifiedAt, and personal trip.
      const existingOwnerPasswordHash = await bcrypt.hash(
        OWNER_INITIAL_PASS,
        4,
      );
      const existingOwnerVerifiedAt = new Date("2026-06-15T08:00:00Z");
      const existingOwner = await prisma.user.create({
        data: {
          email: ownerEmail,
          fullName: "Existing Owner Name",
          phone: "+201007776655",
          googleSub: `google-sub-${runSuffix}`,
          emailVerifiedAt: existingOwnerVerifiedAt,
          passwordHash: existingOwnerPasswordHash,
          tokenVersion: 2,
        },
      });
      const existingOwnerOrganicTrip = await prisma.trip.create({
        data: {
          reference: `MSR-20260701-${String(Math.floor(5000 + Math.random() * 4000))}`,
          scope: "personal",
          userId: existingOwner.id,
          service: "pointToPoint",
          timing: "scheduled",
          status: "completed",
          paymentStatus: "paid",
          pickupLocation: "Owner Existing Pickup",
          dropoffLocation: "Owner Existing Dropoff",
          scheduledAt: new Date("2026-07-02T10:00:00Z"),
          bookedAt: new Date("2026-07-01T10:00:00Z"),
          vehicleClassId: vehicleClass.id,
          vehicleClassSlug: vehicleClass.slug,
          vehicleClassNameSnapshot: vehicleClass.nameEn,
          pricingKind: "customQuote",
          fareCents: 15000,
          currency: "USD",
          contactName: existingOwner.fullName,
          contactEmail: existingOwner.email,
          contactPhone: "+201007776655",
          passengerName: existingOwner.fullName,
        },
      });

      // Modify a live mobility package temporarily to verify seedShowcase does NOT overwrite catalog edits.
      const originalRamses = await prisma.mobilityPackage.findUniqueOrThrow({
        where: { slug: "ramses" },
      });

      const baseConfig = resolveShowcaseSeedConfig({
        NODE_ENV: "test",
        DATABASE_URL: TEST_DB_URL,
        ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
        SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
        OWNER_ADMIN_EMAIL: ownerEmail,
        OWNER_ORG_NAME: "Custom Private Org",
      });

      try {
        await prisma.mobilityPackage.update({
          where: { slug: "ramses" },
          data: { baseFareCents: 9700 },
        });

        // 2. First showcase seed run.
        const firstRun = await seedShowcase(prisma, baseConfig, {
          now: FIXED_NOW,
        });
        expect(firstRun.publicTripsCreated).toBe(9);
        expect(firstRun.publicTripsReused).toBe(0);
        expect(firstRun.privateTripsCreated).toBe(9);
        expect(firstRun.privateTripsReused).toBe(0);
        expect(firstRun.privateOwnerUserId).toBe(existingOwner.id);

        // Verify catalog edit was preserved (read-only lookup).
        const ramsesAfter = await prisma.mobilityPackage.findUniqueOrThrow({
          where: { slug: "ramses" },
        });
        expect(ramsesAfter.baseFareCents).toBe(9700);

        const countersAfterFirst = await prisma.referenceCounter.findMany({
          orderBy: { scope: "asc" },
        });
        const publicTripsAfterFirst = await prisma.trip.findMany({
          where: {
            OR: [
              { organizationId: SHOWCASE_PUBLIC_IDS.org },
              { userId: firstRun.publicAdminUserId },
            ],
          },
          orderBy: { id: "asc" },
          select: { id: true, reference: true },
        });

        // 3. Second showcase seed run (idempotency check).
        const secondRun = await seedShowcase(prisma, baseConfig, {
          now: FIXED_NOW,
        });
        expect(secondRun.publicTripsCreated).toBe(0);
        expect(secondRun.publicTripsReused).toBe(9);
        expect(secondRun.privateTripsCreated).toBe(0);
        expect(secondRun.privateTripsReused).toBe(9);

        const countersAfterSecond = await prisma.referenceCounter.findMany({
          orderBy: { scope: "asc" },
        });
        expect(
          countersAfterSecond.map((c) => ({ scope: c.scope, value: c.value })),
        ).toEqual(
          countersAfterFirst.map((c) => ({ scope: c.scope, value: c.value })),
        );

        const publicTripsAfterSecond = await prisma.trip.findMany({
          where: {
            OR: [
              { organizationId: SHOWCASE_PUBLIC_IDS.org },
              { userId: firstRun.publicAdminUserId },
            ],
          },
          orderBy: { id: "asc" },
          select: { id: true, reference: true },
        });
        expect(publicTripsAfterSecond).toEqual(publicTripsAfterFirst);

        // 4. Verify existing owner user was preserved intact (passwordHash, googleSub, phone, verifiedAt, tokenVersion, organic trip).
        const ownerAfter = await prisma.user.findUniqueOrThrow({
          where: { id: existingOwner.id },
          include: { memberships: true },
        });
        expect(ownerAfter.passwordHash).toBe(existingOwnerPasswordHash);
        expect(ownerAfter.googleSub).toBe(`google-sub-${runSuffix}`);
        expect(ownerAfter.phone).toBe("+201007776655");
        expect(ownerAfter.emailVerifiedAt?.toISOString()).toBe(
          existingOwnerVerifiedAt.toISOString(),
        );
        expect(ownerAfter.tokenVersion).toBe(2);
        expect(ownerAfter.fullName).toBe("Existing Owner Name");
        expect(
          ownerAfter.memberships.map((m) => ({
            orgId: m.organizationId,
            role: m.role,
            status: m.status,
          })),
        ).toEqual([
          { orgId: SHOWCASE_PRIVATE_IDS.org, role: "admin", status: "active" },
        ]);

        const ownerOrganicStillThere = await prisma.trip.findUnique({
          where: { id: existingOwnerOrganicTrip.id },
        });
        expect(ownerOrganicStillThere).not.toBeNull();

        // 5. Verify OWNER_ADMIN_RESET_PASSWORD=true updates password and bumps tokenVersion once.
        const resetOwnerConfig = resolveShowcaseSeedConfig({
          NODE_ENV: "test",
          DATABASE_URL: TEST_DB_URL,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          OWNER_ADMIN_EMAIL: ownerEmail,
          OWNER_ADMIN_PASSWORD: OWNER_RESET_PASS,
          OWNER_ADMIN_RESET_PASSWORD: "true",
          OWNER_ORG_NAME: "Custom Private Org",
        });
        await seedShowcase(prisma, resetOwnerConfig, { now: FIXED_NOW });
        const ownerResetAfter = await prisma.user.findUniqueOrThrow({
          where: { id: existingOwner.id },
        });
        expect(ownerResetAfter.tokenVersion).toBe(3);
        expect(
          await bcrypt.compare(
            OWNER_RESET_PASS,
            ownerResetAfter.passwordHash ?? "",
          ),
        ).toBe(true);

        // 6. Verify synthetic employees cannot log in (passwordHash === null) and orgs have zero shared users.
        const [publicMembers, privateMembers] = await Promise.all([
          prisma.organizationMember.findMany({
            where: { organizationId: SHOWCASE_PUBLIC_IDS.org },
            include: { user: { select: { id: true, passwordHash: true } } },
          }),
          prisma.organizationMember.findMany({
            where: { organizationId: SHOWCASE_PRIVATE_IDS.org },
            include: { user: { select: { id: true, passwordHash: true } } },
          }),
        ]);
        const publicUserIds = new Set(
          publicMembers.map((m) => m.userId).filter(Boolean),
        );
        const privateUserIds = new Set(
          privateMembers.map((m) => m.userId).filter(Boolean),
        );
        for (const id of publicUserIds) {
          expect(privateUserIds.has(id)).toBe(false);
        }
        for (const m of [...publicMembers, ...privateMembers]) {
          if (m.role === "employee" && m.user) {
            expect(m.user.passwordHash).toBeNull();
          }
        }

        // 7. Verify HTTP Single Identity + strict cross-org isolation via Supertest.
        const app = createApp({
          nodeEnv: "test",
          enableRateLimit: false,
          corporate: { now: () => FIXED_NOW },
        });
        const agent = request.agent(app);
        const loginRes = await agent
          .post("/api/v1/auth/login")
          .send({ email: PUBLIC_DEMO_EMAIL, password: DEMO_PASS_1 });
        expect(loginRes.status).toBe(200);
        expect(loginRes.body.data.user.memberships).toHaveLength(1);
        expect(loginRes.body.data.user.memberships[0].organizationName).toBe(
          PUBLIC_DEMO_ORG_NAME,
        );

        const [acctRes, corpOverviewRes, corpStatementsRes, crossOrgRes] =
          await Promise.all([
            agent.get("/api/v1/account/overview"),
            agent.get("/api/v1/corporate/overview"),
            agent.get("/api/v1/corporate/statements"),
            agent
              .get("/api/v1/corporate/overview")
              .set("X-Organization-Id", SHOWCASE_PRIVATE_IDS.org),
          ]);

        expect(acctRes.status).toBe(200);
        expect(acctRes.body.data.summary.totalBookings).toBe(3);
        expect(acctRes.body.data.nextUpcomingBooking).not.toBeNull();

        expect(corpOverviewRes.status).toBe(200);
        expect(corpOverviewRes.body.data.summary.totalTrips).toBe(4);
        expect(
          corpOverviewRes.body.data.summary.monthlyPaidSpendCents,
        ).toBeGreaterThan(0);

        expect(corpStatementsRes.status).toBe(200);
        expect(
          corpStatementsRes.body.data.statements.length,
        ).toBeGreaterThanOrEqual(3);

        expect(crossOrgRes.status).toBe(403);
        expect(crossOrgRes.body.data.code).toBe(
          "CORPORATE_MEMBERSHIP_REQUIRED",
        );

        // 8. Mutate public demo data, then run --reset-public and verify full restoration + zero collateral damage.
        await prisma.user.update({
          where: { email: PUBLIC_DEMO_EMAIL },
          data: { fullName: "Defaced Name" },
        });
        await prisma.bookingHold.create({
          data: {
            userId: firstRun.publicAdminUserId,
            organizationId: SHOWCASE_PUBLIC_IDS.org,
            service: "pointToPoint",
            timing: "scheduled",
            pickupLocation: "Visitor Hold Pickup",
            dropoffLocation: "Visitor Hold Dropoff",
            scheduledAt: new Date("2026-09-02T10:00:00Z"),
            passengersCount: 2,
            luggageCount: 1,
            vehicleClassId: vehicleClass.id,
            pricingKind: "customQuote",
            quotedFareCents: 9900,
            contactName: "Visitor",
            contactEmail: PUBLIC_DEMO_EMAIL,
            contactPhone: "+201001112201",
            passengerName: "Visitor",
            expiresAt: new Date("2026-09-02T10:10:00Z"),
          },
        });
        await prisma.inquiry.create({
          data: {
            reference: `INQ-20260819-${String(Math.floor(1000 + Math.random() * 8000))}`,
            userId: firstRun.publicAdminUserId,
            topic: "general",
            fullName: "Demo Visitor",
            email: PUBLIC_DEMO_EMAIL,
            phone: "+201001112201",
            message: "Demo visitor inquiry to be cleaned up on reset",
            locale: "en",
          },
        });

        const demoBeforeReset = await prisma.user.findUniqueOrThrow({
          where: { email: PUBLIC_DEMO_EMAIL },
        });
        const counterSnapshotBeforeReset = new Map(
          (await prisma.referenceCounter.findMany()).map((c) => [
            c.scope,
            c.value,
          ]),
        );

        const resetSummary = await resetPublicShowcase(
          prisma,
          { nodeEnv: "test", demoPassword: DEMO_PASS_2 },
          { now: FIXED_NOW },
        );
        expect(resetSummary.mode).toBe("reset-public");
        expect(resetSummary.publicTripsCreated).toBe(9);
        expect(resetSummary.publicRecordsDeleted?.trips).toBe(9);
        expect(resetSummary.publicRecordsDeleted?.bookingHolds).toBe(1);
        expect(resetSummary.publicRecordsDeleted?.inquiries).toBe(1);

        // Verify demo user restored + password updated + tokenVersion bumped.
        const demoAfterReset = await prisma.user.findUniqueOrThrow({
          where: { email: PUBLIC_DEMO_EMAIL },
        });
        expect(demoAfterReset.fullName).toBe(PUBLIC_DEMO_FULL_NAME);
        expect(demoAfterReset.tokenVersion).toBe(
          demoBeforeReset.tokenVersion + 1,
        );
        expect(
          await bcrypt.compare(DEMO_PASS_2, demoAfterReset.passwordHash ?? ""),
        ).toBe(true);

        // Verify reference_counters never decremented.
        const countersAfterReset = await prisma.referenceCounter.findMany();
        for (const [scope, prevVal] of counterSnapshotBeforeReset) {
          const current = countersAfterReset.find((c) => c.scope === scope);
          expect(current?.value ?? 0).toBeGreaterThanOrEqual(prevVal);
        }

        // Verify Private Owner Org & Owner trips were completely untouched by --reset-public.
        const privateTripsAfterReset = await prisma.trip.count({
          where: { organizationId: SHOWCASE_PRIVATE_IDS.org },
        });
        expect(privateTripsAfterReset).toBe(6);
        const ownerAfterReset = await prisma.user.findUniqueOrThrow({
          where: { id: existingOwner.id },
        });
        expect(ownerAfterReset.tokenVersion).toBe(3);

        // Verify ALL unrelated organic sentinel rows remain byte-for-byte untouched.
        const [
          orgSentinel,
          userSentinel,
          tripSentinel,
          paymentSentinel,
          receiptSentinel,
          inquirySentinel,
        ] = await Promise.all([
          prisma.organization.findUnique({ where: { id: organicOrg.id } }),
          prisma.user.findUnique({ where: { id: organicUser.id } }),
          prisma.trip.findUnique({ where: { id: organicTrip.id } }),
          prisma.payment.findUnique({ where: { id: organicPayment.id } }),
          prisma.receipt.findUnique({ where: { id: organicReceipt.id } }),
          prisma.inquiry.findUnique({ where: { id: organicInquiry.id } }),
        ]);
        expect(orgSentinel?.name).toBe("Organic Client Corp");
        expect(userSentinel?.email).toBe(organicEmail);
        expect(tripSentinel?.reference).toBe(sentinelTripRef);
        expect(paymentSentinel?.amountCents).toBe(12300);
        expect(receiptSentinel?.receiptReference).toBe(sentinelReceiptRef);
        expect(inquirySentinel?.message).toBe(
          "Organic inquiry sentinel message",
        );
      } finally {
        await prisma.mobilityPackage.update({
          where: { slug: "ramses" },
          data: { baseFareCents: originalRamses.baseFareCents },
        });
      }
    });

    it("creates a brand-new owner user with emailVerifiedAt: null so real OTP verification can be tested", async () => {
      // Remove previous private org and owner personal trips so fresh owner attaches cleanly.
      await cleanupTestEntities(
        [
          ownerEmail,
          freshOwnerEmail,
          ...PRIVATE_SYNTHETIC_EMPLOYEES.map((e) => e.email),
        ],
        [SHOWCASE_PRIVATE_IDS.org],
      );

      const config = resolveShowcaseSeedConfig({
        NODE_ENV: "test",
        DATABASE_URL: TEST_DB_URL,
        ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
        SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
        OWNER_ADMIN_EMAIL: freshOwnerEmail,
        OWNER_ADMIN_PASSWORD: OWNER_INITIAL_PASS,
        OWNER_ADMIN_FULL_NAME: "E\u0301lodie Lefèvre-Martin",
      });

      const result = await seedShowcase(prisma, config, { now: FIXED_NOW });
      expect(result.privateOwnerUserId).not.toBeNull();
      expect(result.privateTripsCreated).toBe(9);

      const createdOwner = await prisma.user.findUniqueOrThrow({
        where: { email: freshOwnerEmail },
      });
      expect(createdOwner.emailVerifiedAt).toBeNull();
      expect(createdOwner.fullName).toBe("Élodie Lefèvre-Martin");
      expect(
        await bcrypt.compare(
          OWNER_INITIAL_PASS,
          createdOwner.passwordHash ?? "",
        ),
      ).toBe(true);
    });

    it("rejects invalid OWNER_ADMIN_FULL_NAME before any database writes", async () => {
      await cleanupTestEntities(allSyntheticEmails, allOrgIds);
      const invalidConfig: ShowcaseSeedConfig = {
        mode: "seed",
        nodeEnv: "test",
        databaseUrl: TEST_DB_URL,
        demoPassword: DEMO_PASS_1,
        owner: {
          email: ownerEmail,
          password: OWNER_INITIAL_PASS,
          fullName: "Owner123",
          orgName: "Invalid Owner Name Org",
          resetPassword: false,
        },
      };

      await expect(
        seedShowcase(prisma, invalidConfig, { now: FIXED_NOW }),
      ).rejects.toThrow(/OWNER_ADMIN_FULL_NAME/);

      expect(
        await prisma.organization.findUnique({
          where: { id: SHOWCASE_PUBLIC_IDS.org },
        }),
      ).toBeNull();
      expect(
        await prisma.organization.findUnique({
          where: { id: SHOWCASE_PRIVATE_IDS.org },
        }),
      ).toBeNull();
      expect(
        await prisma.user.findUnique({ where: { email: PUBLIC_DEMO_EMAIL } }),
      ).toBeNull();
    });

    it("preflight-fails before touching public or private orgs when owner lacks passwordHash and OWNER_ADMIN_PASSWORD is missing", async () => {
      const noPassOwnerEmail = `nopass-owner.${runSuffix}@showcase-test.example`;
      const missingOwnerEmail = `missing-owner.${runSuffix}@showcase-test.example`;
      await cleanupTestEntities(
        [...allSyntheticEmails, noPassOwnerEmail, missingOwnerEmail],
        allOrgIds,
      );

      await prisma.user.create({
        data: {
          email: noPassOwnerEmail,
          fullName: "Google Only Owner",
          emailVerifiedAt: new Date("2026-07-01T10:00:00Z"),
          passwordHash: null,
        },
      });

      try {
        const existingNoPassConfig = resolveShowcaseSeedConfig({
          NODE_ENV: "test",
          DATABASE_URL: TEST_DB_URL,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          OWNER_ADMIN_EMAIL: noPassOwnerEmail,
        });

        await expect(
          seedShowcase(prisma, existingNoPassConfig, { now: FIXED_NOW }),
        ).rejects.toThrow(/OWNER_ADMIN_PASSWORD/);

        // Verify zero DB writes occurred for either org or the public demo user.
        expect(
          await prisma.organization.findUnique({
            where: { id: SHOWCASE_PUBLIC_IDS.org },
          }),
        ).toBeNull();
        expect(
          await prisma.organization.findUnique({
            where: { id: SHOWCASE_PRIVATE_IDS.org },
          }),
        ).toBeNull();
        expect(
          await prisma.user.findUnique({
            where: { email: PUBLIC_DEMO_EMAIL },
          }),
        ).toBeNull();

        const newOwnerNoPassConfig = resolveShowcaseSeedConfig({
          NODE_ENV: "test",
          DATABASE_URL: TEST_DB_URL,
          ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
          SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
          OWNER_ADMIN_EMAIL: missingOwnerEmail,
        });

        await expect(
          seedShowcase(prisma, newOwnerNoPassConfig, { now: FIXED_NOW }),
        ).rejects.toThrow(/OWNER_ADMIN_PASSWORD/);

        expect(
          await prisma.organization.findUnique({
            where: { id: SHOWCASE_PUBLIC_IDS.org },
          }),
        ).toBeNull();
        expect(
          await prisma.organization.findUnique({
            where: { id: SHOWCASE_PRIVATE_IDS.org },
          }),
        ).toBeNull();
      } finally {
        await cleanupTestEntities(
          [noPassOwnerEmail, missingOwnerEmail],
          allOrgIds,
        );
      }
    });

    it("fails fast on orphan or foreign Payment.idempotencyKey collisions and rolls back --reset-public atomically", async () => {
      await cleanupTestEntities(allSyntheticEmails, allOrgIds);

      const vehicleClass = await prisma.vehicleClass.findUniqueOrThrow({
        where: { slug: "executive-sedan" },
      });

      // 1. Orphan payment collision (missing linked trip & receipt) fails fast with descriptive error (not raw P2002).
      const orphanPayment = await prisma.payment.create({
        data: {
          tripId: null,
          bookingHoldId: null,
          idempotencyKey: "showcase:v1:public:corp-01",
          amountCents: 11000,
          currency: "USD",
          status: "failed",
          provider: "simulated",
        },
      });

      const seedConfig = resolveShowcaseSeedConfig({
        NODE_ENV: "test",
        DATABASE_URL: TEST_DB_URL,
        ALLOW_PRODUCTION_SHOWCASE_SEED: "true",
        SHOWCASE_DEMO_PASSWORD: DEMO_PASS_1,
      });

      try {
        await expect(
          seedShowcase(prisma, seedConfig, { now: FIXED_NOW }),
        ).rejects.toThrow(/orphaned.*trip and receipt/i);
      } finally {
        await prisma.payment.delete({ where: { id: orphanPayment.id } });
      }

      // 2. Seed public org cleanly, then plant a foreign payment colliding with the last public blueprint (pers-03).
      const seeded = await seedShowcase(prisma, seedConfig, { now: FIXED_NOW });
      expect(seeded.publicTripsCreated).toBe(9);

      const foreignUser = await prisma.user.create({
        data: {
          email: organicEmail,
          fullName: "Foreign Collision User",
          emailVerifiedAt: new Date("2026-07-01T10:00:00Z"),
          passwordHash: await bcrypt.hash("ForeignPass1!", 4),
        },
      });

      const foreignTripRef = `MSR-20260715-${String(Math.floor(1000 + Math.random() * 8000))}`;
      const foreignReceiptRef = `RCP-202607-${String(Math.floor(1000 + Math.random() * 8000))}`;
      const foreignTrip = await prisma.trip.create({
        data: {
          reference: foreignTripRef,
          scope: "personal",
          userId: foreignUser.id,
          service: "pointToPoint",
          timing: "scheduled",
          status: "completed",
          paymentStatus: "paid",
          pickupLocation: "Foreign Origin",
          dropoffLocation: "Foreign Destination",
          scheduledAt: new Date("2026-07-16T10:00:00Z"),
          bookedAt: new Date("2026-07-15T10:00:00Z"),
          vehicleClassId: vehicleClass.id,
          vehicleClassSlug: vehicleClass.slug,
          vehicleClassNameSnapshot: vehicleClass.nameEn,
          pricingKind: "customQuote",
          fareCents: 16000,
          currency: "USD",
          contactName: foreignUser.fullName,
          contactEmail: foreignUser.email,
          contactPhone: "+201009998877",
          passengerName: foreignUser.fullName,
        },
      });

      // Replace pers-03's payment key on the public trip with a temporary key so the foreign payment can own
      // "showcase:v1:public:pers-03" while the public org still has all 9 trips before --reset-public runs.
      const publicPers03Payment = await prisma.payment.findUniqueOrThrow({
        where: { idempotencyKey: "showcase:v1:public:pers-03" },
        select: { id: true },
      });
      await prisma.payment.update({
        where: { id: publicPers03Payment.id },
        data: { idempotencyKey: `temp-public-pers-03-${runSuffix}` },
      });

      const foreignPayment = await prisma.payment.create({
        data: {
          tripId: foreignTrip.id,
          idempotencyKey: "showcase:v1:public:pers-03",
          amountCents: 16000,
          currency: "USD",
          status: "succeeded",
          provider: "simulated",
          providerReference: `sim_${foreignTripRef}`,
          paidAt: new Date("2026-07-15T10:00:00Z"),
        },
      });
      await prisma.receipt.create({
        data: {
          tripId: foreignTrip.id,
          paymentId: foreignPayment.id,
          receiptReference: foreignReceiptRef,
          amountCents: 16000,
          currency: "USD",
          issuedAt: new Date("2026-07-15T10:00:00Z"),
          snapshotJson: { marker: "foreign-collision" },
        },
      });

      const snapshotTripsBefore = await prisma.trip.findMany({
        where: {
          OR: [
            { organizationId: SHOWCASE_PUBLIC_IDS.org },
            { userId: seeded.publicAdminUserId },
          ],
        },
        orderBy: { id: "asc" },
        select: { id: true, reference: true },
      });
      const snapshotMembersBefore = await prisma.organizationMember.count({
        where: { organizationId: SHOWCASE_PUBLIC_IDS.org },
      });
      const snapshotDemoUserBefore = await prisma.user.findUniqueOrThrow({
        where: { id: seeded.publicAdminUserId },
        select: { tokenVersion: true, passwordHash: true },
      });

      expect(snapshotTripsBefore).toHaveLength(9);
      expect(snapshotMembersBefore).toBe(5);

      // Running seedShowcase hits the foreign idempotencyKey collision and fails fast.
      await expect(
        seedShowcase(prisma, seedConfig, { now: FIXED_NOW }),
      ).rejects.toThrow(/foreign scope\/org\/user/i);

      // Running resetPublicShowcase deletes the 9 public trips inside the transaction, then hits the foreign
      // idempotencyKey collision during re-seed — the ENTIRE transaction MUST roll back so zero rows are wiped!
      await expect(
        resetPublicShowcase(
          prisma,
          { nodeEnv: "test", demoPassword: DEMO_PASS_2 },
          { now: FIXED_NOW },
        ),
      ).rejects.toThrow(/foreign scope\/org\/user/i);

      const snapshotTripsAfter = await prisma.trip.findMany({
        where: {
          OR: [
            { organizationId: SHOWCASE_PUBLIC_IDS.org },
            { userId: seeded.publicAdminUserId },
          ],
        },
        orderBy: { id: "asc" },
        select: { id: true, reference: true },
      });
      const snapshotMembersAfter = await prisma.organizationMember.count({
        where: { organizationId: SHOWCASE_PUBLIC_IDS.org },
      });
      const snapshotDemoUserAfter = await prisma.user.findUniqueOrThrow({
        where: { id: seeded.publicAdminUserId },
        select: { tokenVersion: true, passwordHash: true },
      });

      expect(snapshotTripsAfter).toEqual(snapshotTripsBefore);
      expect(snapshotMembersAfter).toBe(snapshotMembersBefore);
      expect(snapshotDemoUserAfter).toEqual(snapshotDemoUserBefore);
    });
  });
});
