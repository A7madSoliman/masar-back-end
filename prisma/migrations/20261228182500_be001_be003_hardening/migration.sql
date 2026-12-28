-- AlterTable: add stable catalog identifiers to trips
ALTER TABLE "trips"
  ADD COLUMN "vehicle_class_id" UUID,
  ADD COLUMN "vehicle_model_id" UUID;

-- Safe idempotent backfill for any existing trip rows
UPDATE "trips" AS t
SET "vehicle_class_id" = vc."id"
FROM "vehicle_classes" AS vc
WHERE t."vehicle_class_id" IS NULL
  AND t."vehicle_class_slug" = vc."slug";

-- Pass 1: Exact slug match for vehicle_model_id (vehicle_models.slug is UNIQUE)
UPDATE "trips" AS t
SET "vehicle_model_id" = vm."id"
FROM "vehicle_models" AS vm
WHERE t."vehicle_model_id" IS NULL
  AND t."vehicle_class_id" IS NOT NULL
  AND t."vehicle_model_snapshot" IS NOT NULL
  AND vm."vehicle_class_id" = t."vehicle_class_id"
  AND vm."slug" = t."vehicle_model_snapshot";

-- Pass 2: Unambiguous display_name match within the same class (leaves ambiguous rows NULL)
UPDATE "trips" AS t
SET "vehicle_model_id" = matched."model_id"
FROM (
  SELECT
    "vehicle_class_id",
    "display_name",
    MIN("id"::text)::uuid AS "model_id"
  FROM "vehicle_models"
  GROUP BY "vehicle_class_id", "display_name"
  HAVING COUNT(*) = 1
) AS matched
WHERE t."vehicle_model_id" IS NULL
  AND t."vehicle_class_id" IS NOT NULL
  AND t."vehicle_model_snapshot" IS NOT NULL
  AND matched."vehicle_class_id" = t."vehicle_class_id"
  AND matched."display_name" = t."vehicle_model_snapshot";

-- AddForeignKey
ALTER TABLE "trips"
  ADD CONSTRAINT "trips_vehicle_class_id_fkey"
  FOREIGN KEY ("vehicle_class_id") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips"
  ADD CONSTRAINT "trips_vehicle_model_id_fkey"
  FOREIGN KEY ("vehicle_model_id") REFERENCES "vehicle_models"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateIndex: organization_members lookup indexes (BE-006 readiness)
CREATE INDEX "organization_members_user_id_status_idx"
  ON "organization_members"("user_id", "status");

CREATE INDEX "organization_members_invited_email_status_idx"
  ON "organization_members"("invited_email", "status");

-- Partial Composite Availability Indexes (BE-003)
CREATE INDEX "booking_holds_active_class_scheduled_idx"
  ON "booking_holds" ("vehicle_class_id", "scheduled_at")
  WHERE "status" = 'active';

CREATE INDEX "trips_active_class_scheduled_idx"
  ON "trips" ("vehicle_class_id", "scheduled_at")
  WHERE "status" IN ('booked', 'inProgress');

-- PostgreSQL Defense-in-Depth Numeric CHECK Constraints (BE-001)
ALTER TABLE "users"
  ADD CONSTRAINT "users_token_version_non_negative_check"
  CHECK ("token_version" >= 0);

ALTER TABLE "verification_tokens"
  ADD CONSTRAINT "verification_tokens_attempts_non_negative_check"
  CHECK ("attempts" >= 0);

ALTER TABLE "vehicle_classes"
  ADD CONSTRAINT "vehicle_classes_max_passengers_positive_check"
  CHECK ("max_passengers" > 0);

ALTER TABLE "vehicle_classes"
  ADD CONSTRAINT "vehicle_classes_max_luggage_non_negative_check"
  CHECK ("max_luggage" >= 0);

ALTER TABLE "vehicle_classes"
  ADD CONSTRAINT "vehicle_classes_base_fare_cents_positive_check"
  CHECK ("base_fare_cents" > 0);

ALTER TABLE "vehicle_classes"
  ADD CONSTRAINT "vehicle_classes_hourly_rate_cents_positive_check"
  CHECK ("hourly_rate_cents" > 0);

ALTER TABLE "vehicle_models"
  ADD CONSTRAINT "vehicle_models_price_delta_cents_non_negative_check"
  CHECK ("price_delta_cents" >= 0);

ALTER TABLE "booking_holds"
  ADD CONSTRAINT "booking_holds_passengers_count_positive_check"
  CHECK ("passengers_count" > 0);

ALTER TABLE "booking_holds"
  ADD CONSTRAINT "booking_holds_luggage_count_non_negative_check"
  CHECK ("luggage_count" >= 0);
