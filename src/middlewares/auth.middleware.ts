import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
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
      throw createAuthRequiredError();
    }

    req.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      emailVerifiedAt: user.emailVerifiedAt,
      createdAt: user.createdAt,
    };

    next();
  };
}

export const requireAuth: RequestHandler = createRequireAuthMiddleware();
