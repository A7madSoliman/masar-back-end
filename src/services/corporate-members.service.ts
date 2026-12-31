import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { CorporateRole, MemberStatus } from "../generated/prisma/enums.js";
import type { CorporateContext } from "../types/express.js";
import { AppError } from "../utils/app-error.js";
import {
  createDemoAccountRestrictedError,
  isProtectedDemoEmail,
} from "../utils/demo-account.js";
import { hasSearchableToken } from "../utils/search.js";
import type { ListCorporateMembersQuery } from "../validators/corporate.validator.js";
import type { PaginationMetaDto } from "../utils/pagination.js";
import { buildPaginationMeta } from "./corporate-trip-mapper.js";

export interface CorporateMemberSummaryDto {
  total: number;
  active: number;
  pending: number;
  disabled: number;
  activeAdmins: number;
}

export interface CorporateMemberDto {
  id: string;
  organizationId: string;
  userId: string | null;
  name: string;
  displayName: string | null;
  email: string;
  role: CorporateRole;
  status: MemberStatus;
  tripCount: number;
  isLastActiveAdmin: boolean;
  invitedAt: string | null;
  joinedAt: string | null;
  createdAt: string;
}

export type CorporateDbClient = Prisma.TransactionClient | typeof prisma;

export const MEMBER_DTO_SELECT = {
  id: true,
  organizationId: true,
  userId: true,
  invitedEmail: true,
  displayName: true,
  role: true,
  status: true,
  invitedAt: true,
  joinedAt: true,
  createdAt: true,
  user: { select: { fullName: true } },
} satisfies Prisma.OrganizationMemberSelect;

export type MemberDtoRow = Prisma.OrganizationMemberGetPayload<{
  select: typeof MEMBER_DTO_SELECT;
}>;

export function isPrismaUniqueError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export function createInvalidTransitionError(message: string): AppError {
  return new AppError({
    statusCode: 409,
    code: "INVALID_MEMBER_TRANSITION",
    message,
  });
}

function createLastActiveAdminError(): AppError {
  return new AppError({
    statusCode: 409,
    code: "LAST_ACTIVE_ADMIN",
    message: "Organization must retain at least one active administrator",
  });
}

