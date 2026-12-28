import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { CorporateRole } from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import {
  generateOtpCode,
  hashOtpCode,
  hashPassword,
  verifyOtpCodeHash,
  verifyPassword,
} from "../utils/crypto.js";
import { signAuthToken } from "../utils/jwt.js";
import type {
  LoginBody,
  ResetPasswordBody,
  SignupBody,
} from "../validators/auth.validator.js";
import { createDefaultOtpDispatcher } from "./notification.service.js";
import type { OtpDispatcher } from "./notification.service.js";

export const OTP_TTL_MS = 15 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const DEFAULT_OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const GOOGLE_TOKENINFO_TIMEOUT_MS = 5_000;
const VALID_GOOGLE_ISSUERS = new Set([
  "https://accounts.google.com",
  "accounts.google.com",
]);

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

export interface GoogleIdentity {
  sub: string;
  email: string;
  fullName: string;
  emailVerified: boolean;
}

export type GoogleIdTokenVerifier = (
  idToken: string,
  expectedClientId: string,
) => Promise<GoogleIdentity>;

export interface AuthServiceOptions {
  nodeEnv?: Env["NODE_ENV"];
  jwtSecret?: string;
  jwtExpiresIn?: string;
  otpPepper?: string;
  otpDispatcher?: OtpDispatcher;
  otpResendCooldownMs?: number;
  googleClientId?: string;
  verifyGoogleIdToken?: GoogleIdTokenVerifier;
}

type DbClient = Prisma.TransactionClient | typeof prisma;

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

function mapSafeUserDto(record: SafeUserRecord): SafeUserDto {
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

async function getSafeUserWithMemberships(
  userId: string,
  db: DbClient = prisma,
): Promise<SafeUserDto | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: SAFE_USER_WITH_MEMBERSHIPS_SELECT,
  });
  return user ? mapSafeUserDto(user) : null;
}

function isPrismaUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

function createInvalidCredentialsError(): AppError {
  return new AppError({
    statusCode: 401,
    code: "INVALID_CREDENTIALS",
    message: "Invalid email or password",
  });
}

function createInvalidOrExpiredCodeError(message: string): AppError {
  return new AppError({
    statusCode: 400,
    code: "INVALID_OR_EXPIRED_CODE",
    message,
  });
}

function createMaxAttemptsError(): AppError {
  return new AppError({
    statusCode: 429,
    code: "OTP_MAX_ATTEMPTS_EXCEEDED",
    message:
      "Maximum verification attempts exceeded. Please request a new code.",
  });
}

export const defaultGoogleIdTokenVerifier: GoogleIdTokenVerifier = async (
  idToken,
  expectedClientId,
) => {
  const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;
  let data: Record<string, unknown>;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(GOOGLE_TOKENINFO_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new AppError({
        statusCode: 401,
        code: "INVALID_GOOGLE_TOKEN",
        message: "Invalid Google authentication token",
      });
    }

    const parsed: unknown = await response.json();
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new AppError({
        statusCode: 401,
        code: "INVALID_GOOGLE_TOKEN",
        message: "Invalid Google authentication token",
      });
    }

    data = parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError({
      statusCode: 401,
      code: "INVALID_GOOGLE_TOKEN",
      message: "Unable to verify Google authentication token",
    });
  }

  const iss = typeof data.iss === "string" ? data.iss.trim() : "";
  const aud = typeof data.aud === "string" ? data.aud : "";
  const sub = typeof data.sub === "string" ? data.sub.trim() : "";
  const email =
    typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
  const emailVerified =
    data.email_verified === true || data.email_verified === "true";
  const expSeconds =
    typeof data.exp === "string"
      ? Number.parseInt(data.exp, 10)
      : typeof data.exp === "number"
        ? data.exp
        : 0;
  const name =
    typeof data.name === "string" && data.name.trim().length >= 2
      ? data.name.trim().slice(0, 120)
      : (email.split("@")[0] ?? "MASAR User").slice(0, 120);

  if (
    !VALID_GOOGLE_ISSUERS.has(iss) ||
    aud !== expectedClientId ||
    !sub ||
    !email ||
    !emailVerified ||
    !Number.isFinite(expSeconds) ||
    expSeconds <= Math.floor(Date.now() / 1000)
  ) {
    throw new AppError({
      statusCode: 401,
      code: "INVALID_GOOGLE_TOKEN",
      message: "Invalid Google authentication token",
    });
  }

  return {
    sub,
    email,
    fullName: name,
    emailVerified,
  };
};

