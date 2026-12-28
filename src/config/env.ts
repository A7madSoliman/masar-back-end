import dotenv from "dotenv";
import net from "node:net";
import path from "node:path";
import { z } from "zod";
import { parseDurationToMs } from "../utils/duration.js";

const isTestRuntime =
  process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);

dotenv.config({
  path: path.resolve(process.cwd(), isTestRuntime ? ".env.test" : ".env"),
  override: false,
  quiet: true,
});

const DEV_TEST_DEFAULT_OTP_PEPPER =
  "masar-dev-test-only-otp-pepper-replace-in-production-32b";

const PLACEHOLDER_OTP_PEPPERS = new Set([
  DEV_TEST_DEFAULT_OTP_PEPPER,
  "replace-with-at-least-32-random-otp-pepper-characters",
]);

const PLACEHOLDER_JWT_SECRETS = new Set([
  "replace-with-at-least-32-random-characters-in-your-env",
  "ci-only-masar-jwt-secret-key-never-used-in-production",
]);

const MAX_TRUST_PROXY_HOPS = 10;

const TRUSTED_PROXY_PRESETS = new Set(["loopback", "linklocal", "uniquelocal"]);

export type TrustProxySetting = false | number | string;

function isWeakOrPlaceholderSecret(
  value: string,
  knownPlaceholders: ReadonlySet<string>,
): boolean {
  const trimmed = value.trim();
  const lowered = trimmed.toLowerCase();
  if (knownPlaceholders.has(lowered) || lowered.startsWith("replace-with")) {
    return true;
  }
  return new Set(trimmed).size < 6;
}

function isValidProxyToken(token: string): boolean {
  const lowered = token.toLowerCase();
  if (TRUSTED_PROXY_PRESETS.has(lowered)) {
    return true;
  }

  const slashIndex = token.indexOf("/");
  if (slashIndex === -1) {
    return net.isIP(token) !== 0;
  }

  const address = token.slice(0, slashIndex);
  const prefixText = token.slice(slashIndex + 1);
  if (!/^\d+$/.test(prefixText)) {
    return false;
  }

  const ipVersion = net.isIP(address);
  if (ipVersion === 0) {
    return false;
  }

  const prefix = Number.parseInt(prefixText, 10);
  // Reject trust-all CIDR prefixes (/0 such as 0.0.0.0/0 or ::/0).
  return ipVersion === 4
    ? prefix >= 1 && prefix <= 32
    : prefix >= 1 && prefix <= 128;
}

export function parseTrustProxyValue(raw: unknown): TrustProxySetting {
  if (raw === undefined || raw === null || raw === false) {
    return false;
  }

  if (raw === true) {
    throw new Error(
      'TRUST_PROXY cannot be true; use "false", a hop count (1-10), or trusted proxy subnets (e.g. "loopback")',
    );
  }

  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 0 || raw > MAX_TRUST_PROXY_HOPS) {
      throw new Error(
        `TRUST_PROXY numeric hop count must be an integer between 0 and ${MAX_TRUST_PROXY_HOPS}`,
      );
    }
    return raw === 0 ? false : raw;
  }

  if (typeof raw !== "string") {
    throw new Error("TRUST_PROXY must be a valid trust proxy setting");
  }

  const trimmed = raw.trim();
  const lowered = trimmed.toLowerCase();
  if (trimmed === "" || lowered === "false" || trimmed === "0") {
    return false;
  }

  if (lowered === "true") {
    throw new Error(
      'TRUST_PROXY cannot be "true"; use "false", a hop count (1-10), or trusted proxy subnets (e.g. "loopback")',
    );
  }

  if (/^[1-9]\d*$/.test(trimmed)) {
    const hops = Number(trimmed);
    if (
      !Number.isSafeInteger(hops) ||
      hops < 1 ||
      hops > MAX_TRUST_PROXY_HOPS
    ) {
      throw new Error(
        `TRUST_PROXY hop count must be an integer between 1 and ${MAX_TRUST_PROXY_HOPS}`,
      );
    }
    return hops;
  }

  const parts = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0 || !parts.every(isValidProxyToken)) {
    throw new Error(
      'TRUST_PROXY must be "false", a hop count (e.g. "1"), or comma-separated trusted proxy tokens/IPs/CIDRs',
    );
  }

  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      return TRUSTED_PROXY_PRESETS.has(lower) ? lower : part;
    })
    .join(",");
}

