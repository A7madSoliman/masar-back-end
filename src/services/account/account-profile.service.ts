import type { Env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ActiveOrganizationMembershipDto } from "../../types/membership.js";
import { AppError } from "../../utils/app-error.js";
import { hashPassword, verifyPassword } from "../../utils/crypto.js";
import {
  createDemoAccountRestrictedError,
  isProtectedDemoEmail,
} from "../../utils/demo-account.js";
import { signAuthToken } from "../../utils/jwt.js";
import type {
  ChangePasswordBody,
  UpdateProfileBody,
} from "../../validators/account.validator.js";

export interface AccountSignInMethodDto {
  id: "email-password" | "google";
  linked: boolean;
}

export interface AccountProfileDto {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  createdAt: string;
  hasPassword: boolean;
  googleLinked: boolean;
  signInMethods: AccountSignInMethodDto[];
  memberships: ActiveOrganizationMembershipDto[];
}

export interface PersonalBookingSummaryDto {
  totalBookings: number;
  upcomingBookings: number;
  completedBookings: number;
  cancelledBookings: number;
}

export interface AccountProfileActionsOptions {
  nodeEnv: Env["NODE_ENV"];
  jwtSecret: string;
  jwtExpiresIn: string;
  protectedDemoEmails?: ReadonlySet<string>;
}

const ACCOUNT_PROFILE_SELECT = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  emailVerifiedAt: true,
  passwordHash: true,
  googleSub: true,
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

type AccountProfileRecord = Prisma.UserGetPayload<{
  select: typeof ACCOUNT_PROFILE_SELECT;
}>;

function mapAccountProfileDto(record: AccountProfileRecord): AccountProfileDto {
  const hasPassword = record.passwordHash !== null;
  const googleLinked = record.googleSub !== null;

  return {
    id: record.id,
    email: record.email,
    fullName: record.fullName,
    phone: record.phone,
    emailVerified: record.emailVerifiedAt !== null,
    emailVerifiedAt: record.emailVerifiedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    hasPassword,
    googleLinked,
    signInMethods: [
      { id: "email-password", linked: hasPassword },
      { id: "google", linked: googleLinked },
    ],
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

export async function computePersonalSummary(
  userId: string,
): Promise<PersonalBookingSummaryDto> {
  const grouped = await prisma.trip.groupBy({
    by: ["status"],
    where: {
      userId,
      scope: "personal",
    },
    _count: {
      _all: true,
    },
  });

  let totalBookings = 0;
  let upcomingBookings = 0;
  let completedBookings = 0;
  let cancelledBookings = 0;

  for (const row of grouped) {
    const count = row._count._all;
    totalBookings += count;
    if (row.status === "booked" || row.status === "inProgress") {
      upcomingBookings += count;
    } else if (row.status === "completed") {
      completedBookings += count;
    } else if (row.status === "cancelled") {
      cancelledBookings += count;
    }
  }

  return {
    totalBookings,
    upcomingBookings,
    completedBookings,
    cancelledBookings,
  };
}

export function createAccountProfileActions(
  options: AccountProfileActionsOptions,
) {
  const { nodeEnv, jwtSecret, jwtExpiresIn } = options;
  const protectedDemoEmails = options.protectedDemoEmails ?? new Set<string>();

  async function getProfile(userId: string): Promise<{
    profile: AccountProfileDto;
    summary: PersonalBookingSummaryDto;
  }> {
    const record = await prisma.user.findUnique({
      where: { id: userId },
      select: ACCOUNT_PROFILE_SELECT,
    });

    if (!record) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    const summary = await computePersonalSummary(userId);

    return {
      profile: mapAccountProfileDto(record),
      summary,
    };
  }

  async function updateProfile(
    userId: string,
    input: UpdateProfileBody,
  ): Promise<{ profile: AccountProfileDto }> {
    if (protectedDemoEmails.size > 0) {
      const existing = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      if (isProtectedDemoEmail(existing?.email, protectedDemoEmails)) {
        throw createDemoAccountRestrictedError(
          "Profile updates are disabled for the shared portfolio demo account",
        );
      }
    }

    const data: Prisma.UserUpdateInput = {};
    if (input.fullName !== undefined) {
      data.fullName = input.fullName;
    }
    if (input.phone !== undefined) {
      data.phone = input.phone;
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data,
      select: ACCOUNT_PROFILE_SELECT,
    });

    return {
      profile: mapAccountProfileDto(updated),
    };
  }

  async function changePassword(
    userId: string,
    input: ChangePasswordBody,
  ): Promise<{ token: string; message: string }> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        tokenVersion: true,
      },
    });

    if (!user) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    if (isProtectedDemoEmail(user.email, protectedDemoEmails)) {
      throw createDemoAccountRestrictedError(
        "Password changes are disabled for the shared portfolio demo account",
      );
    }

    if (user.passwordHash === null) {
      throw new AppError({
        statusCode: 400,
        code: "PASSWORD_NOT_SET",
        message:
          "This account does not have a password set. Please use password reset to create one.",
      });
    }

    const currentPasswordHash = user.passwordHash;
    const currentTokenVersion = user.tokenVersion;

    const isCurrentValid = await verifyPassword(
      input.currentPassword,
      currentPasswordHash,
      nodeEnv,
    );

    if (!isCurrentValid) {
      throw new AppError({
        statusCode: 400,
        code: "INVALID_CURRENT_PASSWORD",
        message: "Current password is incorrect",
        fields: {
          currentPassword: ["Current password is incorrect"],
        },
      });
    }

    const newPasswordHash = await hashPassword(input.newPassword, nodeEnv);

    const updated = await prisma.user.updateMany({
      where: {
        id: userId,
        tokenVersion: currentTokenVersion,
        passwordHash: currentPasswordHash,
      },
      data: {
        passwordHash: newPasswordHash,
        tokenVersion: { increment: 1 },
      },
    });

    if (updated.count !== 1) {
      throw new AppError({
        statusCode: 409,
        code: "PASSWORD_CHANGED_CONCURRENTLY",
        message:
          "Password or session state changed concurrently. Please sign in again and retry.",
      });
    }

    const nextTokenVersion = currentTokenVersion + 1;
    const token = signAuthToken(
      { sub: user.id, tokenVersion: nextTokenVersion },
      { secret: jwtSecret, expiresIn: jwtExpiresIn },
    );

    return {
      token,
      message: "Password updated successfully",
    };
  }

  return {
    getProfile,
    updateProfile,
    changePassword,
  };
}
