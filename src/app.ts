import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import type { Express } from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import type { TrustProxySetting } from "./config/env.js";
import { createErrorMiddleware } from "./middlewares/error.middleware.js";
import { notFoundMiddleware } from "./middlewares/not-found.middleware.js";
import { createBaselineRateLimiter } from "./middlewares/rate-limit.middleware.js";
import { createAccountRouter } from "./routes/account.routes.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createBookingRouter } from "./routes/booking.routes.js";
import { createCorporateRouter } from "./routes/corporate.routes.js";
import { createHealthRouter } from "./routes/health.routes.js";
import { createInquiryRouter } from "./routes/inquiry.routes.js";
import { createPackagesRouter } from "./routes/packages.routes.js";
import type { GoogleIdTokenVerifier } from "./services/auth.service.js";
import { createDefaultMailTransport } from "./services/mail/mail-transport.js";
import type { MailTransport } from "./services/mail/mail-transport.js";
import type {
  CorporateInviteDispatcher,
  InquiryDispatcher,
  OtpDispatcher,
} from "./services/notification.service.js";
import type { PaymentGateway } from "./services/payment-gateway.service.js";

export interface CreateAppOptions {
  nodeEnv?: "development" | "test" | "production";
  frontendOrigin?: string;
  trustProxy?: TrustProxySetting;
  enableRateLimit?: boolean;
  protectedDemoEmails?: ReadonlySet<string>;
  rateLimit?: {
    windowMs?: number;
    baselineLimit?: number;
    healthLimit?: number;
    authMutationLimit?: number;
    accountAuthMutationLimit?: number;
    otpLimit?: number;
    accountOtpLimit?: number;
    bookingHoldLimit?: number;
    bookingPaymentLimit?: number;
    corporateInviteLimit?: number;
    corporateInviteAcceptLimit?: number;
    corporateInviteAcceptAccountLimit?: number;
    inquiryLimit?: number;
    inquiryEmailLimit?: number;
  };
  auth?: {
    cookieName?: string;
    jwtSecret?: string;
    jwtExpiresIn?: string;
    otpPepper?: string;
    otpDispatcher?: OtpDispatcher;
    otpResendCooldownMs?: number;
    googleClientId?: string;
    verifyGoogleIdToken?: GoogleIdTokenVerifier;
  };
  booking?: {
    now?: () => Date;
    holdTtlMs?: number;
    maxActiveHoldsPerActor?: number;
    paymentGateway?: PaymentGateway;
    allowPaymentSimulation?: boolean;
  };
  corporate?: {
    now?: () => Date;
    inviteTtlMs?: number;
    inviteResendCooldownMs?: number;
    inviteDispatcher?: CorporateInviteDispatcher;
  };
  inquiries?: {
    now?: () => Date;
    inquiryDispatcher?: InquiryDispatcher;
    notifyEmail?: string;
    corporateNotifyEmail?: string;
  };
  mail?: {
    transport?: MailTransport;
  };
  registerExtraRoutes?: (app: Express) => void;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const isProduction = nodeEnv === "production";
  const allowedOrigin = options.frontendOrigin ?? env.FRONTEND_ORIGIN;
  const shouldEnableRateLimit = options.enableRateLimit ?? nodeEnv !== "test";
  const protectedDemoEmails =
    options.protectedDemoEmails ?? env.PROTECTED_DEMO_EMAILS;
  const mailTransport =
    options.mail?.transport ??
    createDefaultMailTransport({ ...env, NODE_ENV: nodeEnv });

  const app = express();

  app.set("trust proxy", options.trustProxy ?? env.TRUST_PROXY);
  app.disable("x-powered-by");

