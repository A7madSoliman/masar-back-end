import bcrypt from "bcrypt";
import crypto from "node:crypto";
import { env } from "../config/env.js";
import type { Env } from "../config/env.js";

const TEST_BCRYPT_ROUNDS = 4;
const DEFAULT_BCRYPT_ROUNDS = 12;
const DUMMY_PASSWORD_SECRET = "masar-constant-time-dummy-secret";

const dummyHashCache = new Map<number, Promise<string>>();

export function getBcryptRounds(
  nodeEnv: Env["NODE_ENV"] = env.NODE_ENV,
): number {
  return nodeEnv === "test" ? TEST_BCRYPT_ROUNDS : DEFAULT_BCRYPT_ROUNDS;
}

function getDummyPasswordHash(rounds: number): Promise<string> {
  const existing = dummyHashCache.get(rounds);
  if (existing) {
    return existing;
  }
  const created = bcrypt.hash(DUMMY_PASSWORD_SECRET, rounds);
  dummyHashCache.set(rounds, created);
  return created;
}

export async function hashPassword(
  plain: string,
  nodeEnv: Env["NODE_ENV"] = env.NODE_ENV,
): Promise<string> {
  return bcrypt.hash(plain, getBcryptRounds(nodeEnv));
}

export async function verifyPassword(
  plain: string,
  hash: string | null | undefined,
  nodeEnv: Env["NODE_ENV"] = env.NODE_ENV,
): Promise<boolean> {
  if (!hash) {
    const dummyHash = await getDummyPasswordHash(getBcryptRounds(nodeEnv));
    await bcrypt.compare(plain, dummyHash);
    return false;
  }
  return bcrypt.compare(plain, hash);
}

export function generateOtpCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function generateRandomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export function verifyTokenHash(raw: string, expectedHash: string): boolean {
  const computedHex = hashToken(raw);
  const computedBuffer = Buffer.from(computedHex, "hex");
  const expectedBuffer = Buffer.from(expectedHash, "hex");
  if (
    expectedBuffer.length === 0 ||
    computedBuffer.length !== expectedBuffer.length
  ) {
    return false;
  }
  return crypto.timingSafeEqual(computedBuffer, expectedBuffer);
}

export interface OtpHashInput {
  purpose: string;
  email: string;
  code: string;
  pepper?: string;
}

export function hashOtpCode(input: OtpHashInput): string {
  const pepper = input.pepper ?? env.OTP_PEPPER;
  const normalizedEmail = input.email.trim().toLowerCase();
  const message = `${input.purpose}:${normalizedEmail}:${input.code}`;
  return crypto.createHmac("sha256", pepper).update(message).digest("hex");
}

export function verifyOtpCodeHash(
  input: OtpHashInput & { expectedHash: string },
): boolean {
  if (!/^[0-9a-f]{64}$/i.test(input.expectedHash)) {
    return false;
  }
  const computedHex = hashOtpCode(input);
  const computedBuffer = Buffer.from(computedHex, "hex");
  const expectedBuffer = Buffer.from(input.expectedHash, "hex");
  if (computedBuffer.length !== expectedBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(computedBuffer, expectedBuffer);
}

export interface CorporateInviteTokenHashInput {
  email: string;
  token: string;
  pepper?: string;
}

export function hashCorporateInviteToken(
  input: CorporateInviteTokenHashInput,
): string {
  const pepper = input.pepper ?? env.OTP_PEPPER;
  const normalizedEmail = input.email.trim().toLowerCase();
  const normalizedToken = input.token.trim().toLowerCase();
  const message = `corporate_invite:${normalizedEmail}:${normalizedToken}`;
  return crypto.createHmac("sha256", pepper).update(message).digest("hex");
}
