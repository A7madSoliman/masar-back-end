import type { Env } from "../config/env.js";
import type { CorporateRole } from "../generated/prisma/enums.js";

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

export interface CorporateInviteDispatchPayload {
  email: string;
  organizationId: string;
  organizationName: string;
  memberId: string;
  role: CorporateRole;
  token: string;
  expiresAt: Date;
  isResend: boolean;
}

export type CorporateInviteDispatcher = (
  payload: CorporateInviteDispatchPayload,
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

export function createDefaultCorporateInviteDispatcher(
  nodeEnv: Env["NODE_ENV"],
): CorporateInviteDispatcher {
  return (payload) => {
    if (nodeEnv === "development") {
      // Never log raw invite tokens in production or include them in HTTP responses.
      console.info(
        `[corporate-dev] Dispatched ${payload.isResend ? "resent " : ""}corporate invite for ${payload.email} (org ${payload.organizationId}, expires ${payload.expiresAt.toISOString()})`,
      );
    }
  };
}
