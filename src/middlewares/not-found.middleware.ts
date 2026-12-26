import type { RequestHandler } from "express";
import { jsendFail } from "../utils/jsend.js";

export const notFoundMiddleware: RequestHandler = (req, res) => {
  res.status(404).json(
    jsendFail({
      code: "ROUTE_NOT_FOUND",
      message: `Route ${req.method} ${req.path} not found`,
    }),
  );
};
