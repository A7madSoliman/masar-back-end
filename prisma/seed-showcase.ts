import { PrismaPg } from "@prisma/adapter-pg";
import bcrypt from "bcrypt";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import {
  isValidPersonName,
  normalizePersonName,
  PERSON_NAME_MAX_LENGTH,
  PERSON_NAME_MIN_LENGTH,
} from "../src/utils/person-name.js";
import { incrementReferenceCounter } from "../src/utils/reference-counter.js";
import {
  formatReceiptReference,
  formatTripReference,
  formatUtcDateStamp,
  formatUtcMonthStamp,
  MAX_REFERENCE_SEQUENCE,
  receiptReferenceCounterScope,
  tripReferenceCounterScope,
} from "../src/utils/references.js";
import {
  buildShowcaseTimeline,
  buildShowcaseTrips,
  DEFAULT_OWNER_FULL_NAME,
  DEFAULT_PRIVATE_ORG_NAME,
  PRIVATE_ORG_TAX_ID,
  PRIVATE_SYNTHETIC_DOMAIN,
  PRIVATE_SYNTHETIC_EMPLOYEES,
  PUBLIC_DEMO_EMAIL,
  PUBLIC_DEMO_FULL_NAME,
  PUBLIC_DEMO_ORG_NAME,
  PUBLIC_DEMO_ORG_TAX_ID,
  PUBLIC_DEMO_PHONE,
  PUBLIC_SYNTHETIC_DOMAIN,
  PUBLIC_SYNTHETIC_EMPLOYEES,
  SHOWCASE_PRIVATE_IDS,
  SHOWCASE_PUBLIC_IDS,
  type ShowcaseTripBlueprint,
  type SyntheticEmployeeSeed,
} from "./showcase-data.js";

const DISALLOWED_PASSWORDS = new Set([
  "masardev123!",
  "password",
  "password123",
  "changeme",
  "changeme123",
]);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SHOWCASE_TX_OPTIONS = {
  maxWait: 10_000,
  timeout: 30_000,
} as const;

export interface ShowcaseOwnerConfig {
  readonly email: string;
  readonly password?: string;
  readonly fullName?: string;
  readonly orgName: string;
  readonly resetPassword: boolean;
}

export interface ShowcaseSeedConfig {
  readonly mode: "seed" | "reset-public";
  readonly nodeEnv: "development" | "test" | "production";
  readonly databaseUrl: string;
  readonly demoPassword: string;
  readonly owner?: ShowcaseOwnerConfig;
}

export interface ShowcaseSeedSummary {
  readonly mode: "seed" | "reset-public";
  readonly publicOrgId: string;
  readonly publicAdminUserId: string;
  readonly publicTripsCreated: number;
  readonly publicTripsReused: number;
  readonly privateOrgId: string | null;
  readonly privateOwnerUserId: string | null;
  readonly privateTripsCreated: number;
  readonly privateTripsReused: number;
  readonly publicRecordsDeleted?: {
    readonly receipts: number;
    readonly payments: number;
    readonly trips: number;
    readonly bookingHolds: number;
    readonly members: number;
    readonly verificationTokens: number;
    readonly inquiries: number;
  };
}

interface CatalogLookup {
  readonly classesBySlug: Map<string, { id: string; nameEn: string }>;
  readonly modelsBySlug: Map<
    string,
    { id: string; displayName: string; vehicleClassId: string }
  >;
  readonly packagesBySlug: Set<string>;
}

function validateStrongShowcasePassword(
  raw: string | undefined,
  envVarName: string,
): string {
  const password = typeof raw === "string" ? raw.trim() : "";
  const lowered = password.toLowerCase();
  if (
    password.length < 8 ||
    Buffer.byteLength(password, "utf8") > 72 ||
    !/[A-Za-z]/.test(password) ||
    !/\d/.test(password) ||
    DISALLOWED_PASSWORDS.has(lowered) ||
    lowered.startsWith("replace-with")
  ) {
    throw new Error(
      `${envVarName} is required (8-72 UTF-8 bytes with letters and numbers) and cannot use default or placeholder values`,
    );
  }
  return password;
}

function normalizeEmail(raw: string, envVarName: string): string {
  const normalized = raw.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    normalized.length > 254 ||
    !EMAIL_PATTERN.test(normalized)
  ) {
    throw new Error(`${envVarName} must be a valid email address`);
  }
  return normalized;
}

function validateOwnerFullName(
  raw: string | null | undefined,
): string | undefined {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0) {
    return undefined;
  }
  const normalized = normalizePersonName(trimmed);
  if (
    normalized.length < PERSON_NAME_MIN_LENGTH ||
    normalized.length > PERSON_NAME_MAX_LENGTH ||
    !isValidPersonName(normalized)
  ) {
    throw new Error(
      `OWNER_ADMIN_FULL_NAME must be ${PERSON_NAME_MIN_LENGTH}-${PERSON_NAME_MAX_LENGTH} characters and contain only Arabic/Latin letters, spaces, hyphens, or apostrophes`,
    );
  }
  return normalized;
}