async function activatePendingInvitations(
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

export function createAuthService(options: AuthServiceOptions = {}) {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;
  const otpPepper = options.otpPepper ?? env.OTP_PEPPER;
  const otpDispatcher =
    options.otpDispatcher ?? createDefaultOtpDispatcher(nodeEnv);
  const otpResendCooldownMs =
    options.otpResendCooldownMs ?? DEFAULT_OTP_RESEND_COOLDOWN_MS;
  const googleClientId = options.googleClientId ?? env.GOOGLE_CLIENT_ID;
  const verifyGoogleIdToken =
    options.verifyGoogleIdToken ?? defaultGoogleIdTokenVerifier;

  async function signup(input: SignupBody): Promise<AuthSessionResult> {
    // Documented product UX tradeoff: returning 409 EMAIL_ALREADY_EXISTS is retained
    // for FE-INT-01 signup guidance and mitigated by IP + per-email rate limiting.
    const existing = await prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });

    if (existing) {
      throw new AppError({
        statusCode: 409,
        code: "EMAIL_ALREADY_EXISTS",
        message: "An account with this email already exists",
      });
    }

    const passwordHash = await hashPassword(input.password, nodeEnv);
    const otpCode = generateOtpCode();
    const tokenHash = hashOtpCode({
      purpose: "email_verification",
      email: input.email,
      code: otpCode,
      pepper: otpPepper,
    });
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    let createdUser: { id: string; email: string; tokenVersion: number };
    try {
      createdUser = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            fullName: input.fullName,
            email: input.email,
            phone: input.phone ?? null,
            passwordHash,
          },
          select: {
            id: true,
            email: true,
            tokenVersion: true,
          },
        });

        await tx.verificationToken.create({
          data: {
            userId: user.id,
            email: user.email,
            purpose: "email_verification",
            tokenHash,
            expiresAt,
          },
        });

        return user;
      });
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        throw new AppError({
          statusCode: 409,
          code: "EMAIL_ALREADY_EXISTS",
          message: "An account with this email already exists",
        });
      }
      throw err;
    }

    await otpDispatcher({
      email: createdUser.email,
      purpose: "email_verification",
      code: otpCode,
      expiresAt,
    });

    const userDto = await getSafeUserWithMemberships(createdUser.id);
    if (!userDto) {
      throw new AppError({
        statusCode: 500,
        jsendStatus: "error",
        code: "USER_LOAD_FAILED",
        message: "Failed to load created user account",
      });
    }

    const token = signAuthToken(
      { sub: createdUser.id, tokenVersion: createdUser.tokenVersion },
      { secret: jwtSecret, expiresIn: jwtExpiresIn },
    );

    return { token, user: userDto };
  }

  async function login(input: LoginBody): Promise<AuthSessionResult> {
    const user = await prisma.user.findUnique({
      where: { email: input.email },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        tokenVersion: true,
      },
    });

    const passwordValid = await verifyPassword(
      input.password,
      user?.passwordHash,
      nodeEnv,
    );

    if (!user || !passwordValid) {
      throw createInvalidCredentialsError();
    }

    const userDto = await getSafeUserWithMemberships(user.id);
    if (!userDto) {
      throw createInvalidCredentialsError();
    }

    const token = signAuthToken(
      { sub: user.id, tokenVersion: user.tokenVersion },
      { secret: jwtSecret, expiresIn: jwtExpiresIn },
    );

    return { token, user: userDto };
  }

  async function logout(userId: string): Promise<void> {
    await prisma.user.updateMany({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
  }

  async function getMe(userId: string): Promise<{ user: SafeUserDto }> {
    const userDto = await getSafeUserWithMemberships(userId);
    if (!userDto) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }
    return { user: userDto };
  }

  async function resendEmailVerification(
    userId: string,
  ): Promise<{ message: string; expiresAt: string }> {
    const dispatchPayload = await prisma.$transaction(async (tx) => {
      const lockedUsers = await tx.$queryRaw<
        Array<{ id: string; email: string; email_verified_at: Date | null }>
      >`SELECT id, email, email_verified_at FROM users WHERE id = ${userId}::uuid FOR UPDATE`;

      const user = lockedUsers[0];
      if (!user) {
        throw new AppError({
          statusCode: 401,
          code: "UNAUTHORIZED",
          message: "Authentication required",
        });
      }

      if (user.email_verified_at !== null) {
        throw new AppError({
          statusCode: 400,
          code: "EMAIL_ALREADY_VERIFIED",
          message: "Email address is already verified",
        });
      }

      const now = new Date();
      if (otpResendCooldownMs > 0) {
        const latestToken = await tx.verificationToken.findFirst({
          where: {
            userId: user.id,
            purpose: "email_verification",
          },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        });

        if (
          latestToken &&
          now.getTime() - latestToken.createdAt.getTime() < otpResendCooldownMs
        ) {
          throw new AppError({
            statusCode: 429,
            code: "OTP_RESEND_COOLDOWN",
            message: "Please wait before requesting a new verification code",
          });
        }
      }

      const otpCode = generateOtpCode();
      const tokenHash = hashOtpCode({
        purpose: "email_verification",
        email: user.email,
        code: otpCode,
        pepper: otpPepper,
      });
      const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

      await tx.verificationToken.updateMany({
        where: {
          userId: user.id,
          purpose: "email_verification",
          consumedAt: null,
        },
        data: { consumedAt: now },
      });

      await tx.verificationToken.create({
        data: {
          userId: user.id,
          email: user.email,
          purpose: "email_verification",
          tokenHash,
          expiresAt,
        },
      });

      return {
        email: user.email,
        code: otpCode,
        expiresAt,
      };
    });

    await otpDispatcher({
      email: dispatchPayload.email,
      purpose: "email_verification",
      code: dispatchPayload.code,
      expiresAt: dispatchPayload.expiresAt,
    });

    return {
      message: "Verification code sent",
      expiresAt: dispatchPayload.expiresAt.toISOString(),
    };
  }

  async function verifyEmail(
    userId: string,
    code: string,
  ): Promise<{ user: SafeUserDto }> {
    const now = new Date();
    const token = await prisma.verificationToken.findFirst({
      where: {
        userId,
        purpose: "email_verification",
        consumedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        tokenHash: true,
        attempts: true,
      },
    });

    if (!token) {
      throw createInvalidOrExpiredCodeError(
        "Verification code is invalid or has expired",
      );
    }

    if (token.attempts >= OTP_MAX_ATTEMPTS) {
      throw createMaxAttemptsError();
    }

    if (
      !verifyOtpCodeHash({
        purpose: "email_verification",
        email: token.email,
        code,
        expectedHash: token.tokenHash,
        pepper: otpPepper,
      })
    ) {
      const updated = await prisma.verificationToken.update({
        where: { id: token.id },
        data: { attempts: { increment: 1 } },
        select: { attempts: true },
      });

      if (updated.attempts >= OTP_MAX_ATTEMPTS) {
        throw createMaxAttemptsError();
      }
      throw createInvalidOrExpiredCodeError(
        "Verification code is invalid or has expired",
      );
    }

    const userDto = await prisma.$transaction(async (tx) => {
      // Acquire users lock before verification_tokens to keep a consistent lock order
      // across resendEmailVerification, verifyEmail, forgotPassword, resetPassword, and googleAuth.
      const lockedUsers = await tx.$queryRaw<
        Array<{ id: string; email: string; email_verified_at: Date | null }>
      >`SELECT id, email, email_verified_at FROM users WHERE id = ${userId}::uuid FOR UPDATE`;

      const userRecord = lockedUsers[0];
      if (!userRecord) {
        throw new AppError({
          statusCode: 401,
          code: "UNAUTHORIZED",
          message: "Authentication required",
        });
      }

      const consumedAt = new Date();
      const consumed = await tx.verificationToken.updateMany({
        where: {
          id: token.id,
          consumedAt: null,
          attempts: { lt: OTP_MAX_ATTEMPTS },
          expiresAt: { gt: consumedAt },
        },
        data: { consumedAt },
      });

      if (consumed.count !== 1) {
        throw createInvalidOrExpiredCodeError(
          "Verification code is invalid or has expired",
        );
      }

      await tx.verificationToken.updateMany({
        where: {
          userId,
          purpose: "email_verification",
          consumedAt: null,
        },
        data: { consumedAt },
      });

      if (userRecord.email_verified_at === null) {
        await tx.user.update({
          where: { id: userId },
          data: { emailVerifiedAt: consumedAt },
          select: { id: true },
        });
      }

      await activatePendingInvitations(
        tx,
        userId,
        userRecord.email,
        consumedAt,
      );

      const safeUser = await getSafeUserWithMemberships(userId, tx);
      if (!safeUser) {
        throw new AppError({
          statusCode: 401,
          code: "UNAUTHORIZED",
          message: "Authentication required",
        });
      }

      return safeUser;
    });

    return { user: userDto };
  }

  async function forgotPassword(email: string): Promise<{ message: string }> {
    const genericResponse = {
      message:
        "If an account with that email exists, a password reset code has been sent.",
    };

    const dispatchPayload = await prisma.$transaction(async (tx) => {
      const lockedUsers = await tx.$queryRaw<
        Array<{ id: string; email: string }>
      >`SELECT id, email FROM users WHERE email = ${email} FOR UPDATE`;

      const user = lockedUsers[0];
      if (!user) {
        return null;
      }

      const now = new Date();
      if (otpResendCooldownMs > 0) {
        const latestToken = await tx.verificationToken.findFirst({
          where: {
            userId: user.id,
            purpose: "password_reset",
          },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        });

        if (
          latestToken &&
          now.getTime() - latestToken.createdAt.getTime() < otpResendCooldownMs
        ) {
          return null;
        }
      }

      const otpCode = generateOtpCode();
      const tokenHash = hashOtpCode({
        purpose: "password_reset",
        email: user.email,
        code: otpCode,
        pepper: otpPepper,
      });
      const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

      await tx.verificationToken.updateMany({
        where: {
          email: user.email,
          purpose: "password_reset",
          consumedAt: null,
        },
        data: { consumedAt: now },
      });

      await tx.verificationToken.create({
        data: {
          userId: user.id,
          email: user.email,
          purpose: "password_reset",
          tokenHash,
          expiresAt,
        },
      });

      return {
        email: user.email,
        code: otpCode,
        expiresAt,
      };
    });

    if (dispatchPayload) {
      await otpDispatcher({
        email: dispatchPayload.email,
        purpose: "password_reset",
        code: dispatchPayload.code,
        expiresAt: dispatchPayload.expiresAt,
      });
    }

    return genericResponse;
  }

  async function resetPassword(
    input: ResetPasswordBody,
  ): Promise<{ message: string }> {
    const lookupNow = new Date();
    const token = await prisma.verificationToken.findFirst({
      where: {
        email: input.email,
        purpose: "password_reset",
        consumedAt: null,
        expiresAt: { gt: lookupNow },
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        userId: true,
        tokenHash: true,
        attempts: true,
        user: {
          select: {
            tokenVersion: true,
          },
        },
      },
    });

    if (!token || !token.userId || !token.user) {
      throw createInvalidOrExpiredCodeError(
        "Reset code is invalid or has expired",
      );
    }

    if (token.attempts >= OTP_MAX_ATTEMPTS) {
      throw createMaxAttemptsError();
    }

    if (
      !verifyOtpCodeHash({
        purpose: "password_reset",
        email: input.email,
        code: input.code,
        expectedHash: token.tokenHash,
        pepper: otpPepper,
      })
    ) {
      const updated = await prisma.verificationToken.update({
        where: { id: token.id },
        data: { attempts: { increment: 1 } },
        select: { attempts: true },
      });

      if (updated.attempts >= OTP_MAX_ATTEMPTS) {
        throw createMaxAttemptsError();
      }
      throw createInvalidOrExpiredCodeError(
        "Reset code is invalid or has expired",
      );
    }

    const targetUserId = token.userId;
    const expectedTokenVersion = token.user.tokenVersion;
    const newPasswordHash = await hashPassword(input.newPassword, nodeEnv);

    await prisma.$transaction(async (tx) => {
      // Acquire users lock before verification_tokens to prevent lock-order deadlocks
      // with concurrent forgotPassword requests.
      const lockedUsers = await tx.$queryRaw<
        Array<{ id: string }>
      >`SELECT id FROM users WHERE email = ${input.email} FOR UPDATE`;

      const lockedUser = lockedUsers[0];
      if (!lockedUser || lockedUser.id !== targetUserId) {
        throw createInvalidOrExpiredCodeError(
          "Reset code is invalid or has expired",
        );
      }

      const consumedAt = new Date();
      const consumed = await tx.verificationToken.updateMany({
        where: {
          id: token.id,
          consumedAt: null,
          attempts: { lt: OTP_MAX_ATTEMPTS },
          expiresAt: { gt: consumedAt },
        },
        data: { consumedAt },
      });

      if (consumed.count !== 1) {
        throw createInvalidOrExpiredCodeError(
          "Reset code is invalid or has expired",
        );
      }

      await tx.verificationToken.updateMany({
        where: {
          email: input.email,
          purpose: "password_reset",
          consumedAt: null,
        },
        data: { consumedAt },
      });

      const updatedUser = await tx.user.updateMany({
        where: {
          id: targetUserId,
          tokenVersion: expectedTokenVersion,
        },
        data: {
          passwordHash: newPasswordHash,
          tokenVersion: { increment: 1 },
        },
      });

      if (updatedUser.count !== 1) {
        throw new AppError({
          statusCode: 409,
          code: "PASSWORD_CHANGED_CONCURRENTLY",
          message:
            "Password or session state changed concurrently. Please request a new reset code.",
        });
      }
    });

    return {
      message: "Password has been reset successfully.",
    };
  }

  async function googleAuth(idToken: string): Promise<AuthSessionResult> {
    if (!googleClientId) {
      throw new AppError({
        statusCode: 501,
        jsendStatus: "fail",
        code: "GOOGLE_AUTH_NOT_CONFIGURED",
        message: "Google authentication is not configured on this server",
      });
    }

    const identity = await verifyGoogleIdToken(idToken, googleClientId);
    const normalizedSub = identity.sub.trim();
    const normalizedEmail = identity.email.trim().toLowerCase();

    if (
      identity.emailVerified !== true ||
      normalizedSub.length === 0 ||
      normalizedEmail.length === 0
    ) {
      throw new AppError({
        statusCode: 401,
        code: "INVALID_GOOGLE_TOKEN",
        message: "Google account email must be verified",
      });
    }

    const normalizedFullName =
      identity.fullName.trim().length >= 2
        ? identity.fullName.trim().slice(0, 120)
        : (normalizedEmail.split("@")[0] ?? "MASAR User").slice(0, 120);

    const runGoogleAuthTransaction = () =>
      prisma.$transaction(async (tx) => {
        const bySubRows = await tx.$queryRaw<
          Array<{
            id: string;
            email: string;
            email_verified_at: Date | null;
            token_version: number;
          }>
        >`SELECT id, email, email_verified_at, token_version FROM users WHERE google_sub = ${normalizedSub} FOR UPDATE`;

        const bySub = bySubRows[0];
        let user: {
          id: string;
          email: string;
          emailVerifiedAt: Date | null;
          tokenVersion: number;
        } | null = bySub
          ? {
              id: bySub.id,
              email: bySub.email,
              emailVerifiedAt: bySub.email_verified_at,
              tokenVersion: bySub.token_version,
            }
          : null;

        let byEmail:
          | {
              id: string;
              email: string;
              email_verified_at: Date | null;
              google_sub: string | null;
              token_version: number;
            }
          | undefined;

        if (!user) {
          const byEmailRows = await tx.$queryRaw<
            Array<{
              id: string;
              email: string;
              email_verified_at: Date | null;
              google_sub: string | null;
              token_version: number;
            }>
          >`SELECT id, email, email_verified_at, google_sub, token_version FROM users WHERE email = ${normalizedEmail} FOR UPDATE`;

          byEmail = byEmailRows[0];
        }

        const now = new Date();

        if (!user) {
          if (byEmail) {
            if (byEmail.google_sub && byEmail.google_sub !== normalizedSub) {
              throw new AppError({
                statusCode: 409,
                code: "GOOGLE_ACCOUNT_CONFLICT",
                message:
                  "This email is already linked to another Google account",
              });
            }

            if (byEmail.email_verified_at === null) {
              // Safe Verified Claim: neutralize any unverified local account squatter
              // by clearing passwordHash, revoking existing sessions, resetting
              // unverified profile fields, and consuming open OTP tokens.
              user = await tx.user.update({
                where: { id: byEmail.id },
                data: {
                  googleSub: normalizedSub,
                  emailVerifiedAt: now,
                  passwordHash: null,
                  tokenVersion: { increment: 1 },
                  fullName: normalizedFullName,
                  phone: null,
                },
                select: {
                  id: true,
                  email: true,
                  emailVerifiedAt: true,
                  tokenVersion: true,
                },
              });

              await tx.verificationToken.updateMany({
                where: {
                  OR: [{ userId: byEmail.id }, { email: byEmail.email }],
                  purpose: { in: ["email_verification", "password_reset"] },
                  consumedAt: null,
                },
                data: { consumedAt: now },
              });
            } else {
              user = await tx.user.update({
                where: { id: byEmail.id },
                data: {
                  googleSub: normalizedSub,
                },
                select: {
                  id: true,
                  email: true,
                  emailVerifiedAt: true,
                  tokenVersion: true,
                },
              });
            }
          } else {
            user = await tx.user.create({
              data: {
                email: normalizedEmail,
                fullName: normalizedFullName,
                googleSub: normalizedSub,
                emailVerifiedAt: now,
                passwordHash: null,
              },
              select: {
                id: true,
                email: true,
                emailVerifiedAt: true,
                tokenVersion: true,
              },
            });
          }
        }

        await activatePendingInvitations(tx, user.id, user.email, now);

        const userDto = await getSafeUserWithMemberships(user.id, tx);
        if (!userDto) {
          throw new AppError({
            statusCode: 500,
            jsendStatus: "error",
            code: "USER_LOAD_FAILED",
            message: "Failed to load user account",
          });
        }

        return {
          userDto,
          tokenVersion: user.tokenVersion,
        };
      });

    let result: { userDto: SafeUserDto; tokenVersion: number };
    try {
      result = await runGoogleAuthTransaction();
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        result = await runGoogleAuthTransaction();
      } else {
        throw err;
      }
    }

    const token = signAuthToken(
      { sub: result.userDto.id, tokenVersion: result.tokenVersion },
      { secret: jwtSecret, expiresIn: jwtExpiresIn },
    );

    return { token, user: result.userDto };
  }

  return {
    signup,
    login,
    logout,
    getMe,
    resendEmailVerification,
    verifyEmail,
    forgotPassword,
    resetPassword,
    googleAuth,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
