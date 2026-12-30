import type { Request, RequestHandler, Response } from "express";
import { jsendFail } from "../utils/jsend.js";

export const notFoundMiddleware: RequestHandler = (
  req: Request,
  res: Response,
) => {
  res.status(404).json(
    jsendFail({
      code: "ROUTE_NOT_FOUND",
      message: `Route ${req.method} ${req.path} not found`,
    }),
  );
};