export function mapMemberDto(
  row: MemberDtoRow,
  tripCount: number,
  activeAdmins: number,
): CorporateMemberDto {
  const name =
    row.user?.fullName?.trim() || row.displayName?.trim() || row.invitedEmail;
  return {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    name,
    displayName: row.displayName,
    email: row.invitedEmail,
    role: row.role,
    status: row.status,
    tripCount,
    isLastActiveAdmin:
      row.role === "admin" && row.status === "active" && activeAdmins <= 1,
    invitedAt: row.invitedAt?.toISOString() ?? null,
    joinedAt: row.joinedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function computeMemberSummary(
  db: CorporateDbClient,
  organizationId: string,
): Promise<CorporateMemberSummaryDto> {
  const grouped = await db.organizationMember.groupBy({
    by: ["status", "role"],
    where: { organizationId },
    _count: { _all: true },
  });

  const summary: CorporateMemberSummaryDto = {
    total: 0,
    active: 0,
    pending: 0,
    disabled: 0,
    activeAdmins: 0,
  };

  for (const row of grouped) {
    const count = row._count._all;
    summary.total += count;
    if (row.status === "active") {
      summary.active += count;
      if (row.role === "admin") summary.activeAdmins += count;
    } else if (row.status === "pending") {
      summary.pending += count;
    } else if (row.status === "disabled") {
      summary.disabled += count;
    }
  }

  return summary;
}

export async function computeMemberTripCounts(
  db: CorporateDbClient,
  organizationId: string,
  memberIds: string[],
): Promise<Map<string, number>> {
  if (memberIds.length === 0) return new Map();

  const grouped = await db.trip.groupBy({
    by: ["requesterMemberId"],
    where: {
      organizationId,
      scope: "corporate",
      requesterMemberId: { in: memberIds },
    },
    _count: { _all: true },
  });

  const counts = new Map<string, number>();
  for (const row of grouped) {
    if (row.requesterMemberId) {
      counts.set(row.requesterMemberId, row._count._all);
    }
  }
  return counts;
}

export async function lockOrgAndVerifyAdmin(
  tx: Prisma.TransactionClient,
  ctx: CorporateContext,
): Promise<{ organizationName: string }> {
  const orgRows = await tx.$queryRaw<Array<{ id: string; name: string }>>`
    SELECT id, name FROM organizations WHERE id = ${ctx.organizationId}::uuid FOR UPDATE
  `;
  const org = orgRows[0];
  if (!org) {
    throw new AppError({
      statusCode: 403,
      code: "CORPORATE_MEMBERSHIP_REQUIRED",
      message: "Active corporate membership is required for this organization",
    });
  }

  // Re-verify caller inside the org lock to close admin demotion/disable TOCTOU races.
  const caller = await tx.organizationMember.findFirst({
    where: {
      id: ctx.memberId,
      organizationId: ctx.organizationId,
      status: "active",
      role: "admin",
    },
    select: { id: true },
  });
  if (!caller) {
    throw new AppError({
      statusCode: 403,
      code: "CORPORATE_ADMIN_REQUIRED",
      message: "Corporate administrator access is required",
    });
  }

  return { organizationName: org.name };
}

export async function lockMemberInOrg(
  tx: Prisma.TransactionClient,
  organizationId: string,
  memberId: string,
): Promise<MemberDtoRow> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM organization_members
    WHERE id = ${memberId}::uuid AND organization_id = ${organizationId}::uuid
    FOR UPDATE
  `;

  const member = await tx.organizationMember.findFirst({
    where: { id: memberId, organizationId },
    select: MEMBER_DTO_SELECT,
  });
  if (!member) {
    throw new AppError({
      statusCode: 404,
      code: "MEMBER_NOT_FOUND",
      message: "Corporate member was not found",
    });
  }
  return member;
}

export interface CorporateMembersServiceOptions {
  protectedDemoEmails?: ReadonlySet<string>;
}

export function createCorporateMembersService(
  options: CorporateMembersServiceOptions = {},
) {
  const protectedDemoEmails =
    options.protectedDemoEmails ?? env.PROTECTED_DEMO_EMAILS;
  async function listMembers(
    ctx: CorporateContext,
    query: ListCorporateMembersQuery,
  ): Promise<{
    summary: CorporateMemberSummaryDto;
    members: CorporateMemberDto[];
    pagination: PaginationMetaDto;
  }> {
    if (ctx.role !== "admin") {
      throw new AppError({
        statusCode: 403,
        code: "CORPORATE_ADMIN_REQUIRED",
        message: "Corporate administrator access is required",
      });
    }

    if (query.search && !hasSearchableToken(query.search)) {
      const summary = await computeMemberSummary(prisma, ctx.organizationId);
      return {
        summary,
        members: [],
        pagination: buildPaginationMeta(query.page, query.limit, 0),
      };
    }

    const where: Prisma.OrganizationMemberWhereInput = {
      organizationId: ctx.organizationId,
      ...(query.status !== "all" ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { invitedEmail: { contains: query.search, mode: "insensitive" } },
              { displayName: { contains: query.search, mode: "insensitive" } },
              {
                user: {
                  is: {
                    fullName: { contains: query.search, mode: "insensitive" },
                  },
                },
              },
            ],
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [summary, total, rows] = await Promise.all([
      computeMemberSummary(prisma, ctx.organizationId),
      prisma.organizationMember.count({ where }),
      prisma.organizationMember.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: query.limit,
        select: MEMBER_DTO_SELECT,
      }),
    ]);

    const tripCounts = await computeMemberTripCounts(
      prisma,
      ctx.organizationId,
      rows.map((row) => row.id),
    );

    return {
      summary,
      members: rows.map((row) =>
        mapMemberDto(row, tripCounts.get(row.id) ?? 0, summary.activeAdmins),
      ),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async function changeMemberRole(
    ctx: CorporateContext,
    memberId: string,
    nextRole: CorporateRole,
  ): Promise<{
    member: CorporateMemberDto;
    summary: CorporateMemberSummaryDto;
  }> {
    return prisma.$transaction(async (tx) => {
      await lockOrgAndVerifyAdmin(tx, ctx);
      const member = await lockMemberInOrg(tx, ctx.organizationId, memberId);

      if (isProtectedDemoEmail(member.invitedEmail, protectedDemoEmails)) {
        throw createDemoAccountRestrictedError(
          "Role changes are disabled for the shared portfolio demo administrator",
        );
      }

      if (member.status !== "active") {
        throw createInvalidTransitionError(
          "Only active members can have their role changed",
        );
      }

      let updated = member;
      if (member.role !== nextRole) {
        if (member.role === "admin" && nextRole === "employee") {
          const activeAdminCount = await tx.organizationMember.count({
            where: {
              organizationId: ctx.organizationId,
              role: "admin",
              status: "active",
            },
          });
          if (activeAdminCount <= 1) throw createLastActiveAdminError();
        }

        updated = await tx.organizationMember.update({
          where: { id: member.id },
          data: { role: nextRole },
          select: MEMBER_DTO_SELECT,
        });
      }

      const [summary, tripCounts] = await Promise.all([
        computeMemberSummary(tx, ctx.organizationId),
        computeMemberTripCounts(tx, ctx.organizationId, [updated.id]),
      ]);
      return {
        member: mapMemberDto(
          updated,
          tripCounts.get(updated.id) ?? 0,
          summary.activeAdmins,
        ),
        summary,
      };
    });
  }

  async function disableMember(
    ctx: CorporateContext,
    memberId: string,
  ): Promise<{
    member: CorporateMemberDto;
    summary: CorporateMemberSummaryDto;
  }> {
    return prisma.$transaction(async (tx) => {
      await lockOrgAndVerifyAdmin(tx, ctx);
      const member = await lockMemberInOrg(tx, ctx.organizationId, memberId);

      if (isProtectedDemoEmail(member.invitedEmail, protectedDemoEmails)) {
        throw createDemoAccountRestrictedError(
          "Disabling the shared portfolio demo administrator is not permitted",
        );
      }

      if (member.status !== "active") {
        throw createInvalidTransitionError(
          "Only active members can be disabled",
        );
      }

      if (member.role === "admin") {
        const activeAdminCount = await tx.organizationMember.count({
          where: {
            organizationId: ctx.organizationId,
            role: "admin",
            status: "active",
          },
        });
        if (activeAdminCount <= 1) throw createLastActiveAdminError();
      }

      // Never touch users.tokenVersion: disabling corporate access preserves personal sessions.
      const updated = await tx.organizationMember.update({
        where: { id: member.id },
        data: { status: "disabled" },
        select: MEMBER_DTO_SELECT,
      });

      const [summary, tripCounts] = await Promise.all([
        computeMemberSummary(tx, ctx.organizationId),
        computeMemberTripCounts(tx, ctx.organizationId, [updated.id]),
      ]);
      return {
        member: mapMemberDto(
          updated,
          tripCounts.get(updated.id) ?? 0,
          summary.activeAdmins,
        ),
        summary,
      };
    });
  }

  async function reactivateMember(
    ctx: CorporateContext,
    memberId: string,
  ): Promise<{
    member: CorporateMemberDto;
    summary: CorporateMemberSummaryDto;
  }> {
    return prisma.$transaction(async (tx) => {
      await lockOrgAndVerifyAdmin(tx, ctx);
      const member = await lockMemberInOrg(tx, ctx.organizationId, memberId);

      if (isProtectedDemoEmail(member.invitedEmail, protectedDemoEmails)) {
        throw createDemoAccountRestrictedError(
          "Membership status changes are disabled for the shared portfolio demo account",
        );
      }

      if (member.status !== "disabled" || member.userId === null) {
        throw createInvalidTransitionError(
          "Only disabled members can be reactivated",
        );
      }

      const updated = await tx.organizationMember.update({
        where: { id: member.id },
        data: { status: "active" },
        select: MEMBER_DTO_SELECT,
      });

      const [summary, tripCounts] = await Promise.all([
        computeMemberSummary(tx, ctx.organizationId),
        computeMemberTripCounts(tx, ctx.organizationId, [updated.id]),
      ]);
      return {
        member: mapMemberDto(
          updated,
          tripCounts.get(updated.id) ?? 0,
          summary.activeAdmins,
        ),
        summary,
      };
    });
  }

  return {
    listMembers,
    changeMemberRole,
    disableMember,
    reactivateMember,
  };
}

export type CorporateMembersService = ReturnType<
  typeof createCorporateMembersService
>;
