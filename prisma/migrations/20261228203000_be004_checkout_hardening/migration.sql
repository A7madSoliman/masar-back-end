-- BE-004 checkout hardening:
--   1. Store a canonical request fingerprint on payments for strict Idempotency-Key replay validation.
--   2. Allow at most one in-flight `pending` payment per booking hold (partial unique index).
--   3. Allocate trip/receipt references atomically through `reference_counters` instead of random suffixes.

-- AlterTable: nullable for legacy/seeded payment rows (verified only when non-null)
ALTER TABLE "payments"
  ADD COLUMN "request_fingerprint" CHAR(64);

-- CreateTable: atomic per-day (trip:YYYYMMDD) and per-month (receipt:YYYYMM) reference counters
CREATE TABLE "reference_counters" (
    "scope" VARCHAR(32) NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reference_counters_pkey" PRIMARY KEY ("scope")
);

-- Defense-in-depth constraints
ALTER TABLE "reference_counters"
  ADD CONSTRAINT "reference_counters_value_non_negative_check"
  CHECK ("value" >= 0);

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_request_fingerprint_format_check"
  CHECK ("request_fingerprint" IS NULL OR "request_fingerprint" ~ '^[0-9a-f]{64}$');

-- Partial unique index: at most one in-flight pending payment per booking hold.
CREATE UNIQUE INDEX "payments_booking_hold_id_pending_key"
  ON "payments" ("booking_hold_id")
  WHERE "status" = 'pending';

-- Backfill counters from any pre-existing trip/receipt references so new deterministic
-- allocations can never collide with historical rows.
INSERT INTO "reference_counters" ("scope", "value", "updated_at")
SELECT
  'trip:' || substring("reference" FROM 5 FOR 8),
  MAX(substring("reference" FROM 14 FOR 4)::integer),
  CURRENT_TIMESTAMP
FROM "trips"
WHERE "reference" ~ '^MSR-[0-9]{8}-[0-9]{4}$'
GROUP BY 1
ON CONFLICT ("scope") DO UPDATE
SET "value" = GREATEST("reference_counters"."value", EXCLUDED."value"),
    "updated_at" = CURRENT_TIMESTAMP;

INSERT INTO "reference_counters" ("scope", "value", "updated_at")
SELECT
  'receipt:' || substring("receipt_reference" FROM 5 FOR 6),
  MAX(substring("receipt_reference" FROM 12 FOR 4)::integer),
  CURRENT_TIMESTAMP
FROM "receipts"
WHERE "receipt_reference" ~ '^RCP-[0-9]{6}-[0-9]{4}$'
GROUP BY 1
ON CONFLICT ("scope") DO UPDATE
SET "value" = GREATEST("reference_counters"."value", EXCLUDED."value"),
    "updated_at" = CURRENT_TIMESTAMP;
