import { PrismaPg } from "@prisma/adapter-pg";
import bcrypt from "bcrypt";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import {
  parseReceiptReferenceSequence,
  parseTripReferenceSequence,
} from "../src/utils/references.js";
import type {
  BookingService,
  BookingTiming,
  CorporateRole,
  MemberStatus,
  PricingKind,
  TripLifecycleStatus,
  TripScope,
} from "../src/generated/prisma/enums.js";

const DISALLOWED_SEED_PASSWORDS = new Set([
  "masardev123!",
  "password",
  "password123",
  "changeme",
  "changeme123",
]);

export interface SeedConfig {
  databaseUrl: string;
  devPassword: string;
}

export function resolveSeedConfig(
  envObj: NodeJS.ProcessEnv = process.env,
): SeedConfig {
  const nodeEnv = envObj.NODE_ENV?.trim().toLowerCase();
  if (nodeEnv === "production") {
    throw new Error(
      "Refusing to run development seed script when NODE_ENV is production",
    );
  }

  const rawPassword = envObj.SEED_DEV_PASSWORD;
  const devPassword = typeof rawPassword === "string" ? rawPassword.trim() : "";
  const loweredPassword = devPassword.toLowerCase();

  if (
    devPassword.length < 8 ||
    Buffer.byteLength(devPassword, "utf8") > 72 ||
    !/[A-Za-z]/.test(devPassword) ||
    !/\d/.test(devPassword) ||
    DISALLOWED_SEED_PASSWORDS.has(loweredPassword) ||
    loweredPassword.startsWith("replace-with")
  ) {
    throw new Error(
      "SEED_DEV_PASSWORD is required (8-72 UTF-8 bytes with letters and numbers) and cannot use default or placeholder values",
    );
  }

  const databaseUrl = envObj.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run prisma/seed.ts");
  }

  return { databaseUrl, devPassword };
}

const VERIFIED_AT = new Date("2026-11-01T09:00:00Z");

const IDS = {
  orgNukhba: "10000000-0000-4000-8000-000000000001",
  userLayla: "20000000-0000-4000-8000-000000000001",
  userHana: "20000000-0000-4000-8000-000000000002",
  userOmar: "20000000-0000-4000-8000-000000000003",
  userKarim: "20000000-0000-4000-8000-000000000004",
  userRami: "20000000-0000-4000-8000-000000000005",
  userTarek: "20000000-0000-4000-8000-000000000006",
  memberLayla: "30000000-0000-4000-8000-000000000001",
  memberHana: "30000000-0000-4000-8000-000000000002",
  memberOmar: "30000000-0000-4000-8000-000000000003",
  memberKarim: "30000000-0000-4000-8000-000000000004",
  memberSalma: "30000000-0000-4000-8000-000000000005",
  memberRami: "30000000-0000-4000-8000-000000000006",
} as const;

interface SeedTripInput {
  reference: string;
  receiptReference: string;
  idempotencyKey: string;
  scope: TripScope;
  userId: string;
  organizationId: string | null;
  requesterMemberId: string | null;
  requesterNameSnapshot: string | null;
  service: BookingService;
  timing: BookingTiming;
  status: TripLifecycleStatus;
  pickupLocation: string;
  dropoffLocation: string | null;
  hours: number | null;
  scheduledAt: string;
  bookedAt: string;
  vehicleClassSlug: string;
  vehicleClassNameSnapshot: string;
  vehicleModelSnapshot: string | null;
  pricingKind: PricingKind;
  fareCents: number;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  passengerName: string;
  isAirportPickup: boolean;
  flightNumber: string | null;
}