function isPooledConnectionUrl(databaseUrl: string): boolean {
  try {
    const parsed = new URL(databaseUrl);
    return /-pooler\./i.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Resolves and strictly gates showcase bootstrap/reset configuration.
 * Never imports `src/config/env.ts` so CLI runs require only DB + showcase env vars.
 */
export function resolveShowcaseSeedConfig(
  envObj: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = [],
): ShowcaseSeedConfig {
  const mode: "seed" | "reset-public" = argv.includes("--reset-public")
    ? "reset-public"
    : "seed";

  if (envObj.ALLOW_PRODUCTION_SHOWCASE_SEED !== "true") {
    throw new Error(
      'Refusing to run showcase seed: set ALLOW_PRODUCTION_SHOWCASE_SEED="true" explicitly to opt in.',
    );
  }

  const databaseUrl = envObj.DATABASE_URL?.trim();
  if (
    !databaseUrl ||
    (!databaseUrl.startsWith("postgresql://") &&
      !databaseUrl.startsWith("postgres://"))
  ) {
    throw new Error(
      "DATABASE_URL must be a valid PostgreSQL connection string",
    );
  }

  if (
    isPooledConnectionUrl(databaseUrl) &&
    envObj.ALLOW_POOLED_DATABASE_URL?.trim() !== "true"
  ) {
    throw new Error(
      "DATABASE_URL points to a pooled (-pooler) endpoint. Use the direct non-pooled Neon URL for seeding, or set ALLOW_POOLED_DATABASE_URL=true to override.",
    );
  }

  const rawNodeEnv = envObj.NODE_ENV?.trim().toLowerCase();
  const nodeEnv: "development" | "test" | "production" =
    rawNodeEnv === "production"
      ? "production"
      : rawNodeEnv === "test"
        ? "test"
        : "development";

  const demoPassword = validateStrongShowcasePassword(
    envObj.SHOWCASE_DEMO_PASSWORD,
    "SHOWCASE_DEMO_PASSWORD",
  );

  // `--reset-public` strictly ignores OWNER_ADMIN_* env vars and never touches the private org.
  if (mode === "reset-public") {
    return { mode, nodeEnv, databaseUrl, demoPassword };
  }

  const rawOwnerEmail = envObj.OWNER_ADMIN_EMAIL?.trim();
  let owner: ShowcaseOwnerConfig | undefined;

  if (rawOwnerEmail && rawOwnerEmail.length > 0) {
    const email = normalizeEmail(rawOwnerEmail, "OWNER_ADMIN_EMAIL");
    if (
      email === PUBLIC_DEMO_EMAIL ||
      email.endsWith(`@${PUBLIC_SYNTHETIC_DOMAIN}`) ||
      email.endsWith(`@${PRIVATE_SYNTHETIC_DOMAIN}`)
    ) {
      throw new Error(
        "OWNER_ADMIN_EMAIL cannot overlap with the public demo account or synthetic showcase domains",
      );
    }

    const rawOwnerPassword = envObj.OWNER_ADMIN_PASSWORD?.trim();
    const password =
      rawOwnerPassword && rawOwnerPassword.length > 0
        ? validateStrongShowcasePassword(
            rawOwnerPassword,
            "OWNER_ADMIN_PASSWORD",
          )
        : undefined;

    const resetPassword =
      envObj.OWNER_ADMIN_RESET_PASSWORD?.trim().toLowerCase() === "true";
    if (resetPassword && !password) {
      throw new Error(
        "OWNER_ADMIN_PASSWORD is required when OWNER_ADMIN_RESET_PASSWORD=true",
      );
    }

    const fullName = validateOwnerFullName(envObj.OWNER_ADMIN_FULL_NAME);

    const rawOrgName = envObj.OWNER_ORG_NAME?.trim();
    const orgName =
      rawOrgName && rawOrgName.length > 0
        ? rawOrgName
        : DEFAULT_PRIVATE_ORG_NAME;

    owner = {
      email,
      password,
      fullName,
      orgName,
      resetPassword,
    };
  }

  return {
    mode,
    nodeEnv,
    databaseUrl,
    demoPassword,
    owner,
  };
}

function getShowcaseBcryptRounds(
  nodeEnv: ShowcaseSeedConfig["nodeEnv"],
): number {
  return nodeEnv === "test" ? 4 : 12;
}

/**
 * Read-only catalog lookup. Fails fast if canonical catalog rows are missing;
 * never mutates vehicle_classes, vehicle_models, or mobility_packages.
 */
async function loadCatalogLookup(prisma: PrismaClient): Promise<CatalogLookup> {
  const [classes, models, packages] = await Promise.all([
    prisma.vehicleClass.findMany({
      select: { id: true, slug: true, nameEn: true },
    }),
    prisma.vehicleModel.findMany({
      select: { id: true, slug: true, displayName: true, vehicleClassId: true },
    }),
    prisma.mobilityPackage.findMany({
      select: { slug: true },
    }),
  ]);

  const classesBySlug = new Map(
    classes.map((item) => [item.slug, { id: item.id, nameEn: item.nameEn }]),
  );
  const modelsBySlug = new Map(
    models.map((item) => [
      item.slug,
      {
        id: item.id,
        displayName: item.displayName,
        vehicleClassId: item.vehicleClassId,
      },
    ]),
  );
  const packagesBySlug = new Set(packages.map((item) => item.slug));

  const requiredClasses = ["executive-sedan", "luxury-sedan", "executive-suv"];
  const requiredModels = [
    "mercedes-e-class",
    "bmw-5-series",
    "mercedes-s-class",
    "bmw-7-series",
    "mercedes-v-class",
    "cadillac-escalade",
  ];
  const requiredPackages = ["pyramids", "settlement", "alexandria", "ramses"];

  const missingClasses = requiredClasses.filter((s) => !classesBySlug.has(s));
  const missingModels = requiredModels.filter((s) => !modelsBySlug.has(s));
  const missingPackages = requiredPackages.filter(
    (s) => !packagesBySlug.has(s),
  );

  if (
    missingClasses.length > 0 ||
    missingModels.length > 0 ||
    missingPackages.length > 0
  ) {
    throw new Error(
      `Fleet catalog is incomplete (missing classes: [${missingClasses.join(", ")}], models: [${missingModels.join(", ")}], packages: [${missingPackages.join(", ")}]). Run "pnpm run db:seed:catalog" first.`,
    );
  }

  return { classesBySlug, modelsBySlug, packagesBySlug };
}

async function syncReferenceCounterScope(
  tx: Prisma.TransactionClient,
  kind: "trip" | "receipt",
  date: Date,
): Promise<void> {
  if (kind === "trip") {
    const stamp = formatUtcDateStamp(date);
    const scope = tripReferenceCounterScope(date);
    const pattern = `MSR-${stamp}-%`;
    const rows = await tx.$queryRaw<Array<{ max_seq: number }>>`
      SELECT COALESCE(MAX(CAST(RIGHT("reference", 4) AS int)), 0)::int AS "max_seq"
      FROM "trips"
      WHERE "reference" LIKE ${pattern}
        AND "reference" ~ '^MSR-[0-9]{8}-[0-9]{4}$'
    `;
    const maxSeq = rows[0]?.max_seq ?? 0;
    await tx.$executeRaw`
      INSERT INTO "reference_counters" ("scope", "value", "updated_at")
      VALUES (${scope}, ${maxSeq}, NOW())
      ON CONFLICT ("scope") DO UPDATE
      SET "value" = GREATEST("reference_counters"."value", EXCLUDED."value"),
          "updated_at" = NOW()
    `;
    return;
  }

  const stamp = formatUtcMonthStamp(date);
  const scope = receiptReferenceCounterScope(date);
  const pattern = `RCP-${stamp}-%`;
  const rows = await tx.$queryRaw<Array<{ max_seq: number }>>`
    SELECT COALESCE(MAX(CAST(RIGHT("receipt_reference", 4) AS int)), 0)::int AS "max_seq"
    FROM "receipts"
    WHERE "receipt_reference" LIKE ${pattern}
      AND "receipt_reference" ~ '^RCP-[0-9]{6}-[0-9]{4}$'
  `;
  const maxSeq = rows[0]?.max_seq ?? 0;
  await tx.$executeRaw`
    INSERT INTO "reference_counters" ("scope", "value", "updated_at")
    VALUES (${scope}, ${maxSeq}, NOW())
    ON CONFLICT ("scope") DO UPDATE
    SET "value" = GREATEST("reference_counters"."value", EXCLUDED."value"),
        "updated_at" = NOW()
  `;
}

async function ensureShowcaseTrips(
  tx: Prisma.TransactionClient,
  catalog: CatalogLookup,
  blueprints: readonly ShowcaseTripBlueprint[],
): Promise<{ created: number; reused: number }> {
  let created = 0;
  let reused = 0;

  const pendingToCreate: Array<{
    item: ShowcaseTripBlueprint;
    vehicleClass: { id: string; nameEn: string };
    vehicleModel: {
      id: string;
      displayName: string;
      vehicleClassId: string;
    } | null;
  }> = [];

  for (const item of blueprints) {
    const existingPayment = await tx.payment.findUnique({
      where: { idempotencyKey: item.idempotencyKey },
      select: {
        id: true,
        tripId: true,
        trip: {
          select: {
            id: true,
            organizationId: true,
            userId: true,
            scope: true,
          },
        },
        receipt: { select: { id: true } },
      },
    });

    if (existingPayment) {
      if (!existingPayment.trip || !existingPayment.receipt) {
        const missingParts = [
          !existingPayment.trip ? "trip" : null,
          !existingPayment.receipt ? "receipt" : null,
        ]
          .filter((part): part is string => part !== null)
          .join(" and ");
        throw new Error(
          `Showcase payment idempotencyKey collision ("${item.idempotencyKey}"): existing payment ${existingPayment.id} is orphaned (missing linked ${missingParts}).`,
        );
      }

      const { trip } = existingPayment;
      if (
        trip.organizationId !== item.organizationId ||
        trip.userId !== item.userId ||
        trip.scope !== item.scope
      ) {
        throw new Error(
          `Showcase payment idempotencyKey collision ("${item.idempotencyKey}"): existing trip ${trip.id} belongs to foreign scope/org/user (found scope=${trip.scope}, org=${trip.organizationId ?? "null"}, user=${trip.userId ?? "null"}; expected scope=${item.scope}, org=${item.organizationId ?? "null"}, user=${item.userId}).`,
        );
      }

      reused += 1;
      continue;
    }

    const vehicleClass = catalog.classesBySlug.get(item.vehicleClassSlug);
    if (!vehicleClass) {
      throw new Error(
        `Missing vehicle class in catalog: ${item.vehicleClassSlug}`,
      );
    }

    const vehicleModel = item.vehicleModelSlug
      ? (catalog.modelsBySlug.get(item.vehicleModelSlug) ?? null)
      : null;
    if (item.vehicleModelSlug && !vehicleModel) {
      throw new Error(
        `Missing vehicle model in catalog: ${item.vehicleModelSlug}`,
      );
    }
    if (vehicleModel && vehicleModel.vehicleClassId !== vehicleClass.id) {
      throw new Error(
        `Vehicle model ${item.vehicleModelSlug} does not belong to class ${item.vehicleClassSlug}`,
      );
    }
    if (item.packageSlug && !catalog.packagesBySlug.has(item.packageSlug)) {
      throw new Error(
        `Missing mobility package in catalog: ${item.packageSlug}`,
      );
    }

    pendingToCreate.push({ item, vehicleClass, vehicleModel });
  }

  if (pendingToCreate.length === 0) {
    return { created: 0, reused };
  }

  // Preflight-sync all required reference_counters scopes in deterministic lock order
  // (sorted trip:* scopes first, then sorted receipt:* scopes) to avoid lock-order inversions.
  const tripScopesToSync = new Map<string, Date>();
  const receiptScopesToSync = new Map<string, Date>();
  for (const { item } of pendingToCreate) {
    const tripScope = tripReferenceCounterScope(item.bookedAt);
    if (!tripScopesToSync.has(tripScope)) {
      tripScopesToSync.set(tripScope, item.bookedAt);
    }
    const receiptScope = receiptReferenceCounterScope(item.bookedAt);
    if (!receiptScopesToSync.has(receiptScope)) {
      receiptScopesToSync.set(receiptScope, item.bookedAt);
    }
  }

  for (const scope of Array.from(tripScopesToSync.keys()).sort()) {
    await syncReferenceCounterScope(tx, "trip", tripScopesToSync.get(scope)!);
  }
  for (const scope of Array.from(receiptScopesToSync.keys()).sort()) {
    await syncReferenceCounterScope(
      tx,
      "receipt",
      receiptScopesToSync.get(scope)!,
    );
  }

  for (const { item, vehicleClass, vehicleModel } of pendingToCreate) {
    const tripSequence = await incrementReferenceCounter(
      tx,
      tripReferenceCounterScope(item.bookedAt),
    );
    if (tripSequence > MAX_REFERENCE_SEQUENCE) {
      throw new Error(
        `Trip reference sequence exhausted for ${formatUtcDateStamp(item.bookedAt)}`,
      );
    }

    const receiptSequence = await incrementReferenceCounter(
      tx,
      receiptReferenceCounterScope(item.bookedAt),
    );
    if (receiptSequence > MAX_REFERENCE_SEQUENCE) {
      throw new Error(
        `Receipt reference sequence exhausted for ${formatUtcMonthStamp(item.bookedAt)}`,
      );
    }

    const tripReference = formatTripReference(item.bookedAt, tripSequence);
    const receiptReference = formatReceiptReference(
      item.bookedAt,
      receiptSequence,
    );

    const trip = await tx.trip.create({
      data: {
        reference: tripReference,
        scope: item.scope,
        bookingHoldId: null,
        userId: item.userId,
        organizationId: item.organizationId,
        requesterMemberId: item.requesterMemberId,
        requesterNameSnapshot: item.requesterNameSnapshot,
        service: item.service,
        timing: item.timing,
        status: item.status,
        paymentStatus: "paid",
        pickupLocation: item.pickupLocation,
        dropoffLocation: item.dropoffLocation,
        hours: item.hours,
        scheduledAt: item.scheduledAt,
        bookedAt: item.bookedAt,
        vehicleClassId: vehicleClass.id,
        vehicleModelId: vehicleModel?.id ?? null,
        vehicleClassSlug: item.vehicleClassSlug,
        vehicleClassNameSnapshot: vehicleClass.nameEn,
        vehicleModelSnapshot: vehicleModel?.displayName ?? null,
        pricingKind: item.pricingKind,
        packageId: item.packageSlug,
        fareCents: item.fareCents,
        currency: "USD",
        contactName: item.contactName,
        contactEmail: item.contactEmail,
        contactPhone: item.contactPhone,
        passengerName: item.passengerName,
        passengerPhone: null,
        isAirportPickup: item.isAirportPickup,
        flightNumber: item.flightNumber,
      },
      select: { id: true },
    });

    const payment = await tx.payment.create({
      data: {
        tripId: trip.id,
        bookingHoldId: null,
        idempotencyKey: item.idempotencyKey,
        amountCents: item.fareCents,
        currency: "USD",
        status: "succeeded",
        provider: "simulated",
        providerReference: `sim_${tripReference}`,
        paidAt: item.bookedAt,
      },
      select: { id: true, providerReference: true },
    });

    await tx.receipt.create({
      data: {
        tripId: trip.id,
        paymentId: payment.id,
        receiptReference,
        amountCents: item.fareCents,
        currency: "USD",
        issuedAt: item.bookedAt,
        snapshotJson: {
          tripReference,
          receiptReference,
          scope: item.scope,
          organizationName: item.organizationName,
          requesterName: item.requesterNameSnapshot,
          passengerName: item.passengerName,
          contactName: item.contactName,
          contactEmail: item.contactEmail,
          contactPhone: item.contactPhone,
          pickupLocation: item.pickupLocation,
          dropoffLocation: item.dropoffLocation,
          hours: item.hours,
          service: item.service,
          timing: item.timing,
          scheduledAt: item.scheduledAt.toISOString(),
          bookedAt: item.bookedAt.toISOString(),
          vehicleClass: vehicleClass.nameEn,
          vehicleClassSlug: item.vehicleClassSlug,
          vehicleModel: vehicleModel?.displayName ?? null,
          pricingKind: item.pricingKind,
          packageId: item.packageSlug,
          amountCents: item.fareCents,
          currency: "USD",
          paymentStatus: "paid",
          provider: "simulated",
          providerReference: payment.providerReference,
          cardBrand: item.cardBrand,
          cardLast4: item.cardLast4,
        },
      },
    });

    created += 1;
  }

  return { created, reused };
}

async function upsertSyntheticEmployees(
  tx: Prisma.TransactionClient,
  orgId: string,
  adminUserId: string,
  employees: readonly SyntheticEmployeeSeed[],
  joinedBaseline: Date,
  now: Date,
): Promise<Map<string, { userId: string; memberId: string }>> {
  const activeByEmail = new Map<string, { userId: string; memberId: string }>();

  for (const [index, employee] of employees.entries()) {
    let resolvedUserId: string | null = null;
    const invitedAt = new Date(
      joinedBaseline.getTime() + (index + 1) * 24 * 60 * 60 * 1000,
    );
    const joinedAt =
      employee.status === "pending"
        ? null
        : new Date(invitedAt.getTime() + 2 * 60 * 60 * 1000);

    if (employee.userId !== null) {
      // Synthetic showcase employees intentionally have passwordHash: null so they cannot log in.
      const user = await tx.user.upsert({
        where: { email: employee.email },
        update: {
          fullName: employee.fullName,
          phone: employee.phone,
          emailVerifiedAt: joinedAt ?? now,
          passwordHash: null,
        },
        create: {
          id: employee.userId,
          email: employee.email,
          fullName: employee.fullName,
          phone: employee.phone,
          emailVerifiedAt: joinedAt ?? now,
          passwordHash: null,
          tokenVersion: 0,
        },
        select: { id: true },
      });
      resolvedUserId = user.id;
    }

    const member = await tx.organizationMember.upsert({
      where: {
        organizationId_invitedEmail: {
          organizationId: orgId,
          invitedEmail: employee.email,
        },
      },
      update: {
        userId: resolvedUserId,
        displayName: employee.fullName,
        role: employee.role,
        status: employee.status,
        invitedByUserId: adminUserId,
        invitedAt,
        joinedAt,
      },
      create: {
        id: employee.memberId,
        organizationId: orgId,
        userId: resolvedUserId,
        invitedEmail: employee.email,
        displayName: employee.fullName,
        role: employee.role,
        status: employee.status,
        invitedByUserId: adminUserId,
        invitedAt,
        joinedAt,
      },
      select: { id: true },
    });

    if (resolvedUserId) {
      activeByEmail.set(employee.email, {
        userId: resolvedUserId,
        memberId: member.id,
      });
    }
  }

  return activeByEmail;
}

async function seedPublicShowcaseOrg(
  tx: Prisma.TransactionClient,
  catalog: CatalogLookup,
  demoPasswordHash: string,
  now: Date,
  incrementAdminTokenVersion: boolean,
): Promise<{
  orgId: string;
  adminUserId: string;
  tripsCreated: number;
  tripsReused: number;
}> {
  const timeline = buildShowcaseTimeline(now);

  const org = await tx.organization.upsert({
    where: { id: SHOWCASE_PUBLIC_IDS.org },
    update: {
      name: PUBLIC_DEMO_ORG_NAME,
      taxId: PUBLIC_DEMO_ORG_TAX_ID,
    },
    create: {
      id: SHOWCASE_PUBLIC_IDS.org,
      name: PUBLIC_DEMO_ORG_NAME,
      taxId: PUBLIC_DEMO_ORG_TAX_ID,
    },
    select: { id: true },
  });

  const adminUser = await tx.user.upsert({
    where: { email: PUBLIC_DEMO_EMAIL },
    update: {
      fullName: PUBLIC_DEMO_FULL_NAME,
      phone: PUBLIC_DEMO_PHONE,
      emailVerifiedAt: timeline.joinedBaseline,
      passwordHash: demoPasswordHash,
      ...(incrementAdminTokenVersion ? { tokenVersion: { increment: 1 } } : {}),
    },
    create: {
      id: SHOWCASE_PUBLIC_IDS.adminUser,
      email: PUBLIC_DEMO_EMAIL,
      fullName: PUBLIC_DEMO_FULL_NAME,
      phone: PUBLIC_DEMO_PHONE,
      emailVerifiedAt: timeline.joinedBaseline,
      passwordHash: demoPasswordHash,
      tokenVersion: 0,
    },
    select: { id: true },
  });

  const adminMember = await tx.organizationMember.upsert({
    where: {
      organizationId_invitedEmail: {
        organizationId: org.id,
        invitedEmail: PUBLIC_DEMO_EMAIL,
      },
    },
    update: {
      userId: adminUser.id,
      displayName: PUBLIC_DEMO_FULL_NAME,
      role: "admin",
      status: "active",
      invitedByUserId: null,
      invitedAt: null,
      joinedAt: timeline.joinedBaseline,
    },
    create: {
      id: SHOWCASE_PUBLIC_IDS.memberAdmin,
      organizationId: org.id,
      userId: adminUser.id,
      invitedEmail: PUBLIC_DEMO_EMAIL,
      displayName: PUBLIC_DEMO_FULL_NAME,
      role: "admin",
      status: "active",
      invitedByUserId: null,
      invitedAt: null,
      joinedAt: timeline.joinedBaseline,
    },
    select: { id: true },
  });

  const employeesByEmail = await upsertSyntheticEmployees(
    tx,
    org.id,
    adminUser.id,
    PUBLIC_SYNTHETIC_EMPLOYEES,
    timeline.joinedBaseline,
    now,
  );

  const emp1Seed = PUBLIC_SYNTHETIC_EMPLOYEES[0]!;
  const emp2Seed = PUBLIC_SYNTHETIC_EMPLOYEES[1]!;
  const emp1Resolved = employeesByEmail.get(emp1Seed.email)!;
  const emp2Resolved = employeesByEmail.get(emp2Seed.email)!;

  const trips = buildShowcaseTrips({
    namespace: "public",
    now,
    orgId: org.id,
    orgName: PUBLIC_DEMO_ORG_NAME,
    adminUserId: adminUser.id,
    adminMemberId: adminMember.id,
    adminName: PUBLIC_DEMO_FULL_NAME,
    adminEmail: PUBLIC_DEMO_EMAIL,
    adminPhone: PUBLIC_DEMO_PHONE,
    emp1: {
      userId: emp1Resolved.userId,
      memberId: emp1Resolved.memberId,
      name: emp1Seed.fullName,
      email: emp1Seed.email,
      phone: emp1Seed.phone ?? "+201001112202",
    },
    emp2: {
      userId: emp2Resolved.userId,
      memberId: emp2Resolved.memberId,
      name: emp2Seed.fullName,
      email: emp2Seed.email,
      phone: emp2Seed.phone ?? "+201001112203",
    },
  });

  const tripStats = await ensureShowcaseTrips(tx, catalog, trips);
  return {
    orgId: org.id,
    adminUserId: adminUser.id,
    tripsCreated: tripStats.created,
    tripsReused: tripStats.reused,
  };
}

/**
 * Preflight-validates owner state before any DB writes occur in bootstrap mode
 * so invalid owner configurations fail fast without touching public or private orgs.
 */
async function preflightValidateOwner(
  prisma: PrismaClient,
  ownerConfig: ShowcaseOwnerConfig,
): Promise<{ needsPasswordHash: boolean }> {
  const email = ownerConfig.email.trim().toLowerCase();
  if (
    email === PUBLIC_DEMO_EMAIL ||
    email.endsWith(`@${PUBLIC_SYNTHETIC_DOMAIN}`) ||
    email.endsWith(`@${PRIVATE_SYNTHETIC_DOMAIN}`)
  ) {
    throw new Error(
      "OWNER_ADMIN_EMAIL cannot overlap with the public demo account or synthetic showcase domains",
    );
  }

  if (ownerConfig.resetPassword && !ownerConfig.password) {
    throw new Error(
      "OWNER_ADMIN_PASSWORD is required when OWNER_ADMIN_RESET_PASSWORD=true",
    );
  }

  const existingOwner = await prisma.user.findUnique({
    where: { email: ownerConfig.email },
    select: {
      id: true,
      passwordHash: true,
    },
  });

  if (existingOwner) {
    const needsPasswordHash =
      ownerConfig.resetPassword || existingOwner.passwordHash === null;
    if (needsPasswordHash && !ownerConfig.password) {
      throw new Error(
        "OWNER_ADMIN_PASSWORD is required because the existing owner user has no passwordHash or OWNER_ADMIN_RESET_PASSWORD=true",
      );
    }
    return { needsPasswordHash };
  }

  if (!ownerConfig.password) {
    throw new Error(
      "OWNER_ADMIN_PASSWORD is required when creating a new owner admin user",
    );
  }

  return { needsPasswordHash: true };
}

async function seedPrivateOwnerOrg(
  tx: Prisma.TransactionClient,
  catalog: CatalogLookup,
  ownerConfig: ShowcaseOwnerConfig,
  precomputedOwnerPasswordHash: string | null,
  bcryptRounds: number,
  now: Date,
): Promise<{
  orgId: string;
  ownerUserId: string;
  tripsCreated: number;
  tripsReused: number;
}> {
  const timeline = buildShowcaseTimeline(now);

  const org = await tx.organization.upsert({
    where: { id: SHOWCASE_PRIVATE_IDS.org },
    update: {
      name: ownerConfig.orgName,
      taxId: PRIVATE_ORG_TAX_ID,
    },
    create: {
      id: SHOWCASE_PRIVATE_IDS.org,
      name: ownerConfig.orgName,
      taxId: PRIVATE_ORG_TAX_ID,
    },
    select: { id: true, name: true },
  });

  const existingOwner = await tx.user.findUnique({
    where: { email: ownerConfig.email },
    select: {
      id: true,
      fullName: true,
      phone: true,
      passwordHash: true,
    },
  });

  let ownerUser: { id: string; fullName: string; phone: string | null };

  if (existingOwner) {
    const shouldSetPassword =
      ownerConfig.resetPassword || existingOwner.passwordHash === null;
    const updateData: Prisma.UserUpdateInput = {};

    if (ownerConfig.fullName) {
      updateData.fullName = ownerConfig.fullName;
    }

    if (shouldSetPassword) {
      if (!ownerConfig.password) {
        throw new Error(
          "OWNER_ADMIN_PASSWORD is required because the existing owner user has no passwordHash or OWNER_ADMIN_RESET_PASSWORD=true",
        );
      }
      updateData.passwordHash =
        precomputedOwnerPasswordHash ??
        (await bcrypt.hash(ownerConfig.password, bcryptRounds));
      if (existingOwner.passwordHash !== null) {
        updateData.tokenVersion = { increment: 1 };
      }
    }

    ownerUser =
      Object.keys(updateData).length > 0
        ? await tx.user.update({
            where: { id: existingOwner.id },
            data: updateData,
            select: { id: true, fullName: true, phone: true },
          })
        : {
            id: existingOwner.id,
            fullName: existingOwner.fullName,
            phone: existingOwner.phone,
          };
  } else {
    if (!ownerConfig.password) {
      throw new Error(
        "OWNER_ADMIN_PASSWORD is required when creating a new owner admin user",
      );
    }
    const ownerPasswordHash =
      precomputedOwnerPasswordHash ??
      (await bcrypt.hash(ownerConfig.password, bcryptRounds));
    // New owner user starts with emailVerifiedAt: null so real OTP verification can be tested.
    ownerUser = await tx.user.create({
      data: {
        email: ownerConfig.email,
        fullName: ownerConfig.fullName ?? DEFAULT_OWNER_FULL_NAME,
        phone: null,
        emailVerifiedAt: null,
        passwordHash: ownerPasswordHash,
        tokenVersion: 0,
      },
      select: { id: true, fullName: true, phone: true },
    });
  }

  const existingMembership = await tx.organizationMember.findUnique({
    where: {
      organizationId_invitedEmail: {
        organizationId: org.id,
        invitedEmail: ownerConfig.email,
      },
    },
    select: { id: true, joinedAt: true },
  });

  const ownerMember = await tx.organizationMember.upsert({
    where: {
      organizationId_invitedEmail: {
        organizationId: org.id,
        invitedEmail: ownerConfig.email,
      },
    },
    update: {
      userId: ownerUser.id,
      displayName: ownerUser.fullName,
      role: "admin",
      status: "active",
      joinedAt: existingMembership?.joinedAt ?? timeline.joinedBaseline,
    },
    create: {
      id: SHOWCASE_PRIVATE_IDS.memberAdmin,
      organizationId: org.id,
      userId: ownerUser.id,
      invitedEmail: ownerConfig.email,
      displayName: ownerUser.fullName,
      role: "admin",
      status: "active",
      invitedByUserId: null,
      invitedAt: null,
      joinedAt: timeline.joinedBaseline,
    },
    select: { id: true },
  });

  const employeesByEmail = await upsertSyntheticEmployees(
    tx,
    org.id,
    ownerUser.id,
    PRIVATE_SYNTHETIC_EMPLOYEES,
    timeline.joinedBaseline,
    now,
  );

  const emp1Seed = PRIVATE_SYNTHETIC_EMPLOYEES[0]!;
  const emp2Seed = PRIVATE_SYNTHETIC_EMPLOYEES[1]!;
  const emp1Resolved = employeesByEmail.get(emp1Seed.email)!;
  const emp2Resolved = employeesByEmail.get(emp2Seed.email)!;

  const trips = buildShowcaseTrips({
    namespace: "private",
    now,
    orgId: org.id,
    orgName: org.name,
    adminUserId: ownerUser.id,
    adminMemberId: ownerMember.id,
    adminName: ownerUser.fullName,
    adminEmail: ownerConfig.email,
    adminPhone: ownerUser.phone ?? "+201002223301",
    emp1: {
      userId: emp1Resolved.userId,
      memberId: emp1Resolved.memberId,
      name: emp1Seed.fullName,
      email: emp1Seed.email,
      phone: emp1Seed.phone ?? "+201002223302",
    },
    emp2: {
      userId: emp2Resolved.userId,
      memberId: emp2Resolved.memberId,
      name: emp2Seed.fullName,
      email: emp2Seed.email,
      phone: emp2Seed.phone ?? "+201002223303",
    },
  });

  const tripStats = await ensureShowcaseTrips(tx, catalog, trips);
  return {
    orgId: org.id,
    ownerUserId: ownerUser.id,
    tripsCreated: tripStats.created,
    tripsReused: tripStats.reused,
  };
}

/**
 * Atomically resets ONLY rows scoped to the public showcase org or public showcase users
 * and re-seeds the public showcase org in a single transaction, preserving private owner
 * rows, organic users/data, and monotonic reference_counters.
 */
export async function resetPublicShowcase(
  prisma: PrismaClient,
  config: Pick<ShowcaseSeedConfig, "nodeEnv" | "demoPassword">,
  options: { now?: Date } = {},
): Promise<ShowcaseSeedSummary> {
  const now = options.now ?? new Date();
  const catalog = await loadCatalogLookup(prisma);
  const demoPasswordHash = await bcrypt.hash(
    config.demoPassword,
    getShowcaseBcryptRounds(config.nodeEnv),
  );

  const syntheticPublicEmails = PUBLIC_SYNTHETIC_EMPLOYEES.map((e) => e.email);
  const syntheticPublicIds = PUBLIC_SYNTHETIC_EMPLOYEES.map(
    (e) => e.userId,
  ).filter((id): id is string => id !== null);

  const { deleted, publicResult } = await prisma.$transaction(async (tx) => {
    const publicUsers = await tx.user.findMany({
      where: {
        OR: [
          {
            id: { in: [SHOWCASE_PUBLIC_IDS.adminUser, ...syntheticPublicIds] },
          },
          { email: { in: [PUBLIC_DEMO_EMAIL, ...syntheticPublicEmails] } },
        ],
      },
      select: { id: true },
    });
    const publicUserIds = publicUsers.map((u) => u.id);

    const scopedTrips = await tx.trip.findMany({
      where: {
        OR: [
          { organizationId: SHOWCASE_PUBLIC_IDS.org },
          ...(publicUserIds.length > 0
            ? [{ userId: { in: publicUserIds } }]
            : []),
        ],
      },
      select: { id: true },
    });
    const scopedTripIds = scopedTrips.map((row) => row.id);

    const scopedHolds = await tx.bookingHold.findMany({
      where: {
        OR: [
          { organizationId: SHOWCASE_PUBLIC_IDS.org },
          ...(publicUserIds.length > 0
            ? [{ userId: { in: publicUserIds } }]
            : []),
        ],
      },
      select: { id: true },
    });
    const scopedHoldIds = scopedHolds.map((row) => row.id);

    const receipts =
      scopedTripIds.length > 0
        ? (
            await tx.receipt.deleteMany({
              where: { tripId: { in: scopedTripIds } },
            })
          ).count
        : 0;

    const paymentFilters: Prisma.PaymentWhereInput[] = [];
    if (scopedTripIds.length > 0) {
      paymentFilters.push({ tripId: { in: scopedTripIds } });
    }
    if (scopedHoldIds.length > 0) {
      paymentFilters.push({ bookingHoldId: { in: scopedHoldIds } });
    }
    const payments =
      paymentFilters.length > 0
        ? (await tx.payment.deleteMany({ where: { OR: paymentFilters } })).count
        : 0;

    const trips =
      scopedTripIds.length > 0
        ? (await tx.trip.deleteMany({ where: { id: { in: scopedTripIds } } }))
            .count
        : 0;

    const bookingHolds =
      scopedHoldIds.length > 0
        ? (
            await tx.bookingHold.deleteMany({
              where: { id: { in: scopedHoldIds } },
            })
          ).count
        : 0;

    const tokenFilters: Prisma.VerificationTokenWhereInput[] = [
      { organizationMember: { organizationId: SHOWCASE_PUBLIC_IDS.org } },
      { email: PUBLIC_DEMO_EMAIL },
    ];
    if (publicUserIds.length > 0) {
      tokenFilters.push({ userId: { in: publicUserIds } });
    }
    const verificationTokens = (
      await tx.verificationToken.deleteMany({ where: { OR: tokenFilters } })
    ).count;

    const members = (
      await tx.organizationMember.deleteMany({
        where: { organizationId: SHOWCASE_PUBLIC_IDS.org },
      })
    ).count;

    const inquiryFilters: Prisma.InquiryWhereInput[] = [
      { email: PUBLIC_DEMO_EMAIL },
    ];
    if (publicUserIds.length > 0) {
      inquiryFilters.push({ userId: { in: publicUserIds } });
    }
    const inquiries = (
      await tx.inquiry.deleteMany({ where: { OR: inquiryFilters } })
    ).count;

    const seededPublic = await seedPublicShowcaseOrg(
      tx,
      catalog,
      demoPasswordHash,
      now,
      true,
    );

    return {
      deleted: {
        receipts,
        payments,
        trips,
        bookingHolds,
        members,
        verificationTokens,
        inquiries,
      },
      publicResult: seededPublic,
    };
  }, SHOWCASE_TX_OPTIONS);

  return {
    mode: "reset-public",
    publicOrgId: publicResult.orgId,
    publicAdminUserId: publicResult.adminUserId,
    publicTripsCreated: publicResult.tripsCreated,
    publicTripsReused: publicResult.tripsReused,
    privateOrgId: null,
    privateOwnerUserId: null,
    privateTripsCreated: 0,
    privateTripsReused: 0,
    publicRecordsDeleted: deleted,
  };
}

export async function seedShowcase(
  prisma: PrismaClient,
  config: ShowcaseSeedConfig,
  options: { now?: Date } = {},
): Promise<ShowcaseSeedSummary> {
  if (config.mode === "reset-public") {
    return resetPublicShowcase(prisma, config, options);
  }

  if (config.owner) {
    validateOwnerFullName(config.owner.fullName);
  }

  const now = options.now ?? new Date();
  const catalog = await loadCatalogLookup(prisma);
  const ownerPlan = config.owner
    ? await preflightValidateOwner(prisma, config.owner)
    : null;

  const bcryptRounds = getShowcaseBcryptRounds(config.nodeEnv);
  const demoPasswordHash = await bcrypt.hash(config.demoPassword, bcryptRounds);
  const ownerPasswordHash =
    config.owner && ownerPlan?.needsPasswordHash && config.owner.password
      ? await bcrypt.hash(config.owner.password, bcryptRounds)
      : null;

  const publicResult = await prisma.$transaction(
    (tx) => seedPublicShowcaseOrg(tx, catalog, demoPasswordHash, now, false),
    SHOWCASE_TX_OPTIONS,
  );

  let privateOrgId: string | null = null;
  let privateOwnerUserId: string | null = null;
  let privateTripsCreated = 0;
  let privateTripsReused = 0;

  if (config.owner) {
    const ownerConfig = config.owner;
    const privateResult = await prisma.$transaction(
      (tx) =>
        seedPrivateOwnerOrg(
          tx,
          catalog,
          ownerConfig,
          ownerPasswordHash,
          bcryptRounds,
          now,
        ),
      SHOWCASE_TX_OPTIONS,
    );
    privateOrgId = privateResult.orgId;
    privateOwnerUserId = privateResult.ownerUserId;
    privateTripsCreated = privateResult.tripsCreated;
    privateTripsReused = privateResult.tripsReused;
  }

  return {
    mode: "seed",
    publicOrgId: publicResult.orgId,
    publicAdminUserId: publicResult.adminUserId,
    publicTripsCreated: publicResult.tripsCreated,
    publicTripsReused: publicResult.tripsReused,
    privateOrgId,
    privateOwnerUserId,
    privateTripsCreated,
    privateTripsReused,
  };
}

function isDirectEntrypoint(): boolean {
  const invokedPath = process.argv[1];
  if (!invokedPath) {
    return false;
  }
  const currentFile = path.resolve(fileURLToPath(import.meta.url));
  const targetFile = path.resolve(invokedPath);
  return process.platform === "win32"
    ? currentFile.toLowerCase() === targetFile.toLowerCase()
    : currentFile === targetFile;
}

async function runSeedShowcaseCli(): Promise<void> {
  dotenv.config({ quiet: true });
  const config = resolveShowcaseSeedConfig(process.env, process.argv.slice(2));
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    const summary = await seedShowcase(prisma, config);
    console.log(
      `MASAR showcase ${summary.mode} complete (public trips: +${summary.publicTripsCreated} created / ${summary.publicTripsReused} reused; private org: ${summary.privateOrgId ? `+${summary.privateTripsCreated} created / ${summary.privateTripsReused} reused` : "skipped"}).`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

if (isDirectEntrypoint()) {
  runSeedShowcaseCli().catch((error) => {
    console.error("Showcase seed failed:", error);
    process.exitCode = 1;
  });
}
