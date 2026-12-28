import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { AuthenticatedUser } from "../types/express.js";
import { AppError } from "../utils/app-error.js";
import { verifyAuthToken } from "../utils/jwt.js";

export interface RequireAuthOptions {
  cookieName?: string;
  jwtSecret?: string;
}

function createAuthRequiredError(): AppError {
  return new AppError({
    statusCode: 401,
    code: "UNAUTHORIZED",
    message: "Authentication required",
  });
}

async function resolveAuthenticatedUser(
  rawToken: string,
  jwtSecret: string,
): Promise<AuthenticatedUser | null> {
  const payload = verifyAuthToken(rawToken, { secret: jwtSecret });

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: {
      id: true,
      email: true,
      fullName: true,
      phone: true,
      emailVerifiedAt: true,
      tokenVersion: true,
      createdAt: true,
    },
  });

  if (!user || user.tokenVersion !== payload.tokenVersion) {
    return null;
  }

  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    emailVerifiedAt: user.emailVerifiedAt,
    createdAt: user.createdAt,
  };
}

export function createRequireAuthMiddleware(
  options: RequireAuthOptions = {},
): RequestHandler {
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;

  return async (req, _res, next) => {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const rawToken = cookies?.[cookieName];

    if (typeof rawToken !== "string" || rawToken.trim().length === 0) {
      throw createAuthRequiredError();
    }

    const user = await resolveAuthenticatedUser(rawToken, jwtSecret);
    if (!user) {
      throw createAuthRequiredError();
    }

    req.user = user;
    next();
  };
}

export function createOptionalAuthMiddleware(
  options: RequireAuthOptions = {},
): RequestHandler {
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;

  return async (req, _res, next) => {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const rawToken = cookies?.[cookieName];

    if (typeof rawToken !== "string" || rawToken.trim().length === 0) {
      req.user = undefined;
      next();
      return;
    }

    try {
      const user = await resolveAuthenticatedUser(rawToken, jwtSecret);
      req.user = user ?? undefined;
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 401) {
        req.user = undefined;
      } else {
        throw err;
      }
    }

    next();
  };
}

export const requireAuth: RequestHandler = createRequireAuthMiddleware();
export const optionalAuth: RequestHandler = createOptionalAuthMiddleware();
