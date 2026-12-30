import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type {} from "../types/express.js";
import { jsendFail } from "../utils/jsend.js";

export interface RateLimiterOverrides {
  windowMs?: number;
  limit?: number;
  message?: string;
}

export interface CreateRateLimiterOptions {
  enabled: boolean;
  windowMs: number;
  limit: number;
  message?: string;
}

export type AccountRateLimitKeySource = "bodyEmail" | "authUser";

export interface CreateAccountRateLimiterOptions extends CreateRateLimiterOptions {
  scope: string;
  keySource: AccountRateLimitKeySource;
}

const MAX_NORMALIZED_EMAIL_KEY_LENGTH = 254;

function extractNormalizedEmailKey(req: Request): string | null {
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }

  const rawEmail = (body as Record<string, unknown>).email;
  if (typeof rawEmail !== "string") {
    return null;
  }

  const normalized = rawEmail.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return normalized.slice(0, MAX_NORMALIZED_EMAIL_KEY_LENGTH);
}

function extractAuthenticatedUserKey(req: Request): string | null {
  const userId = req.user?.id;
  if (typeof userId !== "string") {
    return null;
  }
  const trimmed = userId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createRateLimiter(
  options: CreateRateLimiterOptions,
): RequestHandler {
  if (!options.enabled) {
    return (_req: Request, _res: Response, next: NextFunction) => next();
  }

  const message =
    options.message ?? "Too many requests. Please try again later.";

  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    // Explicit IPv6-safe IP keying (subnet /56 bucket via ipKeyGenerator).
    keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? ""),
    handler: (_req: Request, res: Response) => {
      res.status(429).json(
        jsendFail({
          code: "RATE_LIMIT_EXCEEDED",
          message,
        }),
      );
    },
  });
}

export function createAccountRateLimiter(
  options: CreateAccountRateLimiterOptions,
): RequestHandler {
  if (!options.enabled) {
    return (_req: Request, _res: Response, next: NextFunction) => next();
  }

  const message =
    options.message ?? "Too many requests. Please try again later.";

  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
      const accountKey =
        options.keySource === "authUser"
          ? extractAuthenticatedUserKey(req)
          : extractNormalizedEmailKey(req);
      if (accountKey) {
        return `acct:${options.scope}:${accountKey}`;
      }
      return `ip:${options.scope}:${ipKeyGenerator(req.ip ?? "")}`;
    },
    handler: (_req: Request, res: Response) => {
      res.status(429).json(
        jsendFail({
          code: "RATE_LIMIT_EXCEEDED",
          message,
        }),
      );
    },
  });
}

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

export function createBaselineRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 200,
    message: overrides.message ?? "Too many requests. Please try again later.",
  });
}

export function createHealthRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 600,
    message:
      overrides.message ??
      "Too many health check requests. Please try again later.",
  });
}

export function createAuthMutationRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 15,
    message:
      overrides.message ??
      "Too many authentication attempts. Please try again later.",
  });
}

export function createAuthAccountRateLimiter(
  enabled: boolean,
  scope: string,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createAccountRateLimiter({
    enabled,
    scope,
    keySource: "bodyEmail",
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 10,
    message:
      overrides.message ??
      "Too many authentication attempts. Please try again later.",
  });
}

export function createOtpRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 10,
    message:
      overrides.message ??
      "Too many verification requests. Please try again later.",
  });
}

export function createOtpAccountRateLimiter(
  enabled: boolean,
  scope: string,
  keySource: AccountRateLimitKeySource,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createAccountRateLimiter({
    enabled,
    scope,
    keySource,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 10,
    message:
      overrides.message ??
      "Too many verification requests. Please try again later.",
  });
}

export function createBookingHoldRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 30,
    message:
      overrides.message ??
      "Too many booking hold requests. Please try again later.",
  });
}

export function createBookingPaymentRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 30,
    message:
      overrides.message ?? "Too many payment attempts. Please try again later.",
  });
}

export function createCorporateInviteRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 20,
    message:
      overrides.message ??
      "Too many corporate invitation requests. Please try again later.",
  });
}

export function createCorporateInviteAcceptRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 15,
    message:
      overrides.message ??
      "Too many invitation acceptance attempts. Please try again later.",
  });
}

export function createCorporateInviteAcceptAccountRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createAccountRateLimiter({
    enabled,
    scope: "corporate-invite-accept",
    keySource: "authUser",
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 10,
    message:
      overrides.message ??
      "Too many invitation acceptance attempts. Please try again later.",
  });
}

export function createInquiryRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createRateLimiter({
    enabled,
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 5,
    message:
      overrides.message ??
      "Too many inquiry submissions. Please try again later.",
  });
}

export function createInquiryEmailRateLimiter(
  enabled: boolean,
  overrides: RateLimiterOverrides = {},
): RequestHandler {
  return createAccountRateLimiter({
    enabled,
    scope: "inquiries",
    keySource: "bodyEmail",
    windowMs: overrides.windowMs ?? DEFAULT_WINDOW_MS,
    limit: overrides.limit ?? 3,
    message:
      overrides.message ??
      "Too many inquiry submissions for this email. Please try again later.",
  });
}
