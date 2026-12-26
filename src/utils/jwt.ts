import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";
import { env } from "../config/env.js";
import { AppError } from "./app-error.js";

export interface AuthTokenPayload {
  sub: string;
  tokenVersion: number;
}

export interface SignAuthTokenOptions {
  secret?: string;
  expiresIn?: string;
}

export interface VerifyAuthTokenOptions {
  secret?: string;
}

function createUnauthorizedError(): AppError {
  return new AppError({
    statusCode: 401,
    code: "UNAUTHORIZED",
    message: "Invalid or expired authentication token",
  });
}

export function signAuthToken(
  payload: AuthTokenPayload,
  options: SignAuthTokenOptions = {},
): string {
  const secret = options.secret ?? env.JWT_SECRET;
  const expiresIn = (options.expiresIn ??
    env.JWT_EXPIRES_IN) as SignOptions["expiresIn"];

  return jwt.sign({ tokenVersion: payload.tokenVersion }, secret, {
    subject: payload.sub,
    expiresIn,
    algorithm: "HS256",
  });
}

export function verifyAuthToken(
  token: string,
  options: VerifyAuthTokenOptions = {},
): AuthTokenPayload {
  const secret = options.secret ?? env.JWT_SECRET;

  let decoded: unknown;
  try {
    decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
  } catch {
    throw createUnauthorizedError();
  }

  if (typeof decoded !== "object" || decoded === null) {
    throw createUnauthorizedError();
  }

  const candidate = decoded as { sub?: unknown; tokenVersion?: unknown };
  if (
    typeof candidate.sub !== "string" ||
    candidate.sub.trim().length === 0 ||
    typeof candidate.tokenVersion !== "number" ||
    !Number.isInteger(candidate.tokenVersion) ||
    candidate.tokenVersion < 0
  ) {
    throw createUnauthorizedError();
  }

  return {
    sub: candidate.sub,
    tokenVersion: candidate.tokenVersion,
  };
}
