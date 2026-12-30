import type {
  BookingService,
  BookingTiming,
  CorporateRole,
  MemberStatus,
  PricingKind,
  TripLifecycleStatus,
  TripScope,
} from "../src/generated/prisma/enums.js";

export const PUBLIC_DEMO_EMAIL = "demo@masar.test";
export const PUBLIC_DEMO_FULL_NAME = "Layla Mansour";
export const PUBLIC_DEMO_PHONE = "+201001112201";
export const PUBLIC_DEMO_ORG_NAME = "Nile Horizon Group";
export const PUBLIC_DEMO_ORG_TAX_ID = "248-910-375";

export const DEFAULT_PRIVATE_ORG_NAME = "Private Showcase Group";
export const PRIVATE_ORG_TAX_ID = "194-602-815";
export const DEFAULT_OWNER_FULL_NAME = "Account Owner";

export const PUBLIC_SYNTHETIC_DOMAIN = "demo.masar.example";
export const PRIVATE_SYNTHETIC_DOMAIN = "private.masar.example";

export const SHOWCASE_PUBLIC_IDS = {
  org: "52000000-0000-4000-8000-000000000001",
  adminUser: "52000000-0000-4000-8000-000000000010",
  empUser1: "52000000-0000-4000-8000-000000000101",
  empUser2: "52000000-0000-4000-8000-000000000102",
  empUserDisabled: "52000000-0000-4000-8000-000000000103",
  memberAdmin: "52000000-0000-4000-8000-000000000201",
  memberEmp1: "52000000-0000-4000-8000-000000000202",
  memberEmp2: "52000000-0000-4000-8000-000000000203",
  memberPending: "52000000-0000-4000-8000-000000000204",
  memberDisabled: "52000000-0000-4000-8000-000000000205",
} as const;

export const SHOWCASE_PRIVATE_IDS = {
  org: "51000000-0000-4000-8000-000000000001",
  empUser1: "51000000-0000-4000-8000-000000000101",
  empUser2: "51000000-0000-4000-8000-000000000102",
  empUserDisabled: "51000000-0000-4000-8000-000000000103",
  memberAdmin: "51000000-0000-4000-8000-000000000201",
  memberEmp1: "51000000-0000-4000-8000-000000000202",
  memberEmp2: "51000000-0000-4000-8000-000000000203",
  memberPending: "51000000-0000-4000-8000-000000000204",
  memberDisabled: "51000000-0000-4000-8000-000000000205",
} as const;

export interface SyntheticEmployeeSeed {
  readonly userId: string | null;
  readonly memberId: string;
  readonly email: string;
  readonly fullName: string;
  readonly phone: string | null;
  readonly role: CorporateRole;
  readonly status: MemberStatus;
}

export const PUBLIC_SYNTHETIC_EMPLOYEES: readonly SyntheticEmployeeSeed[] = [
  {
    userId: SHOWCASE_PUBLIC_IDS.empUser1,
    memberId: SHOWCASE_PUBLIC_IDS.memberEmp1,
    email: `omar.farouk@${PUBLIC_SYNTHETIC_DOMAIN}`,
    fullName: "Omar Farouk",
    phone: "+201001112202",
    role: "employee",
    status: "active",
  },
  {
    userId: SHOWCASE_PUBLIC_IDS.empUser2,
    memberId: SHOWCASE_PUBLIC_IDS.memberEmp2,
    email: `hana.youssef@${PUBLIC_SYNTHETIC_DOMAIN}`,
    fullName: "Hana Youssef",
    phone: "+201001112203",
    role: "employee",
    status: "active",
  },
  {
    userId: null,
    memberId: SHOWCASE_PUBLIC_IDS.memberPending,
    email: `salma.elsayed@${PUBLIC_SYNTHETIC_DOMAIN}`,
    fullName: "Salma El-Sayed",
    phone: null,
    role: "employee",
    status: "pending",
  },
  {
    userId: SHOWCASE_PUBLIC_IDS.empUserDisabled,
    memberId: SHOWCASE_PUBLIC_IDS.memberDisabled,
    email: `rami.nabil@${PUBLIC_SYNTHETIC_DOMAIN}`,
    fullName: "Rami Nabil",
    phone: "+201001112205",
    role: "employee",
    status: "disabled",
  },
];

