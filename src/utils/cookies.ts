import type { CookieOptions, Response } from "express";
import { env } from "../config/env.js";

const UNIT_TO_MS: Record<string, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

export function parseDurationToMs(duration: string): number | undefined {
  const trimmed = duration.trim();
  const match = /^(\d+)\s*([smhd])?$/i.exec(trimmed);
  if (!match) {
    return undefined;
  }
  const amountText = match[1];
  if (!amountText) {
    return undefined;
  }
  const amount = Number.parseInt(amountText, 10);
  if (!Number.isFinite(amount) || amount <= 0) {
    return undefined;
  }
  const unit = (match[2] ?? "s").toLowerCase();
  const multiplier = UNIT_TO_MS[unit];
  if (!multiplier) {
    return undefined;
  }
  return amount * multiplier;
}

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
