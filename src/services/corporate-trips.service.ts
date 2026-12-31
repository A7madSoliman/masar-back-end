import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { CorporateRole } from "../generated/prisma/enums.js";
import type { CorporateContext } from "../types/express.js";
import { AppError } from "../utils/app-error.js";
import { hasSearchableToken } from "../utils/search.js";
import { UUID_REGEX } from "../validators/account.validator.js";
import type {
  CorporateOverviewQuery,
  ListCorporateTripsQuery,
} from "../validators/corporate.validator.js";
import type { PaginationMetaDto } from "../utils/pagination.js";
import {
  buildPaginationMeta,
  CORPORATE_TRIP_DETAIL_SELECT,
  CORPORATE_TRIP_SELECT,
  getUtcMonthBounds,
  getUtcMonthString,
  mapCorporateTripDetailDto,
  mapCorporateTripDto,
  type CorporateTripDetailDto,
  type CorporateTripDto,
} from "./corporate-trip-mapper.js";

const OVERVIEW_RECENT_TRIPS_LIMIT = 10;

export interface CorporateOrganizationHeaderDto {
  id: string;
  name: string;
}

export interface CorporateMembershipHeaderDto {
  id: string;
  organizationId: string;
  role: CorporateRole;
  status: "active";
  name: string;
  email: string;
  joinedAt: string | null;
}

export interface CorporateOverviewSummaryDto {
  totalTrips: number;
  activeTrips: number;
  completedTrips: number;
  cancelledTrips: number;
  monthlyPaidSpendCents?: number;
  currency?: string;
}

export interface CorporateOverviewDto {
  organization: CorporateOrganizationHeaderDto;
  membership: CorporateMembershipHeaderDto;
  month: string;
  summary: CorporateOverviewSummaryDto;
  recentTrips: CorporateTripDto[];
}

export interface CorporateTripsServiceOptions {
  now?: () => Date;
}

function resolveTripOrderBy(
  sort: ListCorporateTripsQuery["sort"],
): Prisma.TripOrderByWithRelationInput[] {
  switch (sort) {
    case "bookedAt_asc":
      return [{ bookedAt: "asc" }, { reference: "asc" }];
    case "scheduledAt_desc":
      return [{ scheduledAt: "desc" }, { reference: "desc" }];
    case "scheduledAt_asc":
      return [{ scheduledAt: "asc" }, { reference: "asc" }];
    case "bookedAt_desc":
    default:
      return [{ bookedAt: "desc" }, { reference: "desc" }];
  }
}

function buildRoleScopedWhere(ctx: CorporateContext): Prisma.TripWhereInput {
  return {
    organizationId: ctx.organizationId,
    scope: "corporate",
    ...(ctx.role === "employee" ? { requesterMemberId: ctx.memberId } : {}),
  };
}

