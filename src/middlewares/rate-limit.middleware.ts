import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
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

export function createRateLimiter(
  options: CreateRateLimiterOptions,
): RequestHandler {
  if (!options.enabled) {
    return (_req, _res, next) => next();
  }

  const message =
    options.message ?? "Too many requests. Please try again later.";

  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => {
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
