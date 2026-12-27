import { Router } from "express";
import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { createAccountController } from "../controllers/account.controller.js";
import { createRequireAuthMiddleware } from "../middlewares/auth.middleware.js";
import { createAuthMutationRateLimiter } from "../middlewares/rate-limit.middleware.js";
import { validateRequest } from "../middlewares/validate.middleware.js";
import { createAccountService } from "../services/account.service.js";
import {
  accountBookingParamsSchema,
  accountReceiptParamsSchema,
  changePasswordBodySchema,
  listAccountBookingsQuerySchema,
  listAccountReceiptsQuerySchema,
  updateProfileBodySchema,
} from "../validators/account.validator.js";

export interface AccountRouterOptions {
  nodeEnv?: Env["NODE_ENV"];
  cookieName?: string;
  jwtSecret?: string;
  jwtExpiresIn?: string;
  enableRateLimit?: boolean;
  authMutationLimit?: number;
  rateLimitWindowMs?: number;
}

export function createAccountRouter(
  options: AccountRouterOptions = {},
): Router {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const isProduction = nodeEnv === "production";
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;
  const enableRateLimit = options.enableRateLimit ?? nodeEnv !== "test";

  const accountService = createAccountService({
    nodeEnv,
    jwtSecret,
    jwtExpiresIn,
  });

  const controller = createAccountController({
    accountService,
    isProduction,
    cookieName,
    jwtExpiresIn,
  });

  const requireAuth = createRequireAuthMiddleware({ cookieName, jwtSecret });
  const authMutationLimiter = createAuthMutationRateLimiter(enableRateLimit, {
    limit: options.authMutationLimit,
    windowMs: options.rateLimitWindowMs,
  });

  const router = Router();

  router.use(requireAuth);

  router.get("/overview", controller.getOverview);
  router.get(
    "/bookings",
    validateRequest({ query: listAccountBookingsQuerySchema }),
    controller.listBookings,
  );
  router.get(
    "/bookings/:reference",
    validateRequest({ params: accountBookingParamsSchema }),
    controller.getBookingDetail,
  );
  router.get(
    "/receipts",
    validateRequest({ query: listAccountReceiptsQuerySchema }),
    controller.listReceipts,
  );
  router.get(
    "/receipts/:id",
    validateRequest({ params: accountReceiptParamsSchema }),
    controller.getReceiptDetail,
  );
  router.get("/profile", controller.getProfile);
  router.patch(
    "/profile",
    validateRequest({ body: updateProfileBodySchema }),
    controller.updateProfile,
  );
  router.post(
    "/change-password",
    authMutationLimiter,
    validateRequest({ body: changePasswordBodySchema }),
    controller.changePassword,
  );

  return router;
}

export const accountRouter = createAccountRouter();
