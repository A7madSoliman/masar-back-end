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
  protectedDemoEmails?: ReadonlySet<string>;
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
    protectedDemoEmails: options.protectedDemoEmails,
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

  router.get("/overview", requireAuth, controller.getOverview);
  router.get(
    "/bookings",
    requireAuth,
    validateRequest({ query: listAccountBookingsQuerySchema }),
    controller.listBookings,
  );
  router.get(
    "/bookings/:reference",
    requireAuth,
    validateRequest({ params: accountBookingParamsSchema }),
    controller.getBookingDetail,
  );
  router.post(
    "/bookings/:reference/cancel",
    requireAuth,
    validateRequest({ params: accountBookingParamsSchema }),
    controller.cancelBooking,
  );
  router.get(
    "/receipts",
    requireAuth,
    validateRequest({ query: listAccountReceiptsQuerySchema }),
    controller.listReceipts,
  );
  router.get(
    "/receipts/:id",
    requireAuth,
    validateRequest({ params: accountReceiptParamsSchema }),
    controller.getReceiptDetail,
  );
  router.get("/profile", requireAuth, controller.getProfile);
  router.patch(
    "/profile",
    requireAuth,
    validateRequest({ body: updateProfileBodySchema }),
    controller.updateProfile,
  );
  router.post(
    "/change-password",
    authMutationLimiter,
    requireAuth,
    validateRequest({ body: changePasswordBodySchema }),
    controller.changePassword,
  );

  return router;
}

export const accountRouter = createAccountRouter();
