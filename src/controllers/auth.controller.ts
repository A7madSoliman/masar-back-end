import type { Request, RequestHandler, Response } from "express";
import { env } from "../config/env.js";
import { getValidatedBody } from "../middlewares/validate.middleware.js";
import type { AuthService } from "../services/auth.service.js";
import { AppError } from "../utils/app-error.js";
import { clearAuthCookie, setAuthCookie } from "../utils/cookies.js";
import { resolveRequestLocale } from "../utils/email-sanitize.js";
import { jsendSuccess } from "../utils/jsend.js";
import type {
  ForgotPasswordBody,
  GoogleAuthBody,
  LoginBody,
  ResetPasswordBody,
  SignupBody,
  VerifyEmailBody,
} from "../validators/auth.validator.js";

export interface AuthControllerOptions {
  authService: AuthService;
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

export function createAuthController(options: AuthControllerOptions) {
  const { authService } = options;
  const isProduction = options.isProduction ?? env.NODE_ENV === "production";
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;

  const signup: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<SignupBody>(req);
    const locale = resolveRequestLocale(req.header("Accept-Language"));
    const result = await authService.signup(body, { locale });
    setAuthCookie(res, result.token, {
      isProduction,
      cookieName,
      expiresIn: jwtExpiresIn,
    });
    res.status(201).json(jsendSuccess({ user: result.user }));
  };

  const login: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<LoginBody>(req);
    const result = await authService.login(body);
    setAuthCookie(res, result.token, {
      isProduction,
      cookieName,
      expiresIn: jwtExpiresIn,
      persistent: body.rememberMe ?? true,
    });
    res.status(200).json(jsendSuccess({ user: result.user }));
  };

  const logout: RequestHandler = async (req: Request, res: Response) => {
    if (req.user?.id) {
      await authService.logout(req.user.id);
    }
    clearAuthCookie(res, { isProduction, cookieName });
    res.status(200).json(jsendSuccess({ message: "Signed out successfully" }));
  };

  const me: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const result = await authService.getMe(userId);
    res.status(200).json(jsendSuccess(result));
  };

  const resendEmailVerification: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const userId = getAuthenticatedUserId(req);
    const locale = resolveRequestLocale(req.header("Accept-Language"));
    const result = await authService.resendEmailVerification(userId, {
      locale,
    });
    res.status(200).json(jsendSuccess(result));
  };

  const verifyEmail: RequestHandler = async (req: Request, res: Response) => {
    const userId = getAuthenticatedUserId(req);
    const body = getValidatedBody<VerifyEmailBody>(req);
    const result = await authService.verifyEmail(userId, body.code);
    res.status(200).json(jsendSuccess(result));
  };

  const forgotPassword: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const body = getValidatedBody<ForgotPasswordBody>(req);
    const locale = resolveRequestLocale(req.header("Accept-Language"));
    const result = await authService.forgotPassword(body.email, { locale });
    res.status(200).json(jsendSuccess(result));
  };

  const resetPassword: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<ResetPasswordBody>(req);
    const result = await authService.resetPassword(body);
    clearAuthCookie(res, { isProduction, cookieName });
    res.status(200).json(jsendSuccess(result));
  };

  const googleAuth: RequestHandler = async (req: Request, res: Response) => {
    const body = getValidatedBody<GoogleAuthBody>(req);
    const result = await authService.googleAuth(body.idToken);
    setAuthCookie(res, result.token, {
      isProduction,
      cookieName,
      expiresIn: jwtExpiresIn,
    });
    res.status(200).json(jsendSuccess({ user: result.user }));
  };

  return {
    signup,
    login,
    logout,
    me,
    resendEmailVerification,
    verifyEmail,
    forgotPassword,
    resetPassword,
    googleAuth,
  };
}