export function createCorporateTripsService(
  options: CorporateTripsServiceOptions = {},
) {
  const getNow = options.now ?? (() => new Date());

  async function getOverview(
    ctx: CorporateContext,
    userFullName: string,
    query: CorporateOverviewQuery,
  ): Promise<CorporateOverviewDto> {
    const month = query.month ?? getUtcMonthString(getNow());
    const { start, nextStart } = getUtcMonthBounds(month);

    const where: Prisma.TripWhereInput = {
      ...buildRoleScopedWhere(ctx),
      bookedAt: { gte: start, lt: nextStart },
    };

    const [grouped, recentRows] = await Promise.all([
      prisma.trip.groupBy({
        by: ["status"],
        where,
        _count: { _all: true },
        _sum: { fareCents: true },
      }),
      prisma.trip.findMany({
        where,
        orderBy: [{ bookedAt: "desc" }, { reference: "desc" }],
        take: OVERVIEW_RECENT_TRIPS_LIMIT,
        select: CORPORATE_TRIP_SELECT,
      }),
    ]);

    let totalTrips = 0;
    let activeTrips = 0;
    let completedTrips = 0;
    let cancelledTrips = 0;
    let monthlyPaidSpendCents = 0;

    for (const row of grouped) {
      const count = row._count._all;
      totalTrips += count;
      if (row.status === "booked" || row.status === "inProgress") {
        activeTrips += count;
      } else if (row.status === "completed") {
        completedTrips += count;
      } else if (row.status === "cancelled") {
        cancelledTrips += count;
      }
      monthlyPaidSpendCents += row._sum.fareCents ?? 0;
    }

    const summary: CorporateOverviewSummaryDto =
      ctx.role === "admin"
        ? {
            totalTrips,
            activeTrips,
            completedTrips,
            cancelledTrips,
            monthlyPaidSpendCents,
            currency: "USD",
          }
        : { totalTrips, activeTrips, completedTrips, cancelledTrips };

    return {
      organization: { id: ctx.organizationId, name: ctx.organizationName },
      membership: {
        id: ctx.memberId,
        organizationId: ctx.organizationId,
        role: ctx.role,
        status: "active",
        name: userFullName || ctx.displayName || ctx.invitedEmail,
        email: ctx.invitedEmail,
        joinedAt: ctx.joinedAt?.toISOString() ?? null,
      },
      month,
      summary,
      recentTrips: recentRows.map(mapCorporateTripDto),
    };
  }

  async function listTrips(
    ctx: CorporateContext,
    query: ListCorporateTripsQuery,
  ): Promise<{
    trips: CorporateTripDto[];
    availableMonths: string[];
    pagination: PaginationMetaDto;
  }> {
    const where: Prisma.TripWhereInput = buildRoleScopedWhere(ctx);

    if (query.month !== "all") {
      const { start, nextStart } = getUtcMonthBounds(query.month);
      where.bookedAt = { gte: start, lt: nextStart };
    }

    if (query.status !== "all") {
      where.status = query.status;
    }

    const skip = (query.page - 1) * query.limit;

    const monthsPromise =
      ctx.role === "admin"
        ? prisma.$queryRaw<Array<{ month: string }>>`
            SELECT DISTINCT TO_CHAR("booked_at" AT TIME ZONE 'UTC', 'YYYY-MM') AS "month"
            FROM "trips"
            WHERE "organization_id" = ${ctx.organizationId}::uuid
              AND "scope" = 'corporate'
            ORDER BY "month" DESC
          `
        : prisma.$queryRaw<Array<{ month: string }>>`
            SELECT DISTINCT TO_CHAR("booked_at" AT TIME ZONE 'UTC', 'YYYY-MM') AS "month"
            FROM "trips"
            WHERE "organization_id" = ${ctx.organizationId}::uuid
              AND "scope" = 'corporate'
              AND "requester_member_id" = ${ctx.memberId}::uuid
            ORDER BY "month" DESC
          `;

    if (query.search && !hasSearchableToken(query.search)) {
      const monthRows = await monthsPromise;
      return {
        trips: [],
        availableMonths: monthRows.map((row) => row.month),
        pagination: buildPaginationMeta(query.page, query.limit, 0),
      };
    }

    if (query.search) {
      const search = query.search;
      where.OR = [
        { reference: { contains: search, mode: "insensitive" } },
        { passengerName: { contains: search, mode: "insensitive" } },
        { requesterNameSnapshot: { contains: search, mode: "insensitive" } },
        { pickupLocation: { contains: search, mode: "insensitive" } },
        { dropoffLocation: { contains: search, mode: "insensitive" } },
        {
          receipt: {
            is: {
              receiptReference: { contains: search, mode: "insensitive" },
            },
          },
        },
      ];
    }

    const [total, rows, monthRows] = await Promise.all([
      prisma.trip.count({ where }),
      prisma.trip.findMany({
        where,
        orderBy: resolveTripOrderBy(query.sort),
        skip,
        take: query.limit,
        select: CORPORATE_TRIP_SELECT,
      }),
      monthsPromise,
    ]);

    return {
      trips: rows.map(mapCorporateTripDto),
      availableMonths: monthRows.map((row) => row.month),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async function getTripDetail(
    ctx: CorporateContext,
    reference: string,
  ): Promise<{ trip: CorporateTripDetailDto }> {
    const where: Prisma.TripWhereInput = {
      ...buildRoleScopedWhere(ctx),
      ...(UUID_REGEX.test(reference) ? { id: reference } : { reference }),
    };

    const row = await prisma.trip.findFirst({
      where,
      select: CORPORATE_TRIP_DETAIL_SELECT,
    });

    if (!row) {
      throw new AppError({
        statusCode: 404,
        code: "TRIP_NOT_FOUND",
        message: "Corporate trip was not found",
      });
    }

    return { trip: mapCorporateTripDetailDto(row) };
  }

  return { getOverview, listTrips, getTripDetail };
}

export type CorporateTripsService = ReturnType<
  typeof createCorporateTripsService
>;
