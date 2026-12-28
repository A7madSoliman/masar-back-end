import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";

export const HEALTH_CHECK_TIMEOUT_MS = 2_000;

export interface HealthStatus {
  status: "ok";
  database: "connected";
  uptimeSeconds: number;
  timestamp: string;
}

export interface HealthCheckOptions {
  timeoutMs?: number;
  checkDatabase?: () => Promise<unknown>;
}

export async function getHealthStatus(
  options: HealthCheckOptions = {},
): Promise<HealthStatus> {
  const timeoutMs = options.timeoutMs ?? HEALTH_CHECK_TIMEOUT_MS;
  const checkDatabase =
    options.checkDatabase ?? (() => prisma.$queryRaw`SELECT 1`);

  let timer: NodeJS.Timeout | undefined;
  const queryPromise = Promise.resolve().then(() => checkDatabase());
  // Guard against unhandledRejection if the DB query rejects after timeout settles.
  queryPromise.catch(() => {});

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Database health check timed out"));
    }, timeoutMs);
  });

  try {
    await Promise.race([queryPromise, timeoutPromise]);
  } catch {
    throw new AppError({
      statusCode: 503,
      jsendStatus: "error",
      code: "DATABASE_UNAVAILABLE",
      message: "Database connectivity check failed",
    });
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }

  return {
    status: "ok",
    database: "connected",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  };
}
