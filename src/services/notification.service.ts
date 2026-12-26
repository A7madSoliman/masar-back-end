import type { Env } from "../config/env.js";

export type OtpPurpose = "email_verification" | "password_reset";

export interface OtpDispatchPayload {
  email: string;
  purpose: OtpPurpose;
  code: string;
  expiresAt: Date;
}

export type OtpDispatcher = (
  payload: OtpDispatchPayload,
) => Promise<void> | void;

export function createDefaultOtpDispatcher(
  nodeEnv: Env["NODE_ENV"],
): OtpDispatcher {
  return (payload) => {
    if (nodeEnv === "development") {
      // Never log raw OTP codes in production or include them in HTTP responses.
      console.info(
        `[auth-dev] Dispatched ${payload.purpose} code for ${payload.email} (expires ${payload.expiresAt.toISOString()})`,
      );
    }
  };
}