  app.use(helmet());

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (origin === allowedOrigin) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );

  app.use(cookieParser());
  app.use(express.json({ limit: "100kb" }));

  // Mount /health and /ready with their own high-ceiling limiter before baseline limiting
  // so infrastructure probes never contend with general API traffic.
  app.use(
    createHealthRouter({
      enableRateLimit: shouldEnableRateLimit,
      windowMs: options.rateLimit?.windowMs,
      healthLimit: options.rateLimit?.healthLimit,
    }),
  );

  app.use(
    createBaselineRateLimiter(shouldEnableRateLimit, {
      windowMs: options.rateLimit?.windowMs,
      limit: options.rateLimit?.baselineLimit,
    }),
  );

  app.use(
    "/api/v1/auth",
    createAuthRouter({
      nodeEnv,
      enableRateLimit: shouldEnableRateLimit,
      rateLimitWindowMs: options.rateLimit?.windowMs,
      authMutationLimit: options.rateLimit?.authMutationLimit,
      accountAuthMutationLimit: options.rateLimit?.accountAuthMutationLimit,
      otpLimit: options.rateLimit?.otpLimit,
      accountOtpLimit: options.rateLimit?.accountOtpLimit,
      cookieName: options.auth?.cookieName,
      jwtSecret: options.auth?.jwtSecret,
      jwtExpiresIn: options.auth?.jwtExpiresIn,
      otpPepper: options.auth?.otpPepper,
      otpDispatcher: options.auth?.otpDispatcher,
      mailTransport,
      otpResendCooldownMs: options.auth?.otpResendCooldownMs,
      googleClientId: options.auth?.googleClientId,
      verifyGoogleIdToken: options.auth?.verifyGoogleIdToken,
      protectedDemoEmails,
    }),
  );
  app.use("/api/v1/packages", createPackagesRouter());

  app.use(
    "/api/v1/booking",
    createBookingRouter({
      now: options.booking?.now,
      holdTtlMs: options.booking?.holdTtlMs,
      maxActiveHoldsPerActor: options.booking?.maxActiveHoldsPerActor,
      cookieName: options.auth?.cookieName,
      jwtSecret: options.auth?.jwtSecret,
      paymentGateway: options.booking?.paymentGateway,
      allowPaymentSimulation:
        options.booking?.allowPaymentSimulation ?? !isProduction,
      enableRateLimit: shouldEnableRateLimit,
      rateLimitWindowMs: options.rateLimit?.windowMs,
      bookingHoldLimit: options.rateLimit?.bookingHoldLimit,
      bookingPaymentLimit: options.rateLimit?.bookingPaymentLimit,
    }),
  );

  app.use(
    "/api/v1/account",
    createAccountRouter({
      nodeEnv,
      enableRateLimit: shouldEnableRateLimit,
      rateLimitWindowMs: options.rateLimit?.windowMs,
      authMutationLimit: options.rateLimit?.authMutationLimit,
      cookieName: options.auth?.cookieName,
      jwtSecret: options.auth?.jwtSecret,
      jwtExpiresIn: options.auth?.jwtExpiresIn,
      protectedDemoEmails,
    }),
  );

  app.use(
    "/api/v1/corporate",
    createCorporateRouter({
      nodeEnv,
      enableRateLimit: shouldEnableRateLimit,
      rateLimitWindowMs: options.rateLimit?.windowMs,
      corporateInviteLimit: options.rateLimit?.corporateInviteLimit,
      corporateInviteAcceptLimit: options.rateLimit?.corporateInviteAcceptLimit,
      corporateInviteAcceptAccountLimit:
        options.rateLimit?.corporateInviteAcceptAccountLimit,
      cookieName: options.auth?.cookieName,
      jwtSecret: options.auth?.jwtSecret,
      otpPepper: options.auth?.otpPepper,
      now: options.corporate?.now,
      inviteTtlMs: options.corporate?.inviteTtlMs,
      inviteResendCooldownMs: options.corporate?.inviteResendCooldownMs,
      inviteDispatcher: options.corporate?.inviteDispatcher,
      mailTransport,
      frontendOrigin: allowedOrigin,
      protectedDemoEmails,
    }),
  );

  app.use(
    "/api/v1/inquiries",
    createInquiryRouter({
      nodeEnv,
      enableRateLimit: shouldEnableRateLimit,
      rateLimitWindowMs: options.rateLimit?.windowMs,
      inquiryLimit: options.rateLimit?.inquiryLimit,
      inquiryEmailLimit: options.rateLimit?.inquiryEmailLimit,
      cookieName: options.auth?.cookieName,
      jwtSecret: options.auth?.jwtSecret,
      now: options.inquiries?.now,
      inquiryDispatcher: options.inquiries?.inquiryDispatcher,
      mailTransport,
      notifyEmail: options.inquiries?.notifyEmail,
      corporateNotifyEmail: options.inquiries?.corporateNotifyEmail,
    }),
  );

  options.registerExtraRoutes?.(app);

  app.use(notFoundMiddleware);
  app.use(createErrorMiddleware({ isProduction }));

  return app;
}

export const defaultMailTransport = createDefaultMailTransport(env);
export const app = createApp({ mail: { transport: defaultMailTransport } });
