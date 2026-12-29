-- BE-007 Contact Inquiries & Transactional Email hardening:
--   1. Add human-readable unique reference (INQ-YYYYMMDD-NNNN) backed by reference_counters.
--   2. Link optional authenticated Single Identity user_id (ON DELETE SET NULL).
--   3. Make country_code nullable to accept canonical E.164 phone numbers cleanly.
--   4. Track post-commit email dispatch state (notification_status, notified_at).
--   5. Enforce defense-in-depth CHECK constraints and lookup indexes.

-- CreateEnum
CREATE TYPE "inquiry_notification_status" AS ENUM ('pending', 'sent', 'failed', 'skipped');

-- AlterTable
ALTER TABLE "inquiries"
  ADD COLUMN "reference" VARCHAR(20),
  ADD COLUMN "user_id" UUID,
  ADD COLUMN "notification_status" "inquiry_notification_status" NOT NULL DEFAULT 'pending',
  ADD COLUMN "notified_at" TIMESTAMPTZ(6),
  ALTER COLUMN "country_code" DROP NOT NULL;

-- Backfill deterministic INQ-YYYYMMDD-NNNN references for any pre-existing rows
WITH numbered AS (
  SELECT
    "id",
    to_char("created_at" AT TIME ZONE 'UTC', 'YYYYMMDD') AS "date_stamp",
    row_number() OVER (
      PARTITION BY to_char("created_at" AT TIME ZONE 'UTC', 'YYYYMMDD')
      ORDER BY "created_at" ASC, "id" ASC
    ) AS "seq"
  FROM "inquiries"
  WHERE "reference" IS NULL
)
UPDATE "inquiries" AS i
SET "reference" = 'INQ-' || n."date_stamp" || '-' || lpad(n."seq"::text, 4, '0')
FROM numbered AS n
WHERE i."id" = n."id";

-- Advance reference_counters for any backfilled inquiry references so new inserts never collide
INSERT INTO "reference_counters" ("scope", "value", "updated_at")
SELECT
  'inquiry:' || substring("reference" FROM 5 FOR 8),
  MAX(substring("reference" FROM 14 FOR 4)::integer),
  CURRENT_TIMESTAMP
FROM "inquiries"
WHERE "reference" ~ '^INQ-[0-9]{8}-[0-9]{4}$'
GROUP BY 1
ON CONFLICT ("scope") DO UPDATE
SET "value" = GREATEST("reference_counters"."value", EXCLUDED."value"),
    "updated_at" = CURRENT_TIMESTAMP;

-- Normalize any pre-existing inquiry emails before adding CHECK constraint
UPDATE "inquiries"
SET "email" = lower(btrim("email"))
WHERE "email" <> lower(btrim("email"));

-- Enforce NOT NULL once backfill completes
ALTER TABLE "inquiries"
  ALTER COLUMN "reference" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "inquiries"
  ADD CONSTRAINT "inquiries_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE UNIQUE INDEX "inquiries_reference_key" ON "inquiries"("reference");

CREATE INDEX "inquiries_email_created_at_idx"
  ON "inquiries"("email", "created_at" DESC);

CREATE INDEX "inquiries_user_id_created_at_idx"
  ON "inquiries"("user_id", "created_at" DESC)
  WHERE "user_id" IS NOT NULL;

-- Defense-in-depth CHECK constraints
ALTER TABLE "inquiries"
  ADD CONSTRAINT "inquiries_reference_format_check"
  CHECK ("reference" ~ '^INQ-[0-9]{8}-[0-9]{4}$');

ALTER TABLE "inquiries"
  ADD CONSTRAINT "inquiries_email_normalized_check"
  CHECK ("email" = lower(btrim("email")) AND length("email") > 0);

ALTER TABLE "inquiries"
  ADD CONSTRAINT "inquiries_message_min_length_check"
  CHECK (length(btrim("message")) >= 10);
