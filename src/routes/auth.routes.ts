import { Router } from "express";
import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { createAuthController } from "../controllers/auth.controller.js";
import {
  createOptionalAuthMiddleware,
  createRequireAuthMiddleware,
} from "../middlewares/auth.middleware.js";
import {
  createAuthAccountRateLimiter,
  createAuthMutationRateLimiter,
  createOtpAccountRateLimiter,
  createOtpRateLimiter,
} from "../middlewares/rate-limit.middleware.js";
import { validateRequest } from "../middlewares/validate.middleware.js";
import { createAuthService } from "../services/auth.service.js";
import type { GoogleIdTokenVerifier } from "../services/auth.service.js";
import type { MailTransport } from "../services/mail/mail-transport.js";
import type { OtpDispatcher } from "../services/notification.service.js";
import {
  forgotPasswordBodySchema,
  googleAuthBodySchema,
  loginBodySchema,
  resetPasswordBodySchema,
  signupBodySchema,
  verifyEmailBodySchema,
} from "../validators/auth.validator.js";

export interface AuthRouterOptions {
  nodeEnv?: Env["NODE_ENV"];
  cookieName?: string;
  jwtSecret?: string;
  jwtExpiresIn?: string;
  otpPepper?: string;
  enableRateLimit?: boolean;
  authMutationLimit?: number;
  accountAuthMutationLimit?: number;
  otpLimit?: number;
  accountOtpLimit?: number;
  rateLimitWindowMs?: number;
  otpDispatcher?: OtpDispatcher;
  mailTransport?: MailTransport;
  otpResendCooldownMs?: number;
  googleClientId?: string;
  verifyGoogleIdToken?: GoogleIdTokenVerifier;
  protectedDemoEmails?: ReadonlySet<string>;
}

export function createAuthRouter(options: AuthRouterOptions = {}): Router {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const isProduction = nodeEnv === "production";
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;
  const enableRateLimit = options.enableRateLimit ?? nodeEnv !== "test";

  const authService = createAuthService({
    nodeEnv,
    jwtSecret,
    jwtExpiresIn,
    otpPepper: options.otpPepper,
    otpDispatcher: options.otpDispatcher,
    mailTransport: options.mailTransport,
    otpResendCooldownMs: options.otpResendCooldownMs,
    googleClientId: options.googleClientId,
    verifyGoogleIdToken: options.verifyGoogleIdToken,
    protectedDemoEmails: options.protectedDemoEmails,
  });

  const controller = createAuthController({
    authService,
    isProduction,
    cookieName,
    jwtExpiresIn,
  });

  const requireAuth = createRequireAuthMiddleware({ cookieName, jwtSecret });
  const optionalAuth = createOptionalAuthMiddleware({ cookieName, jwtSecret });
  const authMutationLimiter = createAuthMutationRateLimiter(enableRateLimit, {
    limit: options.authMutationLimit,
    windowMs: options.rateLimitWindowMs,
  });
  const signupAccountLimiter = createAuthAccountRateLimiter(
    enableRateLimit,
    "signup",
    {
      limit: options.accountAuthMutationLimit,
      windowMs: options.rateLimitWindowMs,
    },
  );
  const loginAccountLimiter = createAuthAccountRateLimiter(
    enableRateLimit,
    "login",
    {
      limit: options.accountAuthMutationLimit,
      windowMs: options.rateLimitWindowMs,
    },
  );
  const otpLimiter = createOtpRateLimiter(enableRateLimit, {
    limit: options.otpLimit,
    windowMs: options.rateLimitWindowMs,
  });
  const verifyEmailResendAccountLimiter = createOtpAccountRateLimiter(
    enableRateLimit,
    "verify-email-resend",
    "authUser",
    {
      limit: options.accountOtpLimit,
      windowMs: options.rateLimitWindowMs,
    },
  );
  const verifyEmailAccountLimiter = createOtpAccountRateLimiter(
    enableRateLimit,
    "verify-email",
    "authUser",
    {
      limit: options.accountOtpLimit,
      windowMs: options.rateLimitWindowMs,
    },
  );
  const forgotPasswordAccountLimiter = createOtpAccountRateLimiter(
    enableRateLimit,
    "forgot-password",
    "bodyEmail",
    {
      limit: options.accountOtpLimit,
      windowMs: options.rateLimitWindowMs,
    },
  );
  const resetPasswordAccountLimiter = createOtpAccountRateLimiter(
    enableRateLimit,
    "reset-password",
    "bodyEmail",
    {
      limit: options.accountOtpLimit,
      windowMs: options.rateLimitWindowMs,
    },
  );

  const router = Router();

  router.post(
    "/signup",
    authMutationLimiter,
    signupAccountLimiter,
    validateRequest({ body: signupBodySchema }),
    controller.signup,
  );
  router.post(
    "/login",
    authMutationLimiter,
    loginAccountLimiter,
    validateRequest({ body: loginBodySchema }),
    controller.login,
  );
  router.post("/logout", optionalAuth, controller.logout);
  router.get("/me", requireAuth, controller.me);
  router.post(
    "/verify-email/resend",
    otpLimiter,
    requireAuth,
    verifyEmailResendAccountLimiter,
    controller.resendEmailVerification,
  );
  router.post(
    "/verify-email",
    otpLimiter,
    requireAuth,
    verifyEmailAccountLimiter,
    validateRequest({ body: verifyEmailBodySchema }),
    controller.verifyEmail,
  );
  router.post(
    "/forgot-password",
    otpLimiter,
    forgotPasswordAccountLimiter,
    validateRequest({ body: forgotPasswordBodySchema }),
    controller.forgotPassword,
  );
  router.post(
    "/reset-password",
    otpLimiter,
    resetPasswordAccountLimiter,
    validateRequest({ body: resetPasswordBodySchema }),
    controller.resetPassword,
  );
  router.post(
    "/google",
    authMutationLimiter,
    validateRequest({ body: googleAuthBodySchema }),
    controller.googleAuth,
  );

  return router;
}

export const authRouter = createAuthRouter();
