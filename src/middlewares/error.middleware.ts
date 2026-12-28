import type { ErrorRequestHandler, Request } from "express";
import { z, ZodError } from "zod";
import { env } from "../config/env.js";
import { AppError } from "../utils/app-error.js";
import { jsendError, jsendFail } from "../utils/jsend.js";

export interface ErrorMiddlewareOptions {
  isProduction: boolean;
}

function isMalformedJsonError(err: unknown): err is SyntaxError {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const candidate = err as { status?: unknown; type?: unknown };
  return (
    candidate.status === 400 &&
    (candidate.type === "entity.parse.failed" || "body" in err)
  );
}

function getPrismaErrorCode(err: unknown): string | null {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return null;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

function isConcurrentConflictError(err: unknown): boolean {
  const directCode = getPrismaErrorCode(err);
  if (directCode === "P2034" || directCode === "40P01") {
    return true;
  }
  if (typeof err === "object" && err !== null) {
    const candidate = err as {
      meta?: { code?: unknown };
      cause?: unknown;
    };
    if (candidate.meta?.code === "40P01") {
      return true;
    }
    if (candidate.cause) {
      const causeCode = getPrismaErrorCode(candidate.cause);
      if (causeCode === "P2034" || causeCode === "40P01") {
        return true;
      }
    }
  }
  return false;
}

function logServerError(
  req: Request,
  error: Error,
  details: { statusCode: number; code: string; prismaCode?: string | null },
): void {
  const sanitizedPath = req.baseUrl ? `${req.baseUrl}${req.path}` : req.path;
  console.error("Server error", {
    timestamp: new Date().toISOString(),
    method: req.method,
    path: sanitizedPath,
    statusCode: details.statusCode,
    code: details.code,
    errorName: error.name,
    message: error.message,
    ...(details.prismaCode ? { prismaCode: details.prismaCode } : {}),
    ...(error.stack ? { stack: error.stack } : {}),
  });
}

export function createErrorMiddleware(
  options: ErrorMiddlewareOptions,
): ErrorRequestHandler {
  const { isProduction } = options;

  return (err, req, res, _next) => {
    if (err instanceof ZodError) {
      const flattened = z.flattenError(err);
      const hasFieldErrors = Object.keys(flattened.fieldErrors).length > 0;
      const firstFormError = flattened.formErrors[0];
      const fields: Record<string, string[] | undefined> = {
        ...flattened.fieldErrors,
        ...(flattened.formErrors.length > 0
          ? { _form: flattened.formErrors }
          : {}),
      };

      res.status(400).json(
        jsendFail({
          code: "VALIDATION_ERROR",
          message:
            !hasFieldErrors && firstFormError
              ? firstFormError
              : "Request validation failed",
          fields,
        }),
      );
      return;
    }

    if (isMalformedJsonError(err)) {
      res.status(400).json(
        jsendFail({
          code: "INVALID_JSON",
          message: "Malformed JSON request body",
        }),
      );
      return;
    }

    if (err instanceof AppError) {
      if (err.jsendStatus === "fail") {
        if (err.statusCode >= 500) {
          const sanitizedPath = req.baseUrl
            ? `${req.baseUrl}${req.path}`
            : req.path;
          console.warn(
            `[http ${err.statusCode}] ${req.method} ${sanitizedPath} (${err.code})`,
          );
        }
        res.status(err.statusCode).json(
          jsendFail({
            code: err.code,
            message: err.message,
            ...(err.fields ? { fields: err.fields } : {}),
          }),
        );
        return;
      }

      if (err.statusCode >= 500) {
        logServerError(req, err, {
          statusCode: err.statusCode,
          code: err.code,
        });
      }

      res.status(err.statusCode).json(
        jsendError(err.message, {
          code: err.code,
          ...(!isProduction && err.stack ? { stack: err.stack } : {}),
        }),
      );
      return;
    }

    if (isConcurrentConflictError(err)) {
      res.status(409).json(
        jsendFail({
          code: "CONCURRENT_CONFLICT",
          message: "Request conflicted with a concurrent update. Please retry.",
        }),
      );
      return;
    }

    const prismaCode = getPrismaErrorCode(err);
    if (prismaCode === "P2002") {
      res.status(409).json(
        jsendFail({
          code: "CONFLICT",
          message: "Resource already exists",
        }),
      );
      return;
    }

    if (prismaCode === "P2025") {
      res.status(404).json(
        jsendFail({
          code: "NOT_FOUND",
          message: "Requested resource was not found",
        }),
      );
      return;
    }

    const unexpected = err instanceof Error ? err : new Error("Unknown error");

    logServerError(req, unexpected, {
      statusCode: 500,
      code: "INTERNAL_ERROR",
      prismaCode,
    });

    res.status(500).json(
      jsendError(isProduction ? "Internal server error" : unexpected.message, {
        code: "INTERNAL_ERROR",
        ...(!isProduction && unexpected.stack
          ? { stack: unexpected.stack }
          : {}),
      }),
    );
  };
}

export const errorMiddleware: ErrorRequestHandler = createErrorMiddleware({
  isProduction: env.NODE_ENV === "production",
});
