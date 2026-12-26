import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";

export interface HealthStatus {
  status: "ok";
  database: "connected";
  uptimeSeconds: number;
  timestamp: string;
}

export async function getHealthStatus(): Promise<HealthStatus> {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    throw new AppError({
      statusCode: 503,
      jsendStatus: "error",
      code: "DATABASE_UNAVAILABLE",
      message: "Database connectivity check failed",
    });
  }

  return {
    status: "ok",
    database: "connected",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  };
}
