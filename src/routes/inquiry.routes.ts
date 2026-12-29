import { Router } from "express";
import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { createInquiryController } from "../controllers/inquiry.controller.js";
import { createOptionalAuthMiddleware } from "../middlewares/auth.middleware.js";
import {
  createInquiryEmailRateLimiter,
  createInquiryRateLimiter,
} from "../middlewares/rate-limit.middleware.js";
import { validateRequest } from "../middlewares/validate.middleware.js";
import { createInquiryService } from "../services/inquiry.service.js";
import type { MailTransport } from "../services/mail/mail-transport.js";
import type { InquiryDispatcher } from "../services/notification.service.js";
import { createInquiryBodySchema } from "../validators/inquiry.validator.js";

export interface InquiryRouterOptions {
  nodeEnv?: Env["NODE_ENV"];
  cookieName?: string;
  jwtSecret?: string;
  now?: () => Date;
  enableRateLimit?: boolean;
  rateLimitWindowMs?: number;
  inquiryLimit?: number;
  inquiryEmailLimit?: number;
  inquiryDispatcher?: InquiryDispatcher;
  mailTransport?: MailTransport;
  notifyEmail?: string;
  corporateNotifyEmail?: string;
}

export function createInquiryRouter(
  options: InquiryRouterOptions = {},
): Router {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const enableRateLimit = options.enableRateLimit ?? nodeEnv !== "test";

  const inquiryService = createInquiryService({
    now: options.now,
    inquiryDispatcher: options.inquiryDispatcher,
    mailTransport: options.mailTransport,
    notifyEmail: options.notifyEmail,
    corporateNotifyEmail: options.corporateNotifyEmail,
  });
  const controller = createInquiryController({ inquiryService });
  const optionalAuth = createOptionalAuthMiddleware({ cookieName, jwtSecret });

  const inquiryIpLimiter = createInquiryRateLimiter(enableRateLimit, {
    windowMs: options.rateLimitWindowMs,
    limit: options.inquiryLimit,
  });
  const inquiryEmailLimiter = createInquiryEmailRateLimiter(enableRateLimit, {
    windowMs: options.rateLimitWindowMs,
    limit: options.inquiryEmailLimit,
  });

  const router = Router();

  // Apply IP + email rate limits before optionalAuth and DB work to throttle abuse early.
  router.post(
    "/",
    inquiryIpLimiter,
    inquiryEmailLimiter,
    optionalAuth,
    validateRequest({ body: createInquiryBodySchema }),
    controller.createInquiry,
  );

  return router;
}

export const inquiryRouter = createInquiryRouter();