export const PRIVATE_SYNTHETIC_EMPLOYEES: readonly SyntheticEmployeeSeed[] = [
  {
    userId: SHOWCASE_PRIVATE_IDS.empUser1,
    memberId: SHOWCASE_PRIVATE_IDS.memberEmp1,
    email: `karim.mansour@${PRIVATE_SYNTHETIC_DOMAIN}`,
    fullName: "Karim Mansour",
    phone: "+201002223302",
    role: "employee",
    status: "active",
  },
  {
    userId: SHOWCASE_PRIVATE_IDS.empUser2,
    memberId: SHOWCASE_PRIVATE_IDS.memberEmp2,
    email: `nour.eldin@${PRIVATE_SYNTHETIC_DOMAIN}`,
    fullName: "Nour El-Din",
    phone: "+201002223303",
    role: "employee",
    status: "active",
  },
  {
    userId: null,
    memberId: SHOWCASE_PRIVATE_IDS.memberPending,
    email: `yasmine.tarek@${PRIVATE_SYNTHETIC_DOMAIN}`,
    fullName: "Yasmine Tarek",
    phone: null,
    role: "employee",
    status: "pending",
  },
  {
    userId: SHOWCASE_PRIVATE_IDS.empUserDisabled,
    memberId: SHOWCASE_PRIVATE_IDS.memberDisabled,
    email: `hossam.farid@${PRIVATE_SYNTHETIC_DOMAIN}`,
    fullName: "Hossam Farid",
    phone: "+201002223305",
    role: "employee",
    status: "disabled",
  },
];

export interface ShowcaseTripBlueprint {
  readonly idempotencyKey: string;
  readonly scope: TripScope;
  readonly userId: string;
  readonly organizationId: string | null;
  readonly organizationName: string | null;
  readonly requesterMemberId: string | null;
  readonly requesterNameSnapshot: string | null;
  readonly service: BookingService;
  readonly timing: BookingTiming;
  readonly status: TripLifecycleStatus;
  readonly pickupLocation: string;
  readonly dropoffLocation: string | null;
  readonly hours: number | null;
  readonly bookedAt: Date;
  readonly scheduledAt: Date;
  readonly vehicleClassSlug: string;
  readonly vehicleModelSlug: string | null;
  readonly pricingKind: PricingKind;
  readonly packageSlug: string | null;
  readonly fareCents: number;
  readonly contactName: string;
  readonly contactEmail: string;
  readonly contactPhone: string;
  readonly passengerName: string;
  readonly isAirportPickup: boolean;
  readonly flightNumber: string | null;
  readonly cardBrand: string;
  readonly cardLast4: string;
}

export interface ShowcaseTimeline {
  readonly currentMonthEarly: Date;
  readonly currentMonthMid: Date;
  readonly currentMonthRecent: Date;
  readonly currentMonthLatest: Date;
  readonly prevMonth1Early: Date;
  readonly prevMonth1Late: Date;
  readonly prevMonth2Mid: Date;
  readonly upcomingSoon: Date;
  readonly upcomingLater: Date;
  readonly joinedBaseline: Date;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function utcMonthOffsetDate(
  now: Date,
  monthsBack: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth() - monthsBack,
      day,
      hour,
      minute,
      0,
      0,
    ),
  );
}

/**
 * Anchors showcase timestamps relative to `now` in UTC:
 * - Current UTC month slots are strictly within `[monthStart, now]` even on day 1 at 00:05 UTC.
 * - Previous 2 UTC months populate closed derived `STM-YYYY-MM` statements.
 * - Upcoming `scheduledAt` dates stay strictly in the future (`+3d`, `+6d`).
 */
