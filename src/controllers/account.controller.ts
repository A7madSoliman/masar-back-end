import type { Request, RequestHandler, Response } from "express";
import { env } from "../config/env.js";
import {
  getValidatedBody,
  getValidatedParams,
  getValidatedQuery,
} from "../middlewares/validate.middleware.js";
import type { AccountService } from "../services/account.service.js";
import { AppError } from "../utils/app-error.js";
import { setAuthCookie } from "../utils/cookies.js";
import { jsendSuccess } from "../utils/jsend.js";
import type {
  AccountBookingParams,
  AccountReceiptParams,
  ChangePasswordBody,
  ListAccountBookingsQuery,
  ListAccountReceiptsQuery,
  UpdateProfileBody,
} from "../validators/account.validator.js";

export interface AccountControllerOptions {
  accountService: AccountService;
  isProduction?: boolean;
  cookieName?: string;
  jwtExpiresIn?: string;
}

function getAuthenticatedUserId(req: Request): string {
  if (!req.user?.id) {
    throw new AppError({
      statusCode: 401,
      code: "UNAUTHORIZED",
      message: "Authentication required",
    });
  }
  return req.user.id;
}

export function createAccountController(options: AccountControllerOptions) {
  const { accountService } = options;
  const isProduction = options.isProduction ?? env.NODE_ENV === "production";
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;

  const getOverview: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const result = await accountService.getOverview(userId);
    res.status(200).json(jsendSuccess(result));
  };

  const listBookings: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const query = getValidatedQuery<ListAccountBookingsQuery>(req);
    const result = await accountService.listBookings(userId, query);
    res.status(200).json(jsendSuccess(result));
  };

  const getBookingDetail: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const userId = getAuthenticatedUserId(req);
    const params = getValidatedParams<AccountBookingParams>(req);
    const result = await accountService.getBookingDetail(
      userId,
      params.reference,
    );
    res.status(200).json(jsendSuccess(result));
  };

  const cancelBooking: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const params = getValidatedParams<AccountBookingParams>(req);
    const result = await accountService.cancelBooking(userId, params.reference);
    res.status(200).json(jsendSuccess(result));
  };

  const listReceipts: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const query = getValidatedQuery<ListAccountReceiptsQuery>(req);
    const result = await accountService.listReceipts(userId, query);
    res.status(200).json(jsendSuccess(result));
  };

  const getReceiptDetail: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const userId = getAuthenticatedUserId(req);
    const params = getValidatedParams<AccountReceiptParams>(req);
    const result = await accountService.getReceiptDetail(userId, params.id);
    res.status(200).json(jsendSuccess(result));
  };

  const getProfile: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const result = await accountService.getProfile(userId);
    res.status(200).json(jsendSuccess(result));
  };

  const updateProfile: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const body = getValidatedBody<UpdateProfileBody>(req);
    const result = await accountService.updateProfile(userId, body);
    res.status(200).json(jsendSuccess(result));
  };

  const changePassword: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const userId = getAuthenticatedUserId(req);
    const body = getValidatedBody<ChangePasswordBody>(req);
    const result = await accountService.changePassword(userId, body);
    setAuthCookie(res, result.token, {
      isProduction,
      cookieName,
      expiresIn: jwtExpiresIn,
    });
    res.status(200).json(jsendSuccess({ message: result.message }));
  };

  return {
    getOverview,
    listBookings,
    getBookingDetail,
    cancelBooking,
    listReceipts,
    getReceiptDetail,
    getProfile,
    updateProfile,
    changePassword,
  };
}
