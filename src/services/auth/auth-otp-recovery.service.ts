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
  verifyOtpCodeHash,
} from "../../utils/crypto.js";
import type { SupportedEmailLocale } from "../../utils/email-sanitize.js";
import type { ResetPasswordBody } from "../../validators/auth.validator.js";
import { redactMailError } from "../mail/mail-transport.js";
import { createEmailDeliveryUnavailableError } from "../notification.service.js";
import type { OtpDispatcher } from "../notification.service.js";
import {
  activatePendingInvitations,
  createInvalidOrExpiredCodeError,
  createMaxAttemptsError,
  getSafeUserWithMemberships,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
} from "./auth-shared.js";
import type { SafeUserDto } from "./auth-shared.js";

export interface AuthOtpRecoveryActionsOptions {
  nodeEnv: Env["NODE_ENV"];
  otpPepper: string;
  otpDispatcher: OtpDispatcher;
  otpResendCooldownMs: number;
  protectedDemoEmails?: ReadonlySet<string>;
}

export function createAuthOtpRecoveryActions(
  options: AuthOtpRecoveryActionsOptions,
) {
  const { nodeEnv, otpPepper, otpDispatcher, otpResendCooldownMs } = options;
  const protectedDemoEmails = options.protectedDemoEmails ?? new Set<string>();

  async function dispatchOtp(
    payload: Parameters<OtpDispatcher>[0],
    meta: { userId?: string; throwOnError: boolean },
  ): Promise<void> {
    try {
      await otpDispatcher(payload);
    } catch (err) {
      console.error("[auth-mail]", {
        event: "auth_otp_dispatch_failed",
        purpose: payload.purpose,
        ...(meta.userId ? { userId: meta.userId } : {}),
        ...redactMailError(err),
      });
      if (meta.throwOnError) throw createEmailDeliveryUnavailableError();
    }
  }

  async function resendEmailVerification(
    userId: string,
    opts?: { locale?: SupportedEmailLocale },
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

      if (isProtectedDemoEmail(user.email, protectedDemoEmails)) {
        throw createDemoAccountRestrictedError(
          "Email verification resend is disabled for the shared portfolio demo account",
        );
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

    await dispatchOtp(
      {
        ...dispatchPayload,
        purpose: "email_verification",
        locale: opts?.locale,
      },
      { userId, throwOnError: true },
    );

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

  async function forgotPassword(
    email: string,
    opts?: { locale?: SupportedEmailLocale },
  ): Promise<{ message: string }> {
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

      // Protected demo accounts follow the same lookup shape as non-existing
      // accounts, but never generate tokens or trigger OTP/SMTP dispatch.
      if (isProtectedDemoEmail(user.email, protectedDemoEmails)) {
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
      // Await mail dispatch before returning the HTTP response so serverless runtimes
      // (e.g. Vercel) do not freeze the container mid-SMTP/TLS handshake.
      // dispatchOtp catches and logs failures when throwOnError is false so the
      // generic 200 anti-enumeration response is always preserved.
      await dispatchOtp(
        { ...dispatchPayload, purpose: "password_reset", locale: opts?.locale },
        { throwOnError: false },
      );
    }

    return genericResponse;
  }

  async function resetPassword(
    input: ResetPasswordBody,
  ): Promise<{ message: string }> {
    if (isProtectedDemoEmail(input.email, protectedDemoEmails)) {
      // Stay indistinguishable from a non-existing email or wrong code during
      // recovery; never look up, consume, or create a reset token.
      throw createInvalidOrExpiredCodeError(
        "Reset code is invalid or has expired",
      );
    }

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
        Array<{ id: string; email: string }>
      >`SELECT id, email FROM users WHERE email = ${input.email} FOR UPDATE`;

      const lockedUser = lockedUsers[0];
      if (
        !lockedUser ||
        lockedUser.id !== targetUserId ||
        isProtectedDemoEmail(lockedUser.email, protectedDemoEmails)
      ) {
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

  return {
    resendEmailVerification,
    verifyEmail,
    forgotPassword,
    resetPassword,
  };
}
