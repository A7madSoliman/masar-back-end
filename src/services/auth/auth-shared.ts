import { prisma } from "../../config/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { CorporateRole } from "../../generated/prisma/enums.js";
import { AppError } from "../../utils/app-error.js";

export const OTP_TTL_MS = 15 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const DEFAULT_OTP_RESEND_COOLDOWN_MS = 60 * 1000;

export interface ActiveOrganizationMembershipDto {
  memberId: string;
  organizationId: string;
  organizationName: string;
  role: CorporateRole;
  status: "active";
  joinedAt: string | null;
}

export interface SafeUserDto {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  createdAt: string;
  memberships: ActiveOrganizationMembershipDto[];
}

export interface AuthSessionResult {
  token: string;
  user: SafeUserDto;
}

export type AuthDbClient = Prisma.TransactionClient | typeof prisma;

const SAFE_USER_WITH_MEMBERSHIPS_SELECT = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  emailVerifiedAt: true,
  createdAt: true,
  memberships: {
    where: { status: "active" as const },
    orderBy: { createdAt: "asc" as const },
    select: {
      id: true,
      organizationId: true,
      role: true,
      status: true,
      joinedAt: true,
      organization: {
        select: {
          name: true,
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

type SafeUserRecord = Prisma.UserGetPayload<{
  select: typeof SAFE_USER_WITH_MEMBERSHIPS_SELECT;
}>;

export function mapSafeUserDto(record: SafeUserRecord): SafeUserDto {
  return {
    id: record.id,
    email: record.email,
    fullName: record.fullName,
    phone: record.phone,
    emailVerified: record.emailVerifiedAt !== null,
    emailVerifiedAt: record.emailVerifiedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    memberships: record.memberships.map((membership) => ({
      memberId: membership.id,
      organizationId: membership.organizationId,
      organizationName: membership.organization.name,
      role: membership.role,
      status: "active",
      joinedAt: membership.joinedAt?.toISOString() ?? null,
    })),
  };
}

export async function getSafeUserWithMemberships(
  userId: string,
  db: AuthDbClient = prisma,
): Promise<SafeUserDto | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: SAFE_USER_WITH_MEMBERSHIPS_SELECT,
  });
  return user ? mapSafeUserDto(user) : null;
}

export function isPrismaUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export function createInvalidCredentialsError(): AppError {
  return new AppError({
    statusCode: 401,
    code: "INVALID_CREDENTIALS",
    message: "Invalid email or password",
  });
}

export function createInvalidOrExpiredCodeError(message: string): AppError {
  return new AppError({
    statusCode: 400,
    code: "INVALID_OR_EXPIRED_CODE",
    message,
  });
}

export function createMaxAttemptsError(): AppError {
  return new AppError({
    statusCode: 429,
    code: "OTP_MAX_ATTEMPTS_EXCEEDED",
    message:
      "Maximum verification attempts exceeded. Please request a new code.",
  });
}

export async function activatePendingInvitations(
  tx: Prisma.TransactionClient,
  userId: string,
  normalizedEmail: string,
  now: Date,
): Promise<void> {
  const pendingRows = await tx.$queryRaw<
    Array<{ id: string; organization_id: string }>
  >`
    SELECT id, organization_id
    FROM organization_members
    WHERE invited_email = ${normalizedEmail}
      AND status = 'pending'
      AND user_id IS NULL
    ORDER BY id ASC
    FOR UPDATE
  `;

  if (pendingRows.length === 0) {
    return;
  }

  const orgIds = [...new Set(pendingRows.map((row) => row.organization_id))];
  const existingUserMemberships = await tx.organizationMember.findMany({
    where: {
      userId,
      organizationId: { in: orgIds },
    },
    select: { organizationId: true },
  });
  const alreadyLinkedOrgs = new Set(
    existingUserMemberships.map((row) => row.organizationId),
  );

  const eligibleIds = pendingRows
    .filter((row) => !alreadyLinkedOrgs.has(row.organization_id))
    .map((row) => row.id);

  if (eligibleIds.length === 0) {
    return;
  }

  await tx.organizationMember.updateMany({
    where: {
      id: { in: eligibleIds },
      status: "pending",
      userId: null,
    },
    data: {
      userId,
      status: "active",
      joinedAt: now,
    },
  });

  await tx.verificationToken.updateMany({
    where: {
      organizationMemberId: { in: eligibleIds },
      purpose: "corporate_invite",
      consumedAt: null,
    },
    data: { consumedAt: now },
  });
}
