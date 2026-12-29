import { Router } from "express";
import { getHealthController } from "../controllers/health.controller.js";
import { createHealthRateLimiter } from "../middlewares/rate-limit.middleware.js";

export interface HealthRouterOptions {
  enableRateLimit?: boolean;
  windowMs?: number;
  healthLimit?: number;
}

export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const router = Router();
  const healthLimiter = createHealthRateLimiter(
    options.enableRateLimit ?? false,
    {
      windowMs: options.windowMs,
      limit: options.healthLimit,
    },
  );

  router.get("/health", healthLimiter, getHealthController);
  router.get("/ready", healthLimiter, getHealthController);

  return router;
}

export const healthRouter = createHealthRouter();
