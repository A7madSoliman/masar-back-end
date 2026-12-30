import crypto from "node:crypto";
import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import type { Env } from "../../config/env.js";
import {
  assertSafeEmailAddress,
  parseEmailFrom,
  sanitizeEmailHeader,
} from "../../utils/email-sanitize.js";

export type MailProvider = "smtp" | "console" | "custom";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  from?: string;
}

export interface MailSendResult {
  messageId: string;
  provider: MailProvider;
}

export interface MailTransport {
  readonly provider: MailProvider;
  send(message: MailMessage): Promise<MailSendResult>;
  close(): Promise<void>;
}

export interface SmtpTimeouts {
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
}

export interface SmtpTransportConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  timeoutMs: number;
  from: string;
  nodeEnv?: Env["NODE_ENV"];
  requireTls?: boolean;
  rejectUnauthorized?: boolean;
}

export interface ConsoleTransportConfig {
  nodeEnv: Env["NODE_ENV"];
  from: string;
}

export interface RedactedMailError {
  errorName: string;
  errorCode: string | null;
  responseCode: number | null;
  errorMessage: string;
}

export function computeSmtpTimeouts(timeoutMs: number): SmtpTimeouts {
  const bounded = Math.min(Math.max(Math.trunc(timeoutMs), 1_000), 60_000);
  return {
    connectionTimeout: bounded,
    greetingTimeout: bounded,
    socketTimeout: Math.min(Math.round(bounded * 1.5), 60_000),
  };
}

function extractEmailDomain(address: string): string {
  const atIndex = address.lastIndexOf("@");
  return atIndex === -1 ? "unknown" : address.slice(atIndex + 1);
}

/**
 * Redacts potentially sensitive credentials or server echo details before
 * writing mail delivery diagnostics to structured logs.
 */
export function redactMailError(error: unknown): RedactedMailError {
  if (typeof error !== "object" || error === null) {
    return {
      errorName: "MailError",
      errorCode: null,
      responseCode: null,
      errorMessage: "Unknown email delivery failure",
    };
  }

  const candidate = error as {
    name?: unknown;
    code?: unknown;
    responseCode?: unknown;
    message?: unknown;
  };
  const errorName =
    typeof candidate.name === "string" ? candidate.name : "MailError";
  const errorCode = typeof candidate.code === "string" ? candidate.code : null;
  const responseCode =
    typeof candidate.responseCode === "number" ? candidate.responseCode : null;
  const rawMessage =
    typeof candidate.message === "string"
      ? candidate.message
      : "Email delivery failed";

  const sanitizedMessage = sanitizeEmailHeader(
    rawMessage
      .replace(/(AUTH\s+\S+\s+)\S+/gi, "$1[REDACTED]")
      .replace(/(pass(?:word)?\s*[:=]\s*)\S+/gi, "$1[REDACTED]"),
    200,
  );

  return {
    errorName,
    errorCode,
    responseCode,
    errorMessage: sanitizedMessage || "Email delivery failed",
  };
}

