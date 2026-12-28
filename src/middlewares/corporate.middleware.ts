import type { RequestHandler } from "express";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { CorporateContext } from "../types/express.js";
import { AppError } from "../utils/app-error.js";
import { UUID_REGEX } from "../validators/account.validator.js";

// Intentionally excludes organizations.taxId so non-admin routes can never leak it.
const CORPORATE_MEMBERSHIP_CONTEXT_SELECT = {
  id: true,
  organizationId: true,
  role: true,
  displayName: true,
  invitedEmail: true,
  joinedAt: true,
  organization: {
    select: {
      name: true,
    },
  },
} satisfies Prisma.OrganizationMemberSelect;

type CorporateMembershipContextRow = Prisma.OrganizationMemberGetPayload<{
  select: typeof CORPORATE_MEMBERSHIP_CONTEXT_SELECT;
}>;

function mapCorporateContext(
  row: CorporateMembershipContextRow,
): CorporateContext {
  return {
    organizationId: row.organizationId,
    organizationName: row.organization.name,
    memberId: row.id,
    role: row.role,
    displayName: row.displayName,
    invitedEmail: row.invitedEmail,
    joinedAt: row.joinedAt,
  };
}

function createMembershipRequiredError(message: string): AppError {
  return new AppError({
    statusCode: 403,
    code: "CORPORATE_MEMBERSHIP_REQUIRED",
    message,
  });
}

export function createRequireCorporateContextMiddleware(): RequestHandler {
  return async (req, _res, next) => {
    const userId = req.user?.id;
    if (!userId) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    const rawHeader = req.header("x-organization-id");
    const requestedOrgId =
      typeof rawHeader === "string" ? rawHeader.trim() : "";

    if (requestedOrgId.length > 0) {
      if (!UUID_REGEX.test(requestedOrgId)) {
        throw new AppError({
          statusCode: 400,
          code: "VALIDATION_ERROR",
          message: "Invalid X-Organization-Id header",
          fields: {
            "X-Organization-Id": ["Must be a valid organization UUID"],
          },
        });
      }

      const membership = await prisma.organizationMember.findFirst({
        where: {
          organizationId: requestedOrgId,
          userId,
          status: "active",
        },
        select: CORPORATE_MEMBERSHIP_CONTEXT_SELECT,
      });

      if (!membership) {
        throw createMembershipRequiredError(
          "Active corporate membership is required for this organization",
        );
      }

      req.corporate = mapCorporateContext(membership);
      next();
      return;
    }

    const activeMemberships = await prisma.organizationMember.findMany({
      where: {
        userId,
        status: "active",
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 2,
      select: CORPORATE_MEMBERSHIP_CONTEXT_SELECT,
    });

    if (activeMemberships.length === 0) {
      throw createMembershipRequiredError(
        "Active corporate membership is required to access the corporate workspace",
      );
    }

    if (activeMemberships.length > 1) {
      throw new AppError({
        statusCode: 400,
        code: "ORGANIZATION_CONTEXT_REQUIRED",
        message:
          "Multiple active organizations found; specify the X-Organization-Id header",
      });
    }

    const [singleMembership] = activeMemberships;
    if (!singleMembership) {
      throw createMembershipRequiredError(
        "Active corporate membership is required to access the corporate workspace",
      );
    }

    req.corporate = mapCorporateContext(singleMembership);
    next();
  };
}

export const requireCorporateContext: RequestHandler =
  createRequireCorporateContextMiddleware();

export const requireCorporateAdmin: RequestHandler = (req, _res, next) => {
  if (!req.corporate) {
    throw createMembershipRequiredError(
      "Active corporate membership is required to access the corporate workspace",
    );
  }

  if (req.corporate.role !== "admin") {
    throw new AppError({
      statusCode: 403,
      code: "CORPORATE_ADMIN_REQUIRED",
      message: "Corporate administrator access is required",
    });
  }

  next();
};
