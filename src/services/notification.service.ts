import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import type { CorporateRole, InquiryTopic } from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import { buildCorporateInviteUrl } from "../utils/email-sanitize.js";
import type { SupportedEmailLocale } from "../utils/email-sanitize.js";
import {
  buildCorporateInviteEmail,
  buildEmailVerificationOtpEmail,
  buildInquiryAutoReplyEmail,
  buildInquiryOpsNotificationEmail,
  buildPasswordResetOtpEmail,
} from "./mail/mail-templates.js";
import {
  createConsoleMailTransport,
  redactMailError,
} from "./mail/mail-transport.js";
import type { MailTransport } from "./mail/mail-transport.js";

export type OtpPurpose = "email_verification" | "password_reset";

export interface OtpDispatchPayload {
  email: string;
  purpose: OtpPurpose;
  code: string;
  expiresAt: Date;
  locale?: SupportedEmailLocale;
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
  locale?: SupportedEmailLocale;
}

export type CorporateInviteDispatcher = (
  payload: CorporateInviteDispatchPayload,
) => Promise<void> | void;

export interface InquiryDispatchPayload {
  inquiryId: string;
  reference: string;
  topic: InquiryTopic;
  fullName: string;
  email: string;
  phone: string;
  message: string;
  locale: SupportedEmailLocale;
}

export interface InquiryDispatchOutcome {
  status: "sent" | "failed" | "skipped";
  notifiedAt: Date | null;
}

export type InquiryDispatcher = (
  payload: InquiryDispatchPayload,
) => Promise<InquiryDispatchOutcome>;

export function createEmailDeliveryUnavailableError(): AppError {
  return new AppError({
    statusCode: 503,
    jsendStatus: "error",
    code: "EMAIL_DELIVERY_UNAVAILABLE",
    message: "Unable to send email right now. Please try again shortly.",
  });
}

function resolveTransport(
  nodeEnv: Env["NODE_ENV"],
  mailTransport?: MailTransport,
): MailTransport {
  if (mailTransport) {
    return mailTransport;
  }
  return createConsoleMailTransport({
    nodeEnv,
    from: env.EMAIL_FROM,
  });
}

export function createDefaultOtpDispatcher(
  nodeEnv: Env["NODE_ENV"],
  mailTransport?: MailTransport,
): OtpDispatcher {
  const transport = resolveTransport(nodeEnv, mailTransport);

  return async (payload) => {
    const locale = payload.locale ?? "ar";
    const rendered =
      payload.purpose === "password_reset"
        ? buildPasswordResetOtpEmail({
            code: payload.code,
            expiresAt: payload.expiresAt,
            locale,
          })
        : buildEmailVerificationOtpEmail({
            code: payload.code,
            expiresAt: payload.expiresAt,
            locale,
          });

    await transport.send({
      to: payload.email,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });
  };
}

export function createDefaultCorporateInviteDispatcher(
  nodeEnv: Env["NODE_ENV"],
  options?: { mailTransport?: MailTransport; frontendOrigin?: string },
): CorporateInviteDispatcher {
  const transport = resolveTransport(nodeEnv, options?.mailTransport);
  const frontendOrigin = options?.frontendOrigin ?? env.FRONTEND_ORIGIN;

  return async (payload) => {
    const locale = payload.locale ?? "ar";
    const inviteUrl = buildCorporateInviteUrl(
      frontendOrigin,
      locale,
      payload.token,
    );
    const rendered = buildCorporateInviteEmail({
      organizationName: payload.organizationName,
      role: payload.role,
      inviteUrl,
      expiresAt: payload.expiresAt,
      isResend: payload.isResend,
      locale,
    });

    await transport.send({
      to: payload.email,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });
  };
}

export interface DefaultInquiryDispatcherOptions {
  mailTransport: MailTransport;
  notifyEmail: string;
  corporateNotifyEmail?: string;
}

/**
 * Dispatches both an Ops notification email (with `Reply-To` set to the
 * customer) and a static localized customer confirmation auto-reply (zero raw
 * message reflection), independently failure-isolated via `Promise.allSettled`.
 */
export function createDefaultInquiryDispatcher(
  options: DefaultInquiryDispatcherOptions,
): InquiryDispatcher {
  const { mailTransport, notifyEmail, corporateNotifyEmail } = options;

  return async (payload) => {
    const opsRecipient =
      payload.topic === "corporate"
        ? (corporateNotifyEmail ?? notifyEmail)
        : notifyEmail;

    const opsRendered = buildInquiryOpsNotificationEmail({
      reference: payload.reference,
      topic: payload.topic,
      fullName: payload.fullName,
      email: payload.email,
      phone: payload.phone,
      message: payload.message,
      locale: payload.locale,
    });

    const autoReplyRendered = buildInquiryAutoReplyEmail({
      reference: payload.reference,
      topic: payload.topic,
      locale: payload.locale,
    });

    const [opsResult, autoReplyResult] = await Promise.allSettled([
      mailTransport.send({
        to: opsRecipient,
        replyTo: payload.email,
        subject: opsRendered.subject,
        text: opsRendered.text,
        html: opsRendered.html,
      }),
      mailTransport.send({
        to: payload.email,
        subject: autoReplyRendered.subject,
        text: autoReplyRendered.text,
        html: autoReplyRendered.html,
      }),
    ]);

    if (autoReplyResult.status === "rejected") {
      console.error("[inquiry-mail]", {
        event: "inquiry_autoreply_dispatch_failed",
        inquiryId: payload.inquiryId,
        reference: payload.reference,
        topic: payload.topic,
        ...redactMailError(autoReplyResult.reason),
      });
    }

    if (opsResult.status === "rejected") {
      console.error("[inquiry-mail]", {
        event: "inquiry_email_dispatch_failed",
        inquiryId: payload.inquiryId,
        reference: payload.reference,
        topic: payload.topic,
        ...redactMailError(opsResult.reason),
      });
      return { status: "failed", notifiedAt: null };
    }

    if (opsResult.value.provider === "console") {
      return { status: "skipped", notifiedAt: null };
    }

    return { status: "sent", notifiedAt: new Date() };
  };
}
