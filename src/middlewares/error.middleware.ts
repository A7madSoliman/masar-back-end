import type { ErrorRequestHandler } from "express";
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

export function createErrorMiddleware(
  options: ErrorMiddlewareOptions,
): ErrorRequestHandler {
  const { isProduction } = options;

  return (err, _req, res, _next) => {
    if (err instanceof ZodError) {
      const flattened = z.flattenError(err);
      res.status(400).json(
        jsendFail({
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          fields: flattened.fieldErrors,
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
        res.status(err.statusCode).json(
          jsendFail({
            code: err.code,
            message: err.message,
            ...(err.fields ? { fields: err.fields } : {}),
          }),
        );
        return;
      }

      res.status(err.statusCode).json(
        jsendError(err.message, {
          code: err.code,
          ...(!isProduction && err.stack ? { stack: err.stack } : {}),
        }),
      );
      return;
    }

    const unexpected = err instanceof Error ? err : new Error("Unknown error");

    if (!isProduction) {
      console.error("Unhandled error:", unexpected);
    }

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
