import dotenv from "dotenv";
import path from "node:path";
import { z } from "zod";

const isTestRuntime =
  process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);

dotenv.config({
  path: path.resolve(process.cwd(), isTestRuntime ? ".env.test" : ".env"),
  override: false,
  quiet: true,
});

const envSchema = z.object({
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
    .url("FRONTEND_ORIGIN must be a valid URL")
    .refine(
      (value) => value.startsWith("http://") || value.startsWith("https://"),
      "FRONTEND_ORIGIN must use http or https",
    ),
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be at least 32 characters long"),
  JWT_EXPIRES_IN: z.string().min(1).default("7d"),
  COOKIE_NAME: z.string().min(1).default("masar_session"),
  GOOGLE_CLIENT_ID: z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
});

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
