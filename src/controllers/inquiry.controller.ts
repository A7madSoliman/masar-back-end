import type { Request, RequestHandler, Response } from "express";
import { getValidatedBody } from "../middlewares/validate.middleware.js";
import type { InquiryService } from "../services/inquiry.service.js";
import { resolveRequestLocale } from "../utils/email-sanitize.js";
import { jsendSuccess } from "../utils/jsend.js";
import type { CreateInquiryBody } from "../validators/inquiry.validator.js";

export interface InquiryControllerOptions {
  inquiryService: InquiryService;
}

export function createInquiryController(options: InquiryControllerOptions) {
  const { inquiryService } = options;

  const createInquiry: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<CreateInquiryBody>(req);
    const locale = resolveRequestLocale(
      req.header("Accept-Language"),
      body.locale,
    );
    const result = await inquiryService.createInquiry({
      body,
      locale,
      userId: req.user?.id ?? null,
    });
    res.status(201).json(jsendSuccess(result));
  };

  return {
    createInquiry,
  };
}