async function main(prisma: PrismaClient, devPassword: string): Promise<void> {
  const passwordHash = await bcrypt.hash(devPassword, 10);

  // 1. Vehicle classes
  const classData = [
    {
      slug: "executive-sedan",
      nameEn: "Executive Sedan",
      nameAr: "سيدان تنفيذية",
      nameFr: "Berline exécutive",
      maxPassengers: 3,
      maxLuggage: 2,
      baseFareCents: 8500,
      hourlyRateCents: 4500,
      currency: "USD",
      isActive: true,
      sortOrder: 1,
    },
    {
      slug: "luxury-sedan",
      nameEn: "Luxury Sedan",
      nameAr: "سيدان فاخرة",
      nameFr: "Berline de luxe",
      maxPassengers: 3,
      maxLuggage: 3,
      baseFareCents: 14500,
      hourlyRateCents: 7500,
      currency: "USD",
      isActive: true,
      sortOrder: 2,
    },
    {
      slug: "executive-suv",
      nameEn: "Executive SUV",
      nameAr: "دفع رباعي تنفيذية",
      nameFr: "SUV exécutif",
      maxPassengers: 6,
      maxLuggage: 5,
      baseFareCents: 16500,
      hourlyRateCents: 8500,
      currency: "USD",
      isActive: true,
      sortOrder: 3,
    },
  ];

  const classIdBySlug = new Map<string, string>();
  for (const item of classData) {
    const record = await prisma.vehicleClass.upsert({
      where: { slug: item.slug },
      update: item,
      create: item,
    });
    classIdBySlug.set(record.slug, record.id);
  }

  // 2. Vehicle models (scheduled-only eligibility)
  const modelData = [
    {
      classSlug: "executive-sedan",
      slug: "mercedes-e-class",
      displayName: "Mercedes-Benz E-Class",
      priceDeltaCents: 1500,
    },
    {
      classSlug: "executive-sedan",
      slug: "bmw-5-series",
      displayName: "BMW 5 Series",
      priceDeltaCents: 1000,
    },
    {
      classSlug: "luxury-sedan",
      slug: "mercedes-s-class",
      displayName: "Mercedes-Benz S-Class",
      priceDeltaCents: 2500,
    },
    {
      classSlug: "luxury-sedan",
      slug: "bmw-7-series",
      displayName: "BMW 7 Series",
      priceDeltaCents: 2000,
    },
    {
      classSlug: "executive-suv",
      slug: "mercedes-v-class",
      displayName: "Mercedes-Benz V-Class",
      priceDeltaCents: 2000,
    },
    {
      classSlug: "executive-suv",
      slug: "cadillac-escalade",
      displayName: "Cadillac Escalade",
      priceDeltaCents: 3000,
    },
  ];

  const modelIdByClassAndName = new Map<string, string>();
  for (const model of modelData) {
    const vehicleClassId = classIdBySlug.get(model.classSlug);
    if (!vehicleClassId) {
      throw new Error(`Missing vehicle class for slug ${model.classSlug}`);
    }
    const record = await prisma.vehicleModel.upsert({
      where: { slug: model.slug },
      update: {
        vehicleClassId,
        displayName: model.displayName,
        priceDeltaCents: model.priceDeltaCents,
        isAvailable: true,
      },
      create: {
        vehicleClassId,
        slug: model.slug,
        displayName: model.displayName,
        priceDeltaCents: model.priceDeltaCents,
        isAvailable: true,
      },
    });
    modelIdByClassAndName.set(
      `${model.classSlug}::${model.displayName}`,
      record.id,
    );
  }

  // 3. Corporate organization (Nukhba Executive Group)
  const org = await prisma.organization.upsert({
    where: { id: IDS.orgNukhba },
    update: {
      name: "Nukhba Executive Group",
      taxId: "123-456-789",
    },
    create: {
      id: IDS.orgNukhba,
      name: "Nukhba Executive Group",
      taxId: "123-456-789",
    },
  });

  // 4. Users (Single Identity accounts)
  const usersData = [
    {
      id: IDS.userLayla,
      email: "layla.mansour@nukhba.example",
      fullName: "Layla Mansour",
      phone: "+201001112201",
    },
    {
      id: IDS.userHana,
      email: "hana.youssef@nukhba.example",
      fullName: "Hana Youssef",
      phone: "+201001112202",
    },
    {
      id: IDS.userOmar,
      email: "omar.farouk@nukhba.example",
      fullName: "Omar Farouk",
      phone: "+201001112203",
    },
    {
      id: IDS.userKarim,
      email: "karim.haddad@nukhba.example",
      fullName: "Karim Haddad",
      phone: "+201001112204",
    },
    {
      id: IDS.userRami,
      email: "rami.nabil@nukhba.example",
      fullName: "Rami Nabil",
      phone: "+201001112205",
    },
    {
      id: IDS.userTarek,
      email: "tarek.elmasry@example.com",
      fullName: "Tarek El-Masry",
      phone: "+201005551234",
    },
  ];

  for (const user of usersData) {
    await prisma.user.upsert({
      where: { email: user.email },
      update: {
        fullName: user.fullName,
        phone: user.phone,
        emailVerifiedAt: VERIFIED_AT,
        passwordHash,
      },
      create: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        emailVerifiedAt: VERIFIED_AT,
        passwordHash,
        tokenVersion: 0,
      },
    });
  }

  // 5. Organization memberships (active, pending with nullable userId, disabled)
  const membersData: Array<{
    id: string;
    userId: string | null;
    invitedEmail: string;
    displayName: string;
    role: CorporateRole;
    status: MemberStatus;
    invitedByUserId: string | null;
    invitedAt: Date | null;
    joinedAt: Date | null;
  }> = [
    {
      id: IDS.memberLayla,
      userId: IDS.userLayla,
      invitedEmail: "layla.mansour@nukhba.example",
      displayName: "Layla Mansour",
      role: "admin",
      status: "active",
      invitedByUserId: null,
      invitedAt: null,
      joinedAt: VERIFIED_AT,
    },
    {
      id: IDS.memberHana,
      userId: IDS.userHana,
      invitedEmail: "hana.youssef@nukhba.example",
      displayName: "Hana Youssef",
      role: "admin",
      status: "active",
      invitedByUserId: IDS.userLayla,
      invitedAt: new Date("2026-11-02T09:00:00Z"),
      joinedAt: new Date("2026-11-02T10:30:00Z"),
    },
    {
      id: IDS.memberOmar,
      userId: IDS.userOmar,
      invitedEmail: "omar.farouk@nukhba.example",
      displayName: "Omar Farouk",
      role: "employee",
      status: "active",
      invitedByUserId: IDS.userLayla,
      invitedAt: new Date("2026-11-03T09:00:00Z"),
      joinedAt: new Date("2026-11-03T11:00:00Z"),
    },
    {
      id: IDS.memberKarim,
      userId: IDS.userKarim,
      invitedEmail: "karim.haddad@nukhba.example",
      displayName: "Karim Haddad",
      role: "employee",
      status: "active",
      invitedByUserId: IDS.userHana,
      invitedAt: new Date("2026-11-04T09:00:00Z"),
      joinedAt: new Date("2026-11-04T12:15:00Z"),
    },
    {
      id: IDS.memberSalma,
      userId: null,
      invitedEmail: "salma.elsayed@nukhba.example",
      displayName: "Salma El-Sayed",
      role: "employee",
      status: "pending",
      invitedByUserId: IDS.userLayla,
      invitedAt: new Date("2026-12-15T09:00:00Z"),
      joinedAt: null,
    },
    {
      id: IDS.memberRami,
      userId: IDS.userRami,
      invitedEmail: "rami.nabil@nukhba.example",
      displayName: "Rami Nabil",
      role: "employee",
      status: "disabled",
      invitedByUserId: IDS.userHana,
      invitedAt: new Date("2026-11-05T09:00:00Z"),
      joinedAt: new Date("2026-11-05T14:00:00Z"),
    },
  ];

  for (const member of membersData) {
    await prisma.organizationMember.upsert({
      where: {
        organizationId_invitedEmail: {
          organizationId: org.id,
          invitedEmail: member.invitedEmail,
        },
      },
      update: {
        userId: member.userId,
        displayName: member.displayName,
        role: member.role,
        status: member.status,
        invitedByUserId: member.invitedByUserId,
        invitedAt: member.invitedAt,
        joinedAt: member.joinedAt,
      },
      create: {
        id: member.id,
        organizationId: org.id,
        userId: member.userId,
        invitedEmail: member.invitedEmail,
        displayName: member.displayName,
        role: member.role,
        status: member.status,
        invitedByUserId: member.invitedByUserId,
        invitedAt: member.invitedAt,
        joinedAt: member.joinedAt,
      },
    });
  }

  // 6. Paid corporate & personal trips with matching succeeded payments and receipts
  const tripsData: SeedTripInput[] = [
    // Corporate trips (Nukhba Executive Group)
    {
      reference: "MSR-20261202-0001",
      receiptReference: "RCP-202612-0001",
      idempotencyKey: "seed-pay-MSR-20261202-0001",
      scope: "corporate",
      userId: IDS.userOmar,
      organizationId: org.id,
      requesterMemberId: IDS.memberOmar,
      requesterNameSnapshot: "Omar Farouk",
      service: "pointToPoint",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "Cairo International Airport",
      dropoffLocation: "Four Seasons Nile Plaza",
      hours: null,
      scheduledAt: "2026-12-02T11:00:00Z",
      bookedAt: "2026-12-02T09:30:00Z",
      vehicleClassSlug: "executive-sedan",
      vehicleClassNameSnapshot: "Executive Sedan",
      vehicleModelSnapshot: "Mercedes-Benz E-Class",
      pricingKind: "customQuote",
      fareCents: 18000,
      contactName: "Omar Farouk",
      contactEmail: "omar.farouk@nukhba.example",
      contactPhone: "+201001112203",
      passengerName: "Omar Farouk",
      isAirportPickup: true,
      flightNumber: "MS778",
    },
    {
      reference: "MSR-20261205-0002",
      receiptReference: "RCP-202612-0002",
      idempotencyKey: "seed-pay-MSR-20261205-0002",
      scope: "corporate",
      userId: IDS.userOmar,
      organizationId: org.id,
      requesterMemberId: IDS.memberOmar,
      requesterNameSnapshot: "Omar Farouk",
      service: "hourly",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "MASAR New Cairo HQ",
      dropoffLocation: "Giza Pyramids Plateau",
      hours: 3,
      scheduledAt: "2026-12-06T07:30:00Z",
      bookedAt: "2026-12-05T13:15:00Z",
      vehicleClassSlug: "luxury-sedan",
      vehicleClassNameSnapshot: "Luxury Sedan",
      vehicleModelSnapshot: "Mercedes-Benz S-Class",
      pricingKind: "customQuote",
      fareCents: 24000,
      contactName: "Omar Farouk",
      contactEmail: "omar.farouk@nukhba.example",
      contactPhone: "+201001112203",
      passengerName: "Nadia Rashed",
      isAirportPickup: false,
      flightNumber: null,
    },
    {
      reference: "MSR-20261208-0003",
      receiptReference: "RCP-202612-0003",
      idempotencyKey: "seed-pay-MSR-20261208-0003",
      scope: "corporate",
      userId: IDS.userHana,
      organizationId: org.id,
      requesterMemberId: IDS.memberHana,
      requesterNameSnapshot: "Hana Youssef",
      service: "pointToPoint",
      timing: "onDemand",
      status: "cancelled",
      pickupLocation: "Maadi",
      dropoffLocation: "Smart Village",
      hours: null,
      scheduledAt: "2026-12-08T08:15:00Z",
      bookedAt: "2026-12-08T07:45:00Z",
      vehicleClassSlug: "executive-sedan",
      vehicleClassNameSnapshot: "Executive Sedan",
      vehicleModelSnapshot: null,
      pricingKind: "customQuote",
      fareCents: 12000,
      contactName: "Hana Youssef",
      contactEmail: "hana.youssef@nukhba.example",
      contactPhone: "+201001112202",
      passengerName: "Hana Youssef",
      isAirportPickup: false,
      flightNumber: null,
    },
    {
      reference: "MSR-20261218-0007",
      receiptReference: "RCP-202612-0007",
      idempotencyKey: "seed-pay-MSR-20261218-0007",
      scope: "corporate",
      userId: IDS.userOmar,
      organizationId: org.id,
      requesterMemberId: IDS.memberOmar,
      requesterNameSnapshot: "Omar Farouk",
      service: "pointToPoint",
      timing: "scheduled",
      status: "booked",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Cairo International Airport",
      hours: null,
      scheduledAt: "2026-12-18T06:00:00Z",
      bookedAt: "2026-12-18T05:40:00Z",
      vehicleClassSlug: "executive-sedan",
      vehicleClassNameSnapshot: "Executive Sedan",
      vehicleModelSnapshot: "Mercedes-Benz E-Class",
      pricingKind: "customQuote",
      fareCents: 15000,
      contactName: "Omar Farouk",
      contactEmail: "omar.farouk@nukhba.example",
      contactPhone: "+201001112203",
      passengerName: "Jean-Marc Dubois",
      isAirportPickup: false,
      flightNumber: null,
    },
    {
      reference: "MSR-20261220-0008",
      receiptReference: "RCP-202612-0008",
      idempotencyKey: "seed-pay-MSR-20261220-0008",
      scope: "corporate",
      userId: IDS.userLayla,
      organizationId: org.id,
      requesterMemberId: IDS.memberLayla,
      requesterNameSnapshot: "Layla Mansour",
      service: "pointToPoint",
      timing: "scheduled",
      status: "inProgress",
      pickupLocation: "Heliopolis",
      dropoffLocation: "Alexandria Corniche",
      hours: null,
      scheduledAt: "2026-12-20T08:30:00Z",
      bookedAt: "2026-12-20T08:10:00Z",
      vehicleClassSlug: "luxury-sedan",
      vehicleClassNameSnapshot: "Luxury Sedan",
      vehicleModelSnapshot: "Mercedes-Benz S-Class",
      pricingKind: "customQuote",
      fareCents: 28500,
      contactName: "Layla Mansour",
      contactEmail: "layla.mansour@nukhba.example",
      contactPhone: "+201001112201",
      passengerName: "Layla Mansour",
      isAirportPickup: false,
      flightNumber: null,
    },
    {
      reference: "MSR-20261125-0011",
      receiptReference: "RCP-202611-0011",
      idempotencyKey: "seed-pay-MSR-20261125-0011",
      scope: "corporate",
      userId: IDS.userOmar,
      organizationId: org.id,
      requesterMemberId: IDS.memberOmar,
      requesterNameSnapshot: "Omar Farouk",
      service: "pointToPoint",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "Cairo International Airport",
      dropoffLocation: "Heliopolis",
      hours: null,
      scheduledAt: "2026-11-25T20:00:00Z",
      bookedAt: "2026-11-25T19:00:00Z",
      vehicleClassSlug: "executive-sedan",
      vehicleClassNameSnapshot: "Executive Sedan",
      vehicleModelSnapshot: "BMW 5 Series",
      pricingKind: "customQuote",
      fareCents: 14000,
      contactName: "Omar Farouk",
      contactEmail: "omar.farouk@nukhba.example",
      contactPhone: "+201001112203",
      passengerName: "Omar Farouk",
      isAirportPickup: true,
      flightNumber: "AF570",
    },
    // Personal trips (Tarek El-Masry)
    {
      reference: "MSR-20261228-1001",
      receiptReference: "RCP-202612-1001",
      idempotencyKey: "seed-pay-MSR-20261228-1001",
      scope: "personal",
      userId: IDS.userTarek,
      organizationId: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "pointToPoint",
      timing: "scheduled",
      status: "booked",
      pickupLocation: "Cairo International Airport",
      dropoffLocation: "Four Seasons Nile Plaza, Garden City",
      hours: null,
      scheduledAt: "2026-12-28T14:30:00Z",
      bookedAt: "2026-12-20T09:15:00Z",
      vehicleClassSlug: "executive-sedan",
      vehicleClassNameSnapshot: "Executive Sedan",
      vehicleModelSnapshot: "Mercedes-Benz E-Class",
      pricingKind: "customQuote",
      fareCents: 18000,
      contactName: "Tarek El-Masry",
      contactEmail: "tarek.elmasry@example.com",
      contactPhone: "+201005551234",
      passengerName: "Tarek El-Masry",
      isAirportPickup: true,
      flightNumber: "MS985",
    },
    {
      reference: "MSR-20270103-1002",
      receiptReference: "RCP-202701-1002",
      idempotencyKey: "seed-pay-MSR-20270103-1002",
      scope: "personal",
      userId: IDS.userTarek,
      organizationId: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "pointToPoint",
      timing: "onDemand",
      status: "booked",
      pickupLocation: "Zamalek",
      dropoffLocation: "New Cairo",
      hours: null,
      scheduledAt: "2027-01-03T07:00:00Z",
      bookedAt: "2026-12-18T18:40:00Z",
      vehicleClassSlug: "luxury-sedan",
      vehicleClassNameSnapshot: "Luxury Sedan",
      vehicleModelSnapshot: null,
      pricingKind: "customQuote",
      fareCents: 13000,
      contactName: "Tarek El-Masry",
      contactEmail: "tarek.elmasry@example.com",
      contactPhone: "+201005551234",
      passengerName: "Tarek El-Masry",
      isAirportPickup: false,
      flightNumber: null,
    },
    {
      reference: "MSR-20261222-1003",
      receiptReference: "RCP-202612-1003",
      idempotencyKey: "seed-pay-MSR-20261222-1003",
      scope: "personal",
      userId: IDS.userTarek,
      organizationId: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "hourly",
      timing: "scheduled",
      status: "inProgress",
      pickupLocation: "Heliopolis",
      dropoffLocation: "Cairo Festival City",
      hours: 4,
      scheduledAt: "2026-12-22T15:00:00Z",
      bookedAt: "2026-12-19T20:05:00Z",
      vehicleClassSlug: "executive-suv",
      vehicleClassNameSnapshot: "Executive SUV",
      vehicleModelSnapshot: "Mercedes-Benz V-Class",
      pricingKind: "customQuote",
      fareCents: 24000,
      contactName: "Tarek El-Masry",
      contactEmail: "tarek.elmasry@example.com",
      contactPhone: "+201005551234",
      passengerName: "Mona El-Masry",
      isAirportPickup: false,
      flightNumber: null,
    },
    {
      reference: "MSR-20261210-1004",
      receiptReference: "RCP-202612-1004",
      idempotencyKey: "seed-pay-MSR-20261210-1004",
      scope: "personal",
      userId: IDS.userTarek,
      organizationId: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "pointToPoint",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "New Cairo",
      dropoffLocation: "Giza Pyramids Plateau",
      hours: null,
      scheduledAt: "2026-12-10T06:00:00Z",
      bookedAt: "2026-12-08T12:10:00Z",
      vehicleClassSlug: "executive-sedan",
      vehicleClassNameSnapshot: "Executive Sedan",
      vehicleModelSnapshot: "BMW 5 Series",
      pricingKind: "customQuote",
      fareCents: 16500,
      contactName: "Tarek El-Masry",
      contactEmail: "tarek.elmasry@example.com",
      contactPhone: "+201005551234",
      passengerName: "Tarek El-Masry",
      isAirportPickup: false,
      flightNumber: null,
    },
    {
      reference: "MSR-20261205-1006",
      receiptReference: "RCP-202612-1006",
      idempotencyKey: "seed-pay-MSR-20261205-1006",
      scope: "personal",
      userId: IDS.userTarek,
      organizationId: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "pointToPoint",
      timing: "scheduled",
      status: "cancelled",
      pickupLocation: "Maadi",
      dropoffLocation: "Smart Village",
      hours: null,
      scheduledAt: "2026-12-05T07:30:00Z",
      bookedAt: "2026-12-03T10:45:00Z",
      vehicleClassSlug: "executive-suv",
      vehicleClassNameSnapshot: "Executive SUV",
      vehicleModelSnapshot: "Mercedes-Benz V-Class",
      pricingKind: "customQuote",
      fareCents: 9500,
      contactName: "Tarek El-Masry",
      contactEmail: "tarek.elmasry@example.com",
      contactPhone: "+201005551234",
      passengerName: "Tarek El-Masry",
      isAirportPickup: false,
      flightNumber: null,
    },
  ];

  const referenceCounterValues = new Map<string, number>();
  const trackReferenceCounter = (
    parsed: { scope: string; value: number } | null,
    sourceReference: string,
  ): void => {
    if (!parsed) {
      throw new Error(
        `Seeded reference has an invalid format: ${sourceReference}`,
      );
    }
    const existing = referenceCounterValues.get(parsed.scope) ?? 0;
    referenceCounterValues.set(parsed.scope, Math.max(existing, parsed.value));
  };

  for (const item of tripsData) {
    trackReferenceCounter(
      parseTripReferenceSequence(item.reference),
      item.reference,
    );
    trackReferenceCounter(
      parseReceiptReferenceSequence(item.receiptReference),
      item.receiptReference,
    );

    const bookedAt = new Date(item.bookedAt);
    const scheduledAt = new Date(item.scheduledAt);
    const vehicleClassId = classIdBySlug.get(item.vehicleClassSlug);
    if (!vehicleClassId) {
      throw new Error(
        `Missing vehicle class for seeded trip ${item.reference}: ${item.vehicleClassSlug}`,
      );
    }
    const vehicleModelId = item.vehicleModelSnapshot
      ? (modelIdByClassAndName.get(
          `${item.vehicleClassSlug}::${item.vehicleModelSnapshot}`,
        ) ?? null)
      : null;
    if (item.vehicleModelSnapshot && !vehicleModelId) {
      throw new Error(
        `Missing vehicle model for seeded trip ${item.reference}: ${item.vehicleModelSnapshot}`,
      );
    }

    const trip = await prisma.trip.upsert({
      where: { reference: item.reference },
      update: {
        status: item.status,
        pickupLocation: item.pickupLocation,
        dropoffLocation: item.dropoffLocation,
        fareCents: item.fareCents,
        vehicleClassId,
        vehicleModelId,
        vehicleModelSnapshot: item.vehicleModelSnapshot,
        passengerName: item.passengerName,
      },
      create: {
        reference: item.reference,
        scope: item.scope,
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
        scheduledAt,
        bookedAt,
        vehicleClassId,
        vehicleModelId,
        vehicleClassSlug: item.vehicleClassSlug,
        vehicleClassNameSnapshot: item.vehicleClassNameSnapshot,
        vehicleModelSnapshot: item.vehicleModelSnapshot,
        pricingKind: item.pricingKind,
        fareCents: item.fareCents,
        currency: "USD",
        contactName: item.contactName,
        contactEmail: item.contactEmail,
        contactPhone: item.contactPhone,
        passengerName: item.passengerName,
        isAirportPickup: item.isAirportPickup,
        flightNumber: item.flightNumber,
      },
    });

    const payment = await prisma.payment.upsert({
      where: { idempotencyKey: item.idempotencyKey },
      update: {
        tripId: trip.id,
        amountCents: item.fareCents,
        status: "succeeded",
        paidAt: bookedAt,
      },
      create: {
        tripId: trip.id,
        bookingHoldId: null,
        idempotencyKey: item.idempotencyKey,
        amountCents: item.fareCents,
        currency: "USD",
        status: "succeeded",
        provider: "simulated",
        providerReference: `sim_${item.reference}`,
        paidAt: bookedAt,
      },
    });

    await prisma.receipt.upsert({
      where: { receiptReference: item.receiptReference },
      update: {
        amountCents: item.fareCents,
      },
      create: {
        tripId: trip.id,
        paymentId: payment.id,
        receiptReference: item.receiptReference,
        amountCents: item.fareCents,
        currency: "USD",
        issuedAt: bookedAt,
        snapshotJson: {
          tripReference: item.reference,
          receiptReference: item.receiptReference,
          scope: item.scope,
          passengerName: item.passengerName,
          contactName: item.contactName,
          pickupLocation: item.pickupLocation,
          dropoffLocation: item.dropoffLocation,
          scheduledAt: item.scheduledAt,
          bookedAt: item.bookedAt,
          vehicleClass: item.vehicleClassNameSnapshot,
          vehicleModel: item.vehicleModelSnapshot,
          amountCents: item.fareCents,
          currency: "USD",
          paymentStatus: "paid",
        },
      },
    });
  }

  // Keep deterministic reference counters ahead of every seeded trip/receipt
  // reference so a fresh database never collides with subsequent bookings.
  for (const [scope, value] of referenceCounterValues) {
    await prisma.$executeRaw`
      INSERT INTO "reference_counters" ("scope", "value", "updated_at")
      VALUES (${scope}, ${value}, NOW())
      ON CONFLICT ("scope") DO UPDATE
      SET "value" = GREATEST("reference_counters"."value", EXCLUDED."value"),
          "updated_at" = NOW()
    `;
  }

  console.log("MASAR seed complete.");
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

async function runSeedCli(): Promise<void> {
  dotenv.config({ quiet: true });
  const { databaseUrl, devPassword } = resolveSeedConfig(process.env);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    await main(prisma, devPassword);
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

if (isDirectEntrypoint()) {
  runSeedCli().catch((error) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  });
}
