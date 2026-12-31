import type {
  ErrorRequestHandler,
  NextFunction,
  Request,
  Response,
} from "express";
import { ZodError } from "zod";
import { env } from "../config/env.js";
import { AppError } from "../utils/app-error.js";
import { jsendError, jsendFail } from "../utils/jsend.js";

export interface ErrorMiddlewareOptions {
  isProduction: boolean;
}

interface MappedClientError {
  statusCode: number;
  code: string;
  message: string;
}

const KNOWN_BODY_PARSER_4XX_TYPES = new Set([
  "request.aborted",
  "request.size.invalid",
  "stream.encoding.set",
  "stream.not.readable",
  "parameters.too.many",
]);

function resolveBodyParserError(err: unknown): MappedClientError | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }

  const candidate = err as {
    status?: unknown;
    statusCode?: unknown;
    type?: unknown;
    expose?: unknown;
  };
  const type = typeof candidate.type === "string" ? candidate.type : null;
  const status =
    typeof candidate.status === "number"
      ? candidate.status
      : typeof candidate.statusCode === "number"
        ? candidate.statusCode
        : null;

  if (
    type === "entity.parse.failed" ||
    (err instanceof SyntaxError && status === 400 && "body" in err)
  ) {
    return {
      statusCode: 400,
      code: "INVALID_JSON",
      message: "Malformed JSON request body",
    };
  }

  if (type === "entity.too.large" || status === 413) {
    return {
      statusCode: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: "Request payload exceeds the maximum allowed size",
    };
  }

  if (
    type === "charset.unsupported" ||
    type === "encoding.unsupported" ||
    status === 415
  ) {
    return {
      statusCode: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Unsupported request charset or content encoding",
    };
  }

  if (
    status !== null &&
    status >= 400 &&
    status < 500 &&
    ((type !== null && KNOWN_BODY_PARSER_4XX_TYPES.has(type)) ||
      (type !== null && candidate.expose === true))
  ) {
    return {
      statusCode: status,
      code: "INVALID_REQUEST",
      message: "Invalid request payload",
    };
  }

  return null;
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

  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const fieldErrors: Record<string, string[]> = {};
      const formErrors: string[] = [];
      for (const issue of err.issues) {
        if (issue.path.length === 0) {
          formErrors.push(issue.message);
          continue;
        }
        const key = issue.path.map((segment) => String(segment)).join(".");
        (fieldErrors[key] ??= []).push(issue.message);
      }
      const hasFieldErrors = Object.keys(fieldErrors).length > 0;
      const firstFormError = formErrors[0];
      const fields: Record<string, string[] | undefined> = {
        ...fieldErrors,
        ...(formErrors.length > 0 ? { _form: formErrors } : {}),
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

    const bodyParserError = resolveBodyParserError(err);
    if (bodyParserError) {
      res.status(bodyParserError.statusCode).json(
        jsendFail({
          code: bodyParserError.code,
          message: bodyParserError.message,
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
