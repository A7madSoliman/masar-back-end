import type { Request, RequestHandler, Response } from "express";
import {
  getValidatedBody,
  getValidatedParams,
  getValidatedQuery,
} from "../middlewares/validate.middleware.js";
import type { CorporateInvitesService } from "../services/corporate-invites.service.js";
import type { CorporateMembersService } from "../services/corporate-members.service.js";
import type { CorporateStatementsService } from "../services/corporate-statements.service.js";
import type { CorporateTripsService } from "../services/corporate-trips.service.js";
import type { AuthenticatedUser, CorporateContext } from "../types/express.js";
import { AppError } from "../utils/app-error.js";
import { resolveRequestLocale } from "../utils/email-sanitize.js";
import { jsendSuccess } from "../utils/jsend.js";
import type {
  AcceptCorporateInviteBody,
  ChangeMemberRoleBody,
  CorporateMemberParams,
  CorporateOverviewQuery,
  CorporateStatementParams,
  CorporateTripParams,
  InviteCorporateMemberBody,
  ListCorporateMembersQuery,
  ListCorporateStatementsQuery,
  ListCorporateTripsQuery,
} from "../validators/corporate.validator.js";

export interface CorporateControllerOptions {
  tripsService: CorporateTripsService;
  statementsService: CorporateStatementsService;
  membersService: CorporateMembersService;
  invitesService: CorporateInvitesService;
}

function getAuthenticatedUser(req: Request): AuthenticatedUser {
  if (!req.user) {
    throw new AppError({
      statusCode: 401,
      code: "UNAUTHORIZED",
      message: "Authentication required",
    });
  }
  return req.user;
}

function getCorporateContext(req: Request): CorporateContext {
  if (!req.corporate) {
    throw new AppError({
      statusCode: 403,
      code: "CORPORATE_MEMBERSHIP_REQUIRED",
      message:
        "Active corporate membership is required to access the corporate workspace",
    });
  }
  return req.corporate;
}

export function createCorporateController(options: CorporateControllerOptions) {
  const { tripsService, statementsService, membersService, invitesService } =
    options;

  const getOverview: RequestHandler = async (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    const ctx = getCorporateContext(req);
    const query = getValidatedQuery<CorporateOverviewQuery>(req);
    const result = await tripsService.getOverview(ctx, user.fullName, query);
    res.status(200).json(jsendSuccess(result));
  };

  const listTrips: RequestHandler = async (req: Request, res: Response) => {
    const ctx = getCorporateContext(req);
    const query = getValidatedQuery<ListCorporateTripsQuery>(req);
    const result = await tripsService.listTrips(ctx, query);
    res.status(200).json(jsendSuccess(result));
  };

  const getTripDetail: RequestHandler = async (req: Request, res: Response) => {
    const ctx = getCorporateContext(req);
    const params = getValidatedParams<CorporateTripParams>(req);
    const result = await tripsService.getTripDetail(ctx, params.reference);
    res.status(200).json(jsendSuccess(result));
  };

  const listStatements: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const ctx = getCorporateContext(req);
    const query = getValidatedQuery<ListCorporateStatementsQuery>(req);
    const result = await statementsService.listStatements(ctx, query);
    res.status(200).json(jsendSuccess(result));
  };

  const getStatementDetail: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const ctx = getCorporateContext(req);
    const params = getValidatedParams<CorporateStatementParams>(req);
    const result = await statementsService.getStatementDetail(ctx, params.id);
    res.status(200).json(jsendSuccess(result));
  };

  const listMembers: RequestHandler = async (req: Request, res: Response) => {
    const ctx = getCorporateContext(req);
    const query = getValidatedQuery<ListCorporateMembersQuery>(req);
    const result = await membersService.listMembers(ctx, query);
    res.status(200).json(jsendSuccess(result));
  };

  const inviteMember: RequestHandler = async (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    const ctx = getCorporateContext(req);
    const body = getValidatedBody<InviteCorporateMemberBody>(req);
    const locale = resolveRequestLocale(
      req.header("Accept-Language"),
      body.locale,
    );
    const result = await invitesService.inviteMember(ctx, user.id, body, {
      locale,
      actorEmail: user.email,
    });
    res.status(201).json(jsendSuccess(result));
  };

  const resendInvite: RequestHandler = async (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    const ctx = getCorporateContext(req);
    const params = getValidatedParams<CorporateMemberParams>(req);
    const locale = resolveRequestLocale(req.header("Accept-Language"));
    const result = await invitesService.resendInvite(
      ctx,
      user.id,
      params.memberId,
      { locale, actorEmail: user.email },
    );
    res.status(200).json(jsendSuccess(result));
  };

  const cancelInvite: RequestHandler = async (req: Request, res: Response) => {
    const ctx = getCorporateContext(req);
    const params = getValidatedParams<CorporateMemberParams>(req);
    const result = await invitesService.cancelInvite(ctx, params.memberId);
    res.status(200).json(jsendSuccess(result));
  };

  const changeMemberRole: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const ctx = getCorporateContext(req);
    const params = getValidatedParams<CorporateMemberParams>(req);
    const body = getValidatedBody<ChangeMemberRoleBody>(req);
    const result = await membersService.changeMemberRole(
      ctx,
      params.memberId,
      body.role,
    );
    res.status(200).json(jsendSuccess(result));
  };

  const disableMember: RequestHandler = async (req: Request, res: Response) => {
    const ctx = getCorporateContext(req);
    const params = getValidatedParams<CorporateMemberParams>(req);
    const result = await membersService.disableMember(ctx, params.memberId);
    res.status(200).json(jsendSuccess(result));
  };

  const reactivateMember: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const ctx = getCorporateContext(req);
    const params = getValidatedParams<CorporateMemberParams>(req);
    const result = await membersService.reactivateMember(ctx, params.memberId);
    res.status(200).json(jsendSuccess(result));
  };

  const acceptInvitation: RequestHandler = async (
    req: Request,
    res: Response,
  ) => {
    const user = getAuthenticatedUser(req);
    const body = getValidatedBody<AcceptCorporateInviteBody>(req);
    const result = await invitesService.acceptInvitation(user.id, body.token);
    res.status(200).json(jsendSuccess(result));
  };

  return {
    getOverview,
    listTrips,
    getTripDetail,
    listStatements,
    getStatementDetail,
    listMembers,
    inviteMember,
    resendInvite,
    cancelInvite,
    changeMemberRole,
    disableMember,
    reactivateMember,
    acceptInvitation,
  };
}
