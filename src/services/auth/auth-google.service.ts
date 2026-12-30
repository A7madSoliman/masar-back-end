import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import {
  createDemoAccountRestrictedError,
  isProtectedDemoEmail,
} from "../../utils/demo-account.js";
import { signAuthToken } from "../../utils/jwt.js";
import {
  activatePendingInvitations,
  getSafeUserWithMemberships,
  isPrismaUniqueConstraintError,
} from "./auth-shared.js";
import type { AuthSessionResult, SafeUserDto } from "./auth-shared.js";

const GOOGLE_TOKENINFO_TIMEOUT_MS = 5_000;
const VALID_GOOGLE_ISSUERS = new Set([
  "https://accounts.google.com",
  "accounts.google.com",
]);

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

export interface GoogleAuthActionOptions {
  jwtSecret: string;
  jwtExpiresIn: string;
  googleClientId?: string;
  verifyGoogleIdToken: GoogleIdTokenVerifier;
  protectedDemoEmails?: ReadonlySet<string>;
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

export function createGoogleAuthAction(options: GoogleAuthActionOptions) {
  const { jwtSecret, jwtExpiresIn, googleClientId, verifyGoogleIdToken } =
    options;
  const protectedDemoEmails = options.protectedDemoEmails ?? new Set<string>();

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

    if (isProtectedDemoEmail(normalizedEmail, protectedDemoEmails)) {
      throw createDemoAccountRestrictedError(
        "Google sign-in is disabled for the shared portfolio demo account",
      );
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
        if (bySub && isProtectedDemoEmail(bySub.email, protectedDemoEmails)) {
          throw createDemoAccountRestrictedError(
            "Google sign-in is disabled for the shared portfolio demo account",
          );
        }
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
    googleAuth,
  };
}
