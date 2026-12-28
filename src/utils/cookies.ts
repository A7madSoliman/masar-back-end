import type { CookieOptions, Response } from "express";
import { env } from "../config/env.js";
import { parseDurationToMs } from "./duration.js";

export { parseDurationToMs };

export function getAuthCookieOptions(options: {
  isProduction: boolean;
  maxAgeMs?: number;
}): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: options.isProduction,
    path: "/",
    ...(options.maxAgeMs !== undefined ? { maxAge: options.maxAgeMs } : {}),
  };
}

export function setAuthCookie(
  res: Response,
  token: string,
  options: {
    isProduction?: boolean;
    cookieName?: string;
    expiresIn?: string;
    persistent?: boolean;
  } = {},
): void {
  const isProduction = options.isProduction ?? env.NODE_ENV === "production";
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const persistent = options.persistent ?? true;
  const expiresIn = options.expiresIn ?? env.JWT_EXPIRES_IN;
  const maxAgeMs = persistent ? parseDurationToMs(expiresIn) : undefined;

  res.cookie(
    cookieName,
    token,
    getAuthCookieOptions({ isProduction, maxAgeMs }),
  );
}

export function clearAuthCookie(
  res: Response,
  options: {
    isProduction?: boolean;
    cookieName?: string;
  } = {},
): void {
  const isProduction = options.isProduction ?? env.NODE_ENV === "production";
  const cookieName = options.cookieName ?? env.COOKIE_NAME;

  res.clearCookie(cookieName, getAuthCookieOptions({ isProduction }));
}