function prepareMailOptions(message: MailMessage, defaultFrom: string) {
  const parsedFrom = parseEmailFrom(message.from ?? defaultFrom);
  const to = assertSafeEmailAddress(message.to);
  const replyTo = message.replyTo
    ? assertSafeEmailAddress(message.replyTo)
    : undefined;
  const subject = sanitizeEmailHeader(message.subject, 200);

  if (subject.length === 0) {
    throw new Error("Email subject cannot be empty");
  }

  return {
    from: parsedFrom,
    to,
    ...(replyTo ? { replyTo } : {}),
    subject,
    text: message.text,
    html: message.html,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/**
 * Wraps an existing Nodemailer `Transporter` (used both by the lazy SMTP
 * transport and by zero-network `streamTransport`/`jsonTransport` tests).
 */
export function createNodemailerMailTransport(
  transporter: Transporter,
  options: { from: string; provider?: MailProvider },
): MailTransport {
  const provider = options.provider ?? "custom";
  const defaultFrom = options.from;

  return {
    provider,
    async send(message) {
      const mailOptions = prepareMailOptions(message, defaultFrom);
      const info = await transporter.sendMail(mailOptions);
      const messageId =
        typeof info.messageId === "string" && info.messageId.length > 0
          ? info.messageId
          : `${provider}-${crypto.randomUUID()}`;
      return { messageId, provider };
    },
    async close() {
      if (typeof transporter.close === "function") {
        transporter.close();
      }
    },
  };
}

/**
 * Creates a lazy SMTP `MailTransport`. The underlying Nodemailer transporter is
 * instantiated only on the first `send()` call and never runs `verify()` at boot,
 * guaranteeing importing `app.ts` opens zero sockets and SMTP outages never break `/health`.
 */
export function createSmtpMailTransport(
  config: SmtpTransportConfig,
): MailTransport {
  const defaultFrom = config.from;
  let transporter: Transporter | null = null;

  function ensureTransporter(): Transporter {
    if (transporter) {
      return transporter;
    }

    const timeouts = computeSmtpTimeouts(config.timeoutMs);
    const hasAuth = Boolean(config.user && config.pass);
    const requireTLS = config.secure
      ? false
      : (config.requireTls ?? (config.nodeEnv === "production" || hasAuth));

    const transportOptions: SMTPTransport.Options & {
      pool: false;
      family: 4;
    } = {
      // Serverless-safe defaults: never pool idle sockets across frozen invocations,
      // prefer IPv4 to avoid Vercel/Gmail IPv6 stalls, and bound DNS + handshake timeouts.
      pool: false,
      family: 4,
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS,
      ...timeouts,
      dnsTimeout: timeouts.connectionTimeout,
      ...(hasAuth
        ? {
            auth: {
              user: config.user as string,
              pass: config.pass as string,
            },
          }
        : {}),
      tls: {
        rejectUnauthorized: config.rejectUnauthorized ?? true,
      },
    };

    transporter = nodemailer.createTransport(transportOptions);

    return transporter;
  }

  return {
    provider: "smtp",
    async send(message) {
      const mailOptions = prepareMailOptions(message, defaultFrom);
      const active = ensureTransporter();
      const info = await active.sendMail(mailOptions);
      const messageId =
        typeof info.messageId === "string" && info.messageId.length > 0
          ? info.messageId
          : `smtp-${crypto.randomUUID()}`;
      return { messageId, provider: "smtp" };
    },
    async close() {
      if (transporter) {
        const current = transporter;
        transporter = null;
        if (typeof current.close === "function") {
          current.close();
        }
      }
    },
  };
}

/**
 * Safe non-network fallback transport for local development, CI, and tests.
 * Never logs message bodies, OTP codes, raw invitation tokens, or credentials.
 */
export function createConsoleMailTransport(
  config: ConsoleTransportConfig,
): MailTransport {
  return {
    provider: "console",
    async send(message) {
      const mailOptions = prepareMailOptions(message, config.from);
      const toDomain = extractEmailDomain(mailOptions.to);
      if (config.nodeEnv === "development") {
        console.info("[mail-console]", {
          event: "mail_console_dispatch",
          toDomain,
          subject: mailOptions.subject,
          hasReplyTo: Boolean(mailOptions.replyTo),
        });
      } else if (config.nodeEnv === "production") {
        console.warn("[mail-console]", {
          event: "mail_console_skipped",
          provider: "console",
          toDomain,
          hasReplyTo: Boolean(mailOptions.replyTo),
        });
      }
      return {
        messageId: `console-${crypto.randomUUID()}`,
        provider: "console",
      };
    },
    async close() {
      // No sockets or pooled connections to release.
    },
  };
}

export type MailTransportEnvConfig = Pick<
  Env,
  | "NODE_ENV"
  | "EMAIL_PROVIDER"
  | "SMTP_HOST"
  | "SMTP_PORT"
  | "SMTP_SECURE"
  | "SMTP_USER"
  | "SMTP_PASS"
  | "SMTP_TIMEOUT_MS"
  | "EMAIL_FROM"
>;

export function createDefaultMailTransport(
  config: MailTransportEnvConfig,
): MailTransport {
  if (config.EMAIL_PROVIDER === "smtp" && config.SMTP_HOST) {
    return createSmtpMailTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_SECURE,
      user: config.SMTP_USER,
      pass: config.SMTP_PASS,
      timeoutMs: config.SMTP_TIMEOUT_MS,
      from: config.EMAIL_FROM,
      nodeEnv: config.NODE_ENV,
    });
  }

  return createConsoleMailTransport({
    nodeEnv: config.NODE_ENV,
    from: config.EMAIL_FROM,
  });
}
