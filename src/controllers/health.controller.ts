import type { Request, RequestHandler, Response } from "express";
import { getHealthStatus } from "../services/health.service.js";
import { jsendSuccess } from "../utils/jsend.js";

export const getHealthController: RequestHandler = async (
  _req: Request,
  res: Response,
) => {
  const status = await getHealthStatus();
  res.status(200).json(jsendSuccess(status));
};
