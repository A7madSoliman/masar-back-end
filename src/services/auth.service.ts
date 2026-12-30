import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { createAuthCredentialsActions } from "./auth/auth-credentials.service.js";
import {
  createGoogleAuthAction,
  defaultGoogleIdTokenVerifier,
} from "./auth/auth-google.service.js";
import type { GoogleIdTokenVerifier } from "./auth/auth-google.service.js";
import { createAuthOtpRecoveryActions } from "./auth/auth-otp-recovery.service.js";
import { DEFAULT_OTP_RESEND_COOLDOWN_MS } from "./auth/auth-shared.js";
import type { MailTransport } from "./mail/mail-transport.js";
import { createDefaultOtpDispatcher } from "./notification.service.js";
import type { OtpDispatcher } from "./notification.service.js";

export {
  DEFAULT_OTP_RESEND_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
} from "./auth/auth-shared.js";
export type {
  ActiveOrganizationMembershipDto,
  AuthSessionResult,
  SafeUserDto,
} from "./auth/auth-shared.js";
export { defaultGoogleIdTokenVerifier } from "./auth/auth-google.service.js";
export type {
  GoogleIdentity,
  GoogleIdTokenVerifier,
} from "./auth/auth-google.service.js";

export interface AuthServiceOptions {
  nodeEnv?: Env["NODE_ENV"];
  jwtSecret?: string;
  jwtExpiresIn?: string;
  otpPepper?: string;
  otpDispatcher?: OtpDispatcher;
  mailTransport?: MailTransport;
  otpResendCooldownMs?: number;
  googleClientId?: string;
  verifyGoogleIdToken?: GoogleIdTokenVerifier;
  protectedDemoEmails?: ReadonlySet<string>;
}

export function createAuthService(options: AuthServiceOptions = {}) {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;
  const otpPepper = options.otpPepper ?? env.OTP_PEPPER;
  const otpDispatcher =
    options.otpDispatcher ??
    createDefaultOtpDispatcher(nodeEnv, options.mailTransport);
  const otpResendCooldownMs =
    options.otpResendCooldownMs ?? DEFAULT_OTP_RESEND_COOLDOWN_MS;
  const googleClientId = options.googleClientId ?? env.GOOGLE_CLIENT_ID;
  const verifyGoogleIdToken =
    options.verifyGoogleIdToken ?? defaultGoogleIdTokenVerifier;
  const protectedDemoEmails =
    options.protectedDemoEmails ?? env.PROTECTED_DEMO_EMAILS;

  return {
    ...createAuthCredentialsActions({
      nodeEnv,
      jwtSecret,
      jwtExpiresIn,
      otpPepper,
      otpDispatcher,
      protectedDemoEmails,
    }),
    ...createAuthOtpRecoveryActions({
      nodeEnv,
      otpPepper,
      otpDispatcher,
      otpResendCooldownMs,
      protectedDemoEmails,
    }),
    ...createGoogleAuthAction({
      jwtSecret,
      jwtExpiresIn,
      googleClientId,
      verifyGoogleIdToken,
      protectedDemoEmails,
    }),
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
