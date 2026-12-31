import { prisma } from "../config/prisma.js";
import type { TripPaymentStatus } from "../generated/prisma/enums.js";
import type { CorporateContext } from "../types/express.js";
import { AppError } from "../utils/app-error.js";
import { hasSearchableToken } from "../utils/search.js";
import type { ListCorporateStatementsQuery } from "../validators/corporate.validator.js";
import type { PaginationMetaDto } from "../utils/pagination.js";
import {
  buildPaginationMeta,
  CORPORATE_TRIP_SELECT,
  getUtcMonthBounds,
  getUtcMonthString,
  mapCorporateTripDto,
  type CorporateTripDto,
} from "./corporate-trip-mapper.js";

export type CorporateStatementCycle = "current" | "closed";

export interface CorporateStatementOrganizationDto {
  id: string;
  name: string;
  taxId: string | null;
}

export interface CorporateStatementSummaryDto {
  id: `STM-${string}`;
  month: string;
  organizationId: string;
  periodStart: string;
  periodEnd: string;
  issuedAt: string;
  cycle: CorporateStatementCycle;
  paymentStatus: TripPaymentStatus;
  currency: string;
  tripCount: number;
  completedCount: number;
  cancelledCount: number;
  totalPaidCents: number;
  cancelledFareCents: number;
}

export interface CorporateStatementDetailDto extends CorporateStatementSummaryDto {
  trips: CorporateTripDto[];
}

export interface CorporateStatementsServiceOptions {
  now?: () => Date;
}

interface GroupedStatementRow {
  month: string;
  trip_count: number;
  completed_count: number;
  cancelled_count: number;
  total_paid_cents: bigint | number;
  cancelled_fare_cents: bigint | number;
}

const ENGLISH_MONTH_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function assertCorporateAdmin(ctx: CorporateContext): void {
  if (ctx.role !== "admin") {
    throw new AppError({
      statusCode: 403,
      code: "CORPORATE_ADMIN_REQUIRED",
      message: "Corporate administrator access is required",
    });
  }
}

function buildStatementPeriodMetadata(
  month: string,
  currentUtcMonth: string,
): {
  id: `STM-${string}`;
  periodStart: string;
  periodEnd: string;
  issuedAt: string;
  cycle: CorporateStatementCycle;
} {
  const { start, nextStart } = getUtcMonthBounds(month);
  const periodEndDate = new Date(nextStart.getTime() - 1);
  const cycle: CorporateStatementCycle =
    month >= currentUtcMonth ? "current" : "closed";
  const issuedAt =
    cycle === "current" ? start.toISOString() : nextStart.toISOString();

  return {
    id: `STM-${month}` as `STM-${string}`,
    periodStart: start.toISOString(),
    periodEnd: periodEndDate.toISOString(),
    issuedAt,
    cycle,
  };
}

function formatUtcEnglishMonthLabel(month: string): string {
  const { start } = getUtcMonthBounds(month);
  return ENGLISH_MONTH_FORMATTER.format(start);
}

async function loadOrganizationForStatement(
  organizationId: string,
): Promise<CorporateStatementOrganizationDto> {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: {
      id: true,
      name: true,
      taxId: true,
    },
  });

  if (!org) {
    throw new AppError({
      statusCode: 404,
      code: "ORGANIZATION_NOT_FOUND",
      message: "Organization was not found",
    });
  }

  return {
    id: org.id,
    name: org.name,
    taxId: org.taxId,
  };
}

