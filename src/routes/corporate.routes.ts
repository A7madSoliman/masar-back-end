import { Router } from "express";
import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { createCorporateController } from "../controllers/corporate.controller.js";
import { createRequireAuthMiddleware } from "../middlewares/auth.middleware.js";
import {
  createRequireCorporateContextMiddleware,
  requireCorporateAdmin,
} from "../middlewares/corporate.middleware.js";
import {
  createCorporateInviteAcceptAccountRateLimiter,
  createCorporateInviteAcceptRateLimiter,
  createCorporateInviteRateLimiter,
} from "../middlewares/rate-limit.middleware.js";
import { validateRequest } from "../middlewares/validate.middleware.js";
import { createCorporateInvitesService } from "../services/corporate-invites.service.js";
import { createCorporateMembersService } from "../services/corporate-members.service.js";
import { createCorporateStatementsService } from "../services/corporate-statements.service.js";
import { createCorporateTripsService } from "../services/corporate-trips.service.js";
import type { MailTransport } from "../services/mail/mail-transport.js";
import type { CorporateInviteDispatcher } from "../services/notification.service.js";
import {
  acceptCorporateInviteBodySchema,
  changeMemberRoleBodySchema,
  corporateMemberParamsSchema,
  corporateOverviewQuerySchema,
  corporateStatementParamsSchema,
  corporateTripParamsSchema,
  inviteCorporateMemberBodySchema,
  listCorporateMembersQuerySchema,
  listCorporateStatementsQuerySchema,
  listCorporateTripsQuerySchema,
} from "../validators/corporate.validator.js";

export interface CorporateRouterOptions {
  nodeEnv?: Env["NODE_ENV"];
  cookieName?: string;
  jwtSecret?: string;
  otpPepper?: string;
  now?: () => Date;
  inviteTtlMs?: number;
  inviteResendCooldownMs?: number;
  inviteDispatcher?: CorporateInviteDispatcher;
  mailTransport?: MailTransport;
  frontendOrigin?: string;
  enableRateLimit?: boolean;
  rateLimitWindowMs?: number;
  corporateInviteLimit?: number;
  corporateInviteAcceptLimit?: number;
  corporateInviteAcceptAccountLimit?: number;
  protectedDemoEmails?: ReadonlySet<string>;
}

export function createCorporateRouter(
  options: CorporateRouterOptions = {},
): Router {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const cookieName = options.cookieName ?? env.COOKIE_NAME;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const enableRateLimit = options.enableRateLimit ?? nodeEnv !== "test";

  const tripsService = createCorporateTripsService({ now: options.now });
  const statementsService = createCorporateStatementsService({
    now: options.now,
  });
  const membersService = createCorporateMembersService({
    protectedDemoEmails: options.protectedDemoEmails,
  });
  const invitesService = createCorporateInvitesService({
    nodeEnv,
    now: options.now,
    otpPepper: options.otpPepper,
    inviteTtlMs: options.inviteTtlMs,
    inviteResendCooldownMs: options.inviteResendCooldownMs,
    inviteDispatcher: options.inviteDispatcher,
    mailTransport: options.mailTransport,
    frontendOrigin: options.frontendOrigin,
    protectedDemoEmails: options.protectedDemoEmails,
  });

  const controller = createCorporateController({
    tripsService,
    statementsService,
    membersService,
    invitesService,
  });

  const requireAuth = createRequireAuthMiddleware({ cookieName, jwtSecret });
  const requireCorporateContext = createRequireCorporateContextMiddleware();

  const inviteLimiter = createCorporateInviteRateLimiter(enableRateLimit, {
    limit: options.corporateInviteLimit,
    windowMs: options.rateLimitWindowMs,
  });
  const inviteAcceptIpLimiter = createCorporateInviteAcceptRateLimiter(
    enableRateLimit,
    {
      limit: options.corporateInviteAcceptLimit,
      windowMs: options.rateLimitWindowMs,
    },
  );
  const inviteAcceptAccountLimiter =
    createCorporateInviteAcceptAccountRateLimiter(enableRateLimit, {
      limit: options.corporateInviteAcceptAccountLimit,
      windowMs: options.rateLimitWindowMs,
    });

  const router = Router();

  // Single Identity invitation acceptance (requires authenticated verified user, no active org context yet)
  router.post(
    "/invitations/accept",
    inviteAcceptIpLimiter,
    requireAuth,
    inviteAcceptAccountLimiter,
    validateRequest({ body: acceptCorporateInviteBodySchema }),
    controller.acceptInvitation,
  );

  // Role-scoped overview and trips (admin + employee)
  router.get(
    "/overview",
    requireAuth,
    requireCorporateContext,
    validateRequest({ query: corporateOverviewQuerySchema }),
    controller.getOverview,
  );
  router.get(
    "/trips",
    requireAuth,
    requireCorporateContext,
    validateRequest({ query: listCorporateTripsQuerySchema }),
    controller.listTrips,
  );
  router.get(
    "/trips/:reference",
    requireAuth,
    requireCorporateContext,
    validateRequest({ params: corporateTripParamsSchema }),
    controller.getTripDetail,
  );

  // Admin-only derived monthly statements
  router.get(
    "/statements",
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ query: listCorporateStatementsQuerySchema }),
    controller.listStatements,
  );
  router.get(
    "/statements/:id",
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ params: corporateStatementParamsSchema }),
    controller.getStatementDetail,
  );

  // Admin-only member governance
  router.get(
    "/members",
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ query: listCorporateMembersQuerySchema }),
    controller.listMembers,
  );
  router.post(
    "/members/invite",
    inviteLimiter,
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ body: inviteCorporateMemberBodySchema }),
    controller.inviteMember,
  );
  router.post(
    "/members/:memberId/resend-invite",
    inviteLimiter,
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ params: corporateMemberParamsSchema }),
    controller.resendInvite,
  );
  router.post(
    "/members/:memberId/cancel-invite",
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ params: corporateMemberParamsSchema }),
    controller.cancelInvite,
  );
  router.patch(
    "/members/:memberId/role",
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({
      params: corporateMemberParamsSchema,
      body: changeMemberRoleBodySchema,
    }),
    controller.changeMemberRole,
  );
  router.post(
    "/members/:memberId/disable",
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ params: corporateMemberParamsSchema }),
    controller.disableMember,
  );
  router.post(
    "/members/:memberId/reactivate",
    requireAuth,
    requireCorporateContext,
    requireCorporateAdmin,
    validateRequest({ params: corporateMemberParamsSchema }),
    controller.reactivateMember,
  );

  return router;
}

export const corporateRouter = createCorporateRouter();
