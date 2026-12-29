import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import type {
  InquiryStatus,
  InquiryTopic,
  SupportedLocale,
} from "../generated/prisma/enums.js";
import { AppError } from "../utils/app-error.js";
import { incrementReferenceCounter } from "../utils/reference-counter.js";
import {
  formatInquiryReference,
  inquiryReferenceCounterScope,
  MAX_REFERENCE_SEQUENCE,
} from "../utils/references.js";
import type { CreateInquiryBody } from "../validators/inquiry.validator.js";
import {
  createConsoleMailTransport,
  redactMailError,
} from "./mail/mail-transport.js";
import type { MailTransport } from "./mail/mail-transport.js";
import { createDefaultInquiryDispatcher } from "./notification.service.js";
import type {
  InquiryDispatcher,
  InquiryDispatchOutcome,
} from "./notification.service.js";

const PUBLIC_INQUIRY_SELECT = {
  id: true,
  reference: true,
  topic: true,
  status: true,
  locale: true,
  createdAt: true,
} satisfies Prisma.InquirySelect;

export interface PublicInquiryDto {
  id: string;
  reference: string;
  topic: InquiryTopic;
  status: InquiryStatus;
  locale: SupportedLocale;
  createdAt: string;
}

export interface CreateInquiryInput {
  body: CreateInquiryBody;
  locale: SupportedLocale;
  userId: string | null;
}

export interface InquiryServiceOptions {
  now?: () => Date;
  inquiryDispatcher?: InquiryDispatcher;
  mailTransport?: MailTransport;
  notifyEmail?: string;
  corporateNotifyEmail?: string;
}

function createInquiryReferenceExhaustedError(): AppError {
  return new AppError({
    statusCode: 503,
    jsendStatus: "error",
    code: "INQUIRY_REFERENCE_EXHAUSTED",
    message: "Unable to generate a unique inquiry reference",
  });
}

export function createInquiryService(options: InquiryServiceOptions = {}) {
  const getNow = options.now ?? (() => new Date());
  const transport =
    options.mailTransport ??
    createConsoleMailTransport({
      nodeEnv: env.NODE_ENV,
      from: env.EMAIL_FROM,
    });
  const inquiryDispatcher =
    options.inquiryDispatcher ??
    createDefaultInquiryDispatcher({
      mailTransport: transport,
      notifyEmail: options.notifyEmail ?? env.INQUIRY_NOTIFY_EMAIL,
      corporateNotifyEmail:
        options.corporateNotifyEmail ?? env.INQUIRY_CORPORATE_EMAIL,
    });

  async function createInquiry(
    input: CreateInquiryInput,
  ): Promise<{ inquiry: PublicInquiryDto }> {
    const { body, locale, userId } = input;
    const now = getNow();

    // Persist durably first with an atomic reference counter; keep all email I/O outside the transaction.
    const created = await prisma.$transaction(async (tx) => {
      const sequence = await incrementReferenceCounter(
        tx,
        inquiryReferenceCounterScope(now),
      );
      if (sequence > MAX_REFERENCE_SEQUENCE) {
        throw createInquiryReferenceExhaustedError();
      }

      const reference = formatInquiryReference(now, sequence);

      return tx.inquiry.create({
        data: {
          reference,
          userId,
          topic: body.topic,
          fullName: body.fullName,
          email: body.email,
          countryCode: body.countryCode ?? null,
          phone: body.phone,
          message: body.message,
          locale,
          status: "new",
          notificationStatus: "pending",
          createdAt: now,
        },
        select: PUBLIC_INQUIRY_SELECT,
      });
    });

    let outcome: InquiryDispatchOutcome;
    try {
      outcome = await inquiryDispatcher({
        inquiryId: created.id,
        reference: created.reference,
        topic: created.topic,
        fullName: body.fullName,
        email: body.email,
        phone: body.phone,
        message: body.message,
        locale,
      });
    } catch (err) {
      console.error("[inquiry-mail]", {
        event: "inquiry_email_dispatch_failed",
        inquiryId: created.id,
        reference: created.reference,
        topic: created.topic,
        ...redactMailError(err),
      });
      outcome = { status: "failed", notifiedAt: null };
    }

    try {
      await prisma.inquiry.update({
        where: { id: created.id },
        data: {
          notificationStatus: outcome.status,
          notifiedAt: outcome.notifiedAt,
        },
        select: { id: true },
      });
    } catch (err) {
      console.warn("[inquiry-mail]", {
        event: "inquiry_notification_status_update_failed",
        inquiryId: created.id,
        reference: created.reference,
        errorName: err instanceof Error ? err.name : "DatabaseError",
      });
    }

    return {
      inquiry: {
        id: created.id,
        reference: created.reference,
        topic: created.topic,
        status: created.status,
        locale: created.locale,
        createdAt: created.createdAt.toISOString(),
      },
    };
  }

  return {
    createInquiry,
  };
}

export type InquiryService = ReturnType<typeof createInquiryService>;