export function buildShowcaseTimeline(now: Date): ShowcaseTimeline {
  const monthStartMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    1,
    0,
    0,
    0,
    0,
  );
  const nowMs = now.getTime();
  const elapsedMs = Math.max(0, nowMs - monthStartMs);

  const clampCurrentMonth = (fraction: number): Date =>
    new Date(monthStartMs + Math.floor(elapsedMs * fraction));

  return {
    currentMonthEarly: clampCurrentMonth(0.15),
    currentMonthMid: clampCurrentMonth(0.4),
    currentMonthRecent: clampCurrentMonth(0.68),
    currentMonthLatest: clampCurrentMonth(0.9),
    prevMonth1Early: utcMonthOffsetDate(now, 1, 8, 9, 30),
    prevMonth1Late: utcMonthOffsetDate(now, 1, 21, 14, 15),
    prevMonth2Mid: utcMonthOffsetDate(now, 2, 14, 11, 0),
    upcomingSoon: new Date(nowMs + 3 * DAY_MS),
    upcomingLater: new Date(nowMs + 6 * DAY_MS),
    joinedBaseline: utcMonthOffsetDate(now, 3, 5, 9, 0),
  };
}

export interface BuildOrgTripsInput {
  readonly namespace: "public" | "private";
  readonly now: Date;
  readonly orgId: string;
  readonly orgName: string;
  readonly adminUserId: string;
  readonly adminMemberId: string;
  readonly adminName: string;
  readonly adminEmail: string;
  readonly adminPhone: string;
  readonly emp1: {
    readonly userId: string;
    readonly memberId: string;
    readonly name: string;
    readonly email: string;
    readonly phone: string;
  };
  readonly emp2: {
    readonly userId: string;
    readonly memberId: string;
    readonly name: string;
    readonly email: string;
    readonly phone: string;
  };
}

