import type { Prisma } from "../generated/prisma/client.js";

/**
 * Atomically inserts or increments a row-locked reference counter sequence
 * (`trip:YYYYMMDD`, `receipt:YYYYMM`, or `inquiry:YYYYMMDD`) inside the
 * caller's active PostgreSQL transaction.
 */
export async function incrementReferenceCounter(
  tx: Prisma.TransactionClient,
  scope: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ value: number }>>`
    INSERT INTO "reference_counters" ("scope", "value", "updated_at")
    VALUES (${scope}, 1, NOW())
    ON CONFLICT ("scope") DO UPDATE
    SET "value" = "reference_counters"."value" + 1,
        "updated_at" = NOW()
    RETURNING "value"
  `;
  return rows[0]?.value ?? 0;
}
