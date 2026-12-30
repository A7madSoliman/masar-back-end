import dotenv from "dotenv";
import net from "node:net";
import path from "node:path";
import { z } from "zod";
import { parseProtectedDemoEmails } from "../utils/demo-account.js";
import { parseDurationToMs } from "../utils/duration.js";
import {
  hasHeaderControlChars,
  isValidEmailFrom,
} from "../utils/email-sanitize.js";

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

const PLACEHOLDER_SMTP_PASSWORDS = new Set([
  "replace-with-smtp-password",
  "smtp-password",
  "changeme",
  "password",
  "password123",
]);

const DEFAULT_EMAIL_FROM = "MASAR <no-reply@masar.local>";
const DEFAULT_INQUIRY_NOTIFY_EMAIL = "concierge@masar.local";

function emptyStringToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

const optionalTrimmedString = z.preprocess(
  emptyStringToUndefined,
  z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) => !hasHeaderControlChars(value),
      "Value cannot contain control characters",
    )
    .optional(),
);

const optionalBooleanString = z.preprocess(
  (value) => {
    if (typeof value !== "string") {
      return value;
    }
    const normalized = value.trim().toLowerCase();
    return normalized === "" ? undefined : normalized;
  },
  z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) =>
      typeof value === "boolean" ? value : value === "true",
    )
    .optional(),
);

const optionalNormalizedEmail = z.preprocess(
  emptyStringToUndefined,
  z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email("Must be a valid email address"))
    .optional(),
);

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

const protectedDemoEmailsSchema = z
  .preprocess(emptyStringToUndefined, z.string().optional())
  .transform((value, ctx): ReadonlySet<string> => {
    try {
      return parseProtectedDemoEmails(value);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message:
          error instanceof Error
            ? error.message
            : "Invalid PROTECTED_DEMO_EMAILS configuration",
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
      emptyStringToUndefined,
      z.string().trim().min(1).optional(),
    ),
    EMAIL_PROVIDER: z.preprocess(
      emptyStringToUndefined,
      z.enum(["console", "smtp"]).default("console"),
    ),
    SMTP_HOST: optionalTrimmedString,
    SMTP_PORT: z.preprocess(
      emptyStringToUndefined,
      z.coerce.number().int().min(1).max(65535).default(587),
    ),
    SMTP_SECURE: optionalBooleanString,
    SMTP_USER: optionalTrimmedString,
    SMTP_PASS: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      z
        .string()
        .min(1)
        .refine(
          (value) => !hasHeaderControlChars(value),
          "SMTP_PASS cannot contain control characters",
        )
        .optional(),
    ),
    SMTP_TIMEOUT_MS: z.preprocess(
      emptyStringToUndefined,
      z.coerce.number().int().min(1000).max(60000).default(10000),
    ),
    EMAIL_FROM: z.preprocess(
      emptyStringToUndefined,
      z
        .string()
        .trim()
        .refine(
          isValidEmailFrom,
          'EMAIL_FROM must be a valid email or "Display Name <email@domain>"',
        )
        .optional(),
    ),
    INQUIRY_NOTIFY_EMAIL: optionalNormalizedEmail,
    INQUIRY_CORPORATE_EMAIL: optionalNormalizedEmail,
    PROTECTED_DEMO_EMAILS: protectedDemoEmailsSchema,
  })
  .superRefine((data, ctx) => {
    if (data.EMAIL_PROVIDER === "smtp") {
      if (!data.SMTP_HOST) {
        ctx.addIssue({
          code: "custom",
          path: ["SMTP_HOST"],
          message: "SMTP_HOST is required when EMAIL_PROVIDER is smtp",
        });
      }

      if (!data.EMAIL_FROM) {
        ctx.addIssue({
          code: "custom",
          path: ["EMAIL_FROM"],
          message: "EMAIL_FROM is required when EMAIL_PROVIDER is smtp",
        });
      }

      if (!data.INQUIRY_NOTIFY_EMAIL) {
        ctx.addIssue({
          code: "custom",
          path: ["INQUIRY_NOTIFY_EMAIL"],
          message:
            "INQUIRY_NOTIFY_EMAIL is required when EMAIL_PROVIDER is smtp",
        });
      }

      const hasUser = Boolean(data.SMTP_USER);
      const hasPass = Boolean(data.SMTP_PASS);
      if (hasUser !== hasPass) {
        ctx.addIssue({
          code: "custom",
          path: [hasUser ? "SMTP_PASS" : "SMTP_USER"],
          message: "SMTP_USER and SMTP_PASS must be configured together",
        });
      }

      if (data.NODE_ENV === "production") {
        if (!hasUser || !hasPass) {
          ctx.addIssue({
            code: "custom",
            path: [!hasUser ? "SMTP_USER" : "SMTP_PASS"],
            message:
              "SMTP_USER and SMTP_PASS are required in production when EMAIL_PROVIDER is smtp",
          });
        } else if (
          data.SMTP_PASS &&
          isWeakOrPlaceholderSecret(data.SMTP_PASS, PLACEHOLDER_SMTP_PASSWORDS)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["SMTP_PASS"],
            message:
              "SMTP_PASS cannot be a placeholder or low-entropy value in production",
          });
        }
      }
    }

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
    SMTP_SECURE: data.SMTP_SECURE ?? data.SMTP_PORT === 465,
    EMAIL_FROM: data.EMAIL_FROM ?? DEFAULT_EMAIL_FROM,
    INQUIRY_NOTIFY_EMAIL:
      data.INQUIRY_NOTIFY_EMAIL ?? DEFAULT_INQUIRY_NOTIFY_EMAIL,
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