export function buildShowcaseTrips(
  input: BuildOrgTripsInput,
): ShowcaseTripBlueprint[] {
  const t = buildShowcaseTimeline(input.now);
  const key = (slot: string) => `showcase:v1:${input.namespace}:${slot}`;
  const isPublic = input.namespace === "public";

  return [
    // --- Corporate trips (current UTC month: 3 trips across statuses & pricing kinds) ---
    {
      idempotencyKey: key("corp-01"),
      scope: "corporate",
      userId: input.emp1.userId,
      organizationId: input.orgId,
      organizationName: input.orgName,
      requesterMemberId: input.emp1.memberId,
      requesterNameSnapshot: input.emp1.name,
      service: "pointToPoint",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "Cairo International Airport",
      dropoffLocation: isPublic
        ? "Four Seasons Nile Plaza"
        : "St. Regis Cairo, Corniche El Nil",
      hours: null,
      bookedAt: t.currentMonthEarly,
      scheduledAt: new Date(t.currentMonthEarly.getTime() + 2 * HOUR_MS),
      vehicleClassSlug: "executive-sedan",
      vehicleModelSlug: "mercedes-e-class",
      pricingKind: "fixedPackage",
      packageSlug: "settlement",
      fareCents: 11000,
      contactName: input.emp1.name,
      contactEmail: input.emp1.email,
      contactPhone: input.emp1.phone,
      passengerName: input.emp1.name,
      isAirportPickup: true,
      flightNumber: isPublic ? "MS778" : "LH580",
      cardBrand: "Visa",
      cardLast4: "4242",
    },
    {
      idempotencyKey: key("corp-02"),
      scope: "corporate",
      userId: input.emp2.userId,
      organizationId: input.orgId,
      organizationName: input.orgName,
      requesterMemberId: input.emp2.memberId,
      requesterNameSnapshot: input.emp2.name,
      service: "hourly",
      timing: "scheduled",
      status: "inProgress",
      pickupLocation: isPublic
        ? "New Cairo Business District"
        : "Smart Village Executive Gate",
      dropoffLocation: isPublic ? "Zamalek Diplomatic Quarter" : "Maadi Degla",
      hours: 4,
      bookedAt: t.currentMonthMid,
      scheduledAt: new Date(t.currentMonthMid.getTime() + 4 * HOUR_MS),
      vehicleClassSlug: "luxury-sedan",
      vehicleModelSlug: "mercedes-s-class",
      pricingKind: "customQuote",
      packageSlug: null,
      fareCents: 32500,
      contactName: input.emp2.name,
      contactEmail: input.emp2.email,
      contactPhone: input.emp2.phone,
      passengerName: isPublic ? "Jean-Marc Dubois" : "Claire Beaumont",
      isAirportPickup: false,
      flightNumber: null,
      cardBrand: "Mastercard",
      cardLast4: "8819",
    },
    {
      idempotencyKey: key("corp-03"),
      scope: "corporate",
      userId: input.adminUserId,
      organizationId: input.orgId,
      organizationName: input.orgName,
      requesterMemberId: input.adminMemberId,
      requesterNameSnapshot: input.adminName,
      service: "pointToPoint",
      timing: "scheduled",
      status: "booked",
      pickupLocation: "Cairo International Airport",
      dropoffLocation: "Giza Pyramids Plateau",
      hours: null,
      bookedAt: t.currentMonthRecent,
      scheduledAt: t.upcomingSoon,
      vehicleClassSlug: "executive-suv",
      vehicleModelSlug: "mercedes-v-class",
      pricingKind: "fixedPackage",
      packageSlug: "pyramids",
      fareCents: 19000,
      contactName: input.adminName,
      contactEmail: input.adminEmail,
      contactPhone: input.adminPhone,
      passengerName: isPublic ? "Nadia Rashed" : "Tariq Al-Mansoor",
      isAirportPickup: true,
      flightNumber: isPublic ? "AF570" : "EK923",
      cardBrand: "Visa",
      cardLast4: "4242",
    },
    {
      idempotencyKey: key("corp-04"),
      scope: "corporate",
      userId: input.emp2.userId,
      organizationId: input.orgId,
      organizationName: input.orgName,
      requesterMemberId: input.emp2.memberId,
      requesterNameSnapshot: input.emp2.name,
      service: "pointToPoint",
      timing: "onDemand",
      status: "cancelled",
      pickupLocation: "Maadi",
      dropoffLocation: "Smart Village",
      hours: null,
      bookedAt: t.currentMonthLatest,
      scheduledAt: new Date(t.currentMonthLatest.getTime() + 30 * 60 * 1000),
      vehicleClassSlug: "executive-sedan",
      vehicleModelSlug: null,
      pricingKind: "customQuote",
      packageSlug: null,
      fareCents: 10000,
      contactName: input.emp2.name,
      contactEmail: input.emp2.email,
      contactPhone: input.emp2.phone,
      passengerName: input.emp2.name,
      isAirportPickup: false,
      flightNumber: null,
      cardBrand: "Visa",
      cardLast4: "4242",
    },
    // --- Corporate trips (previous month 1: closed STM statement) ---
    {
      idempotencyKey: key("corp-05"),
      scope: "corporate",
      userId: input.emp1.userId,
      organizationId: input.orgId,
      organizationName: input.orgName,
      requesterMemberId: input.emp1.memberId,
      requesterNameSnapshot: input.emp1.name,
      service: "pointToPoint",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "Cairo International Airport",
      dropoffLocation: "Alexandria Corniche",
      hours: null,
      bookedAt: t.prevMonth1Early,
      scheduledAt: new Date(t.prevMonth1Early.getTime() + 3 * HOUR_MS),
      vehicleClassSlug: "luxury-sedan",
      vehicleModelSlug: "bmw-7-series",
      pricingKind: "fixedPackage",
      packageSlug: "alexandria",
      fareCents: 26500,
      contactName: input.emp1.name,
      contactEmail: input.emp1.email,
      contactPhone: input.emp1.phone,
      passengerName: input.emp1.name,
      isAirportPickup: true,
      flightNumber: isPublic ? "MS985" : "BA400",
      cardBrand: "Mastercard",
      cardLast4: "8819",
    },
    // --- Corporate trips (previous month 2: second closed STM statement) ---
    {
      idempotencyKey: key("corp-06"),
      scope: "corporate",
      userId: input.adminUserId,
      organizationId: input.orgId,
      organizationName: input.orgName,
      requesterMemberId: input.adminMemberId,
      requesterNameSnapshot: input.adminName,
      service: "hourly",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "Heliopolis",
      dropoffLocation: "Downtown Cairo",
      hours: 3,
      bookedAt: t.prevMonth2Mid,
      scheduledAt: new Date(t.prevMonth2Mid.getTime() + 2 * HOUR_MS),
      vehicleClassSlug: "executive-sedan",
      vehicleModelSlug: "bmw-5-series",
      pricingKind: "customQuote",
      packageSlug: null,
      fareCents: 14500,
      contactName: input.adminName,
      contactEmail: input.adminEmail,
      contactPhone: input.adminPhone,
      passengerName: input.adminName,
      isAirportPickup: false,
      flightNumber: null,
      cardBrand: "Visa",
      cardLast4: "4242",
    },
    // --- Personal trips on the SAME Single Identity admin account ---
    {
      idempotencyKey: key("pers-01"),
      scope: "personal",
      userId: input.adminUserId,
      organizationId: null,
      organizationName: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "pointToPoint",
      timing: "scheduled",
      status: "booked",
      pickupLocation: "Cairo International Airport",
      dropoffLocation: "Ramses Hilton, Downtown Cairo",
      hours: null,
      bookedAt: t.currentMonthRecent,
      scheduledAt: t.upcomingLater,
      vehicleClassSlug: "executive-sedan",
      vehicleModelSlug: "mercedes-e-class",
      pricingKind: "fixedPackage",
      packageSlug: "ramses",
      fareCents: 8500,
      contactName: input.adminName,
      contactEmail: input.adminEmail,
      contactPhone: input.adminPhone,
      passengerName: input.adminName,
      isAirportPickup: true,
      flightNumber: isPublic ? "MS799" : "AF567",
      cardBrand: "Visa",
      cardLast4: "4242",
    },
    {
      idempotencyKey: key("pers-02"),
      scope: "personal",
      userId: input.adminUserId,
      organizationId: null,
      organizationName: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "hourly",
      timing: "scheduled",
      status: "completed",
      pickupLocation: "Zamalek",
      dropoffLocation: "Cairo Festival City",
      hours: 3,
      bookedAt: t.prevMonth1Late,
      scheduledAt: new Date(t.prevMonth1Late.getTime() + 2 * HOUR_MS),
      vehicleClassSlug: "executive-suv",
      vehicleModelSlug: "cadillac-escalade",
      pricingKind: "customQuote",
      packageSlug: null,
      fareCents: 28500,
      contactName: input.adminName,
      contactEmail: input.adminEmail,
      contactPhone: input.adminPhone,
      passengerName: input.adminName,
      isAirportPickup: false,
      flightNumber: null,
      cardBrand: "Mastercard",
      cardLast4: "8819",
    },
    {
      idempotencyKey: key("pers-03"),
      scope: "personal",
      userId: input.adminUserId,
      organizationId: null,
      organizationName: null,
      requesterMemberId: null,
      requesterNameSnapshot: null,
      service: "pointToPoint",
      timing: "onDemand",
      status: "cancelled",
      pickupLocation: "Fifth Settlement",
      dropoffLocation: "Heliopolis",
      hours: null,
      bookedAt: t.prevMonth2Mid,
      scheduledAt: new Date(t.prevMonth2Mid.getTime() + 45 * 60 * 1000),
      vehicleClassSlug: "luxury-sedan",
      vehicleModelSlug: null,
      pricingKind: "customQuote",
      packageSlug: null,
      fareCents: 16000,
      contactName: input.adminName,
      contactEmail: input.adminEmail,
      contactPhone: input.adminPhone,
      passengerName: input.adminName,
      isAirportPickup: false,
      flightNumber: null,
      cardBrand: "Visa",
      cardLast4: "4242",
    },
  ];
}
