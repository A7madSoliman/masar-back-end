import type { Env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import {
  createDemoAccountRestrictedError,
  isProtectedDemoEmail,
} from "../../utils/demo-account.js";
import {
  generateOtpCode,
  hashOtpCode,
  hashPassword,
  verifyPassword,
} from "../../utils/crypto.js";
import { signAuthToken } from "../../utils/jwt.js";
import type { SupportedEmailLocale } from "../../utils/email-sanitize.js";
import type { LoginBody, SignupBody } from "../../validators/auth.validator.js";
import { redactMailError } from "../mail/mail-transport.js";
import type { OtpDispatcher } from "../notification.service.js";
import {
  createInvalidCredentialsError,
  getSafeUserWithMemberships,
  isPrismaUniqueConstraintError,
  OTP_TTL_MS,
} from "./auth-shared.js";
import type { AuthSessionResult, SafeUserDto } from "./auth-shared.js";

export interface AuthCredentialsActionsOptions {
  nodeEnv: Env["NODE_ENV"];
  jwtSecret: string;
  jwtExpiresIn: string;
  otpPepper: string;
  otpDispatcher: OtpDispatcher;
  protectedDemoEmails?: ReadonlySet<string>;
}

export function createAuthCredentialsActions(
  options: AuthCredentialsActionsOptions,
) {
  const { nodeEnv, jwtSecret, jwtExpiresIn, otpPepper, otpDispatcher } =
    options;
  const protectedDemoEmails = options.protectedDemoEmails ?? new Set<string>();

  async function signup(
    input: SignupBody,
    options?: { locale?: SupportedEmailLocale },
  ): Promise<AuthSessionResult> {
    if (isProtectedDemoEmail(input.email, protectedDemoEmails)) {
      throw createDemoAccountRestrictedError(
        "Signing up with a protected portfolio demo email is not permitted",
      );
    }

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

    try {
      await otpDispatcher({
        email: createdUser.email,
        purpose: "email_verification",
        code: otpCode,
        expiresAt,
        locale: options?.locale,
      });
    } catch (err) {
      console.error("[auth-mail]", {
        event: "auth_otp_dispatch_failed",
        purpose: "email_verification",
        userId: createdUser.id,
        ...redactMailError(err),
      });
    }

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
    if (protectedDemoEmails.size > 0) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      if (isProtectedDemoEmail(user?.email, protectedDemoEmails)) {
        // Skip tokenVersion increment for shared demo accounts so one visitor
        // signing out only clears their own cookie without kicking out others.
        return;
      }
    }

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

  return {
    signup,
    login,
    logout,
    getMe,
  };
}