export function createCorporateStatementsService(
  options: CorporateStatementsServiceOptions = {},
) {
  const getNow = options.now ?? (() => new Date());

  async function listStatements(
    ctx: CorporateContext,
    query: ListCorporateStatementsQuery,
  ): Promise<{
    organization: CorporateStatementOrganizationDto;
    latestStatement: CorporateStatementSummaryDto | null;
    availablePeriods: string[];
    statements: CorporateStatementSummaryDto[];
    pagination: PaginationMetaDto;
  }> {
    assertCorporateAdmin(ctx);

    const currentUtcMonth = getUtcMonthString(getNow());

    const [organization, groupedRows] = await Promise.all([
      loadOrganizationForStatement(ctx.organizationId),
      prisma.$queryRaw<GroupedStatementRow[]>`
        SELECT
          TO_CHAR("booked_at" AT TIME ZONE 'UTC', 'YYYY-MM') AS "month",
          COUNT(*)::int AS "trip_count",
          COUNT(*) FILTER (WHERE "status" = 'completed')::int AS "completed_count",
          COUNT(*) FILTER (WHERE "status" = 'cancelled')::int AS "cancelled_count",
          COALESCE(SUM("fare_cents"), 0)::bigint AS "total_paid_cents",
          COALESCE(SUM("fare_cents") FILTER (WHERE "status" = 'cancelled'), 0)::bigint AS "cancelled_fare_cents"
        FROM "trips"
        WHERE "organization_id" = ${ctx.organizationId}::uuid
          AND "scope" = 'corporate'
        GROUP BY 1
        ORDER BY 1 DESC
      `,
    ]);

    const allStatements: CorporateStatementSummaryDto[] = groupedRows.map(
      (row) => {
        const meta = buildStatementPeriodMetadata(row.month, currentUtcMonth);
        return {
          ...meta,
          month: row.month,
          organizationId: ctx.organizationId,
          paymentStatus: "paid",
          currency: "USD",
          tripCount: Number(row.trip_count),
          completedCount: Number(row.completed_count),
          cancelledCount: Number(row.cancelled_count),
          totalPaidCents: Number(row.total_paid_cents),
          cancelledFareCents: Number(row.cancelled_fare_cents),
        };
      },
    );

    const latestStatement = allStatements[0] ?? null;
    const availablePeriods = allStatements.map((statement) => statement.month);

    if (query.search && !hasSearchableToken(query.search)) {
      return {
        organization,
        latestStatement,
        availablePeriods,
        statements: [],
        pagination: buildPaginationMeta(query.page, query.limit, 0),
      };
    }

    const searchLower = query.search?.toLowerCase();
    const filtered = allStatements.filter((statement) => {
      if (query.period !== "all" && statement.month !== query.period) {
        return false;
      }
      if (!searchLower) {
        return true;
      }
      const englishLabel = formatUtcEnglishMonthLabel(
        statement.month,
      ).toLowerCase();
      return (
        statement.id.toLowerCase().includes(searchLower) ||
        statement.month.toLowerCase().includes(searchLower) ||
        englishLabel.includes(searchLower)
      );
    });

    const total = filtered.length;
    const startIndex = (query.page - 1) * query.limit;
    const paginated = filtered.slice(startIndex, startIndex + query.limit);

    return {
      organization,
      latestStatement,
      availablePeriods,
      statements: paginated,
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async function getStatementDetail(
    ctx: CorporateContext,
    statementId: string,
  ): Promise<{
    organization: CorporateStatementOrganizationDto;
    statement: CorporateStatementDetailDto;
  }> {
    assertCorporateAdmin(ctx);

    const month = statementId.slice(4);
    const currentUtcMonth = getUtcMonthString(getNow());
    const { start, nextStart } = getUtcMonthBounds(month);

    const [organization, tripRows] = await Promise.all([
      loadOrganizationForStatement(ctx.organizationId),
      prisma.trip.findMany({
        where: {
          organizationId: ctx.organizationId,
          scope: "corporate",
          bookedAt: {
            gte: start,
            lt: nextStart,
          },
        },
        orderBy: [{ bookedAt: "desc" }, { reference: "desc" }],
        select: CORPORATE_TRIP_SELECT,
      }),
    ]);

    if (tripRows.length === 0) {
      throw new AppError({
        statusCode: 404,
        code: "STATEMENT_NOT_FOUND",
        message: "Corporate expense statement was not found",
      });
    }

    const trips = tripRows.map(mapCorporateTripDto);
    let completedCount = 0;
    let cancelledCount = 0;
    let totalPaidCents = 0;
    let cancelledFareCents = 0;

    for (const trip of trips) {
      totalPaidCents += trip.fareCents;
      if (trip.status === "completed") {
        completedCount += 1;
      } else if (trip.status === "cancelled") {
        cancelledCount += 1;
        cancelledFareCents += trip.fareCents;
      }
    }

    const meta = buildStatementPeriodMetadata(month, currentUtcMonth);

    return {
      organization,
      statement: {
        ...meta,
        month,
        organizationId: ctx.organizationId,
        paymentStatus: "paid",
        currency: "USD",
        tripCount: trips.length,
        completedCount,
        cancelledCount,
        totalPaidCents,
        cancelledFareCents,
        trips,
      },
    };
  }

  return {
    listStatements,
    getStatementDetail,
  };
}

export type CorporateStatementsService = ReturnType<
  typeof createCorporateStatementsService
>;
