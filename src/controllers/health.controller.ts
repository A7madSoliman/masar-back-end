import type { RequestHandler } from "express";
import { getHealthStatus } from "../services/health.service.js";
import { jsendSuccess } from "../utils/jsend.js";

export const getHealthController: RequestHandler = async (_req, res) => {
  const status = await getHealthStatus();
  res.status(200).json(jsendSuccess(status));
};