const trustProxySchema = z
  .unknown()
  .optional()
  .transform((value, ctx) => {
    try {
      return parseTrustProxyValue(value);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message:
          error instanceof Error
            ? error.message
            : "Invalid TRUST_PROXY configuration",
      });
      return z.NEVER;
    }
  });

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL is required")
      .refine(
        (value) =>
          value.startsWith("postgresql://") || value.startsWith("postgres://"),
        "DATABASE_URL must be a PostgreSQL connection string",
      ),
    FRONTEND_ORIGIN: z
      .string()
      .trim()
      .pipe(z.url("FRONTEND_ORIGIN must be a valid URL"))
      .superRefine((value, ctx) => {
        let parsed: URL;
        try {
          parsed = new URL(value);
        } catch {
          ctx.addIssue({
            code: "custom",
            message: "FRONTEND_ORIGIN must be a valid URL",
          });
          return;
        }

        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          ctx.addIssue({
            code: "custom",
            message: "FRONTEND_ORIGIN must use http or https",
          });
        }

        if (parsed.username !== "" || parsed.password !== "") {
          ctx.addIssue({
            code: "custom",
            message: "FRONTEND_ORIGIN must not include credentials",
          });
        }

        if (
          parsed.pathname !== "/" ||
          parsed.search !== "" ||
          parsed.hash !== "" ||
          value.includes("?") ||
          value.includes("#")
        ) {
          ctx.addIssue({
            code: "custom",
            message:
              "FRONTEND_ORIGIN must be a bare origin without path, query, or hash",
          });
        }
      })
      .transform((value) => new URL(value).origin),
    JWT_SECRET: z
      .string()
      .min(32, "JWT_SECRET must be at least 32 characters long"),
    JWT_EXPIRES_IN: z
      .string()
      .trim()
      .default("7d")
      .refine(
        (value) => parseDurationToMs(value) !== undefined,
        'JWT_EXPIRES_IN must be a positive duration with unit (e.g. "15m", "12h", "7d")',
      ),
    COOKIE_NAME: z.string().min(1).default("masar_session"),
    OTP_PEPPER: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      z
        .string()
        .min(32, "OTP_PEPPER must be at least 32 characters long")
        .optional(),
    ),
    TRUST_PROXY: trustProxySchema,
    GOOGLE_CLIENT_ID: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      z.string().trim().min(1).optional(),
    ),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      if (isWeakOrPlaceholderSecret(data.JWT_SECRET, PLACEHOLDER_JWT_SECRETS)) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_SECRET"],
          message:
            "JWT_SECRET cannot be a placeholder or low-entropy value in production",
        });
      }

      if (new URL(data.FRONTEND_ORIGIN).protocol !== "https:") {
        ctx.addIssue({
          code: "custom",
          path: ["FRONTEND_ORIGIN"],
          message: "FRONTEND_ORIGIN must use https:// in production",
        });
      }

      if (!data.OTP_PEPPER) {
        ctx.addIssue({
          code: "custom",
          path: ["OTP_PEPPER"],
          message:
            "OTP_PEPPER is required in production and must be at least 32 characters long",
        });
      } else if (
        isWeakOrPlaceholderSecret(data.OTP_PEPPER, PLACEHOLDER_OTP_PEPPERS)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["OTP_PEPPER"],
          message:
            "OTP_PEPPER cannot be a placeholder or low-entropy value in production",
        });
      }
    }
  })
  .transform((data) => ({
    ...data,
    OTP_PEPPER: data.OTP_PEPPER ?? DEV_TEST_DEFAULT_OTP_PEPPER,
  }));

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const flattened = z.flattenError(parsed.error);
    console.error("Invalid environment configuration:", flattened.fieldErrors);
    throw new Error("Environment validation failed. Check required variables.");
  }
  return parsed.data;
}

export const env: Env = loadEnv();
