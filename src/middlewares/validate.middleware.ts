import type { Request, RequestHandler } from "express";
import type { ZodType } from "zod";
import { AppError } from "../utils/app-error.js";

export interface ValidationSchemas<
  TBody = unknown,
  TParams = unknown,
  TQuery = unknown,
> {
  body?: ZodType<TBody>;
  params?: ZodType<TParams>;
  query?: ZodType<TQuery>;
}

export function validateRequest(schemas: ValidationSchemas): RequestHandler {
  return (req, _res, next) => {
    const validated: NonNullable<Request["validated"]> = {};

    if (schemas.body) {
      validated.body = schemas.body.parse(req.body ?? {});
    }
    if (schemas.params) {
      validated.params = schemas.params.parse(req.params ?? {});
    }
    if (schemas.query) {
      // Express 5 exposes req.query as a getter; store parsed values on req.validated.
      validated.query = schemas.query.parse(req.query ?? {});
    }

    req.validated = validated;
    next();
  };
}

function assertValidatedField<T>(value: unknown, section: string): T {
  if (value === undefined) {
    throw new AppError({
      statusCode: 500,
      jsendStatus: "error",
      code: "VALIDATION_CONTEXT_MISSING",
      message: `Validated ${section} is missing on request`,
    });
  }
  return value as T;
}

export function getValidatedBody<T>(req: Request): T {
  return assertValidatedField<T>(req.validated?.body, "body");
}

export function getValidatedParams<T>(req: Request): T {
  return assertValidatedField<T>(req.validated?.params, "params");
}

export function getValidatedQuery<T>(req: Request): T {
  return assertValidatedField<T>(req.validated?.query, "query");
}
