-- CreateEnum
CREATE TYPE "verification_token_purpose" AS ENUM ('email_verification', 'password_reset', 'corporate_invite');

-- CreateEnum
CREATE TYPE "corporate_role" AS ENUM ('admin', 'employee');

-- CreateEnum
CREATE TYPE "member_status" AS ENUM ('active', 'pending', 'disabled');

-- CreateEnum
CREATE TYPE "booking_service" AS ENUM ('pointToPoint', 'hourly');

-- CreateEnum
CREATE TYPE "booking_timing" AS ENUM ('scheduled', 'onDemand');

-- CreateEnum
CREATE TYPE "pricing_kind" AS ENUM ('fixedPackage', 'customQuote');

-- CreateEnum
CREATE TYPE "booking_hold_status" AS ENUM ('active', 'consumed', 'expired', 'released');

-- CreateEnum
CREATE TYPE "trip_scope" AS ENUM ('personal', 'corporate');

-- CreateEnum
CREATE TYPE "trip_lifecycle_status" AS ENUM ('booked', 'inProgress', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "trip_payment_status" AS ENUM ('paid');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('pending', 'succeeded', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "inquiry_topic" AS ENUM ('general', 'corporate');

-- CreateEnum
CREATE TYPE "inquiry_status" AS ENUM ('new', 'reviewed', 'archived');

-- CreateEnum
CREATE TYPE "supported_locale" AS ENUM ('ar', 'en', 'fr');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT,
    "full_name" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(32),
    "email_verified_at" TIMESTAMPTZ(6),
    "google_sub" VARCHAR(255),
    "token_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "purpose" "verification_token_purpose" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "tax_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_members" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "invited_email" VARCHAR(254) NOT NULL,
    "display_name" VARCHAR(120),
    "role" "corporate_role" NOT NULL,
    "status" "member_status" NOT NULL,
    "invited_by_user_id" UUID,
    "invited_at" TIMESTAMPTZ(6),
    "joined_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_classes" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(40) NOT NULL,
    "name_en" VARCHAR(80) NOT NULL,
    "name_ar" VARCHAR(80) NOT NULL,
    "name_fr" VARCHAR(80) NOT NULL,
    "max_passengers" INTEGER NOT NULL,
    "max_luggage" INTEGER NOT NULL,
    "base_fare_cents" INTEGER NOT NULL,
    "hourly_rate_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "vehicle_classes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_models" (
    "id" UUID NOT NULL,
    "vehicle_class_id" UUID NOT NULL,
    "slug" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(120) NOT NULL,
    "price_delta_cents" INTEGER NOT NULL DEFAULT 0,
    "is_available" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "vehicle_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_holds" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "organization_id" UUID,
    "service" "booking_service" NOT NULL,
    "timing" "booking_timing" NOT NULL,
    "pickup_location" VARCHAR(255) NOT NULL,
    "dropoff_location" VARCHAR(255),
    "hours" INTEGER,
    "scheduled_at" TIMESTAMPTZ(6) NOT NULL,
    "passengers_count" INTEGER NOT NULL,
    "luggage_count" INTEGER NOT NULL,
    "vehicle_class_id" UUID NOT NULL,
    "vehicle_model_id" UUID,
    "pricing_kind" "pricing_kind" NOT NULL,
    "package_id" VARCHAR(64),
    "quoted_fare_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "contact_name" VARCHAR(120) NOT NULL,
    "contact_email" VARCHAR(254) NOT NULL,
    "contact_phone" VARCHAR(32) NOT NULL,
    "passenger_name" VARCHAR(120) NOT NULL,
    "passenger_phone" VARCHAR(32),
    "is_airport_pickup" BOOLEAN NOT NULL DEFAULT false,
    "flight_number" VARCHAR(24),
    "status" "booking_hold_status" NOT NULL DEFAULT 'active',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trips" (
    "id" UUID NOT NULL,
    "reference" VARCHAR(20) NOT NULL,
    "scope" "trip_scope" NOT NULL,
    "booking_hold_id" UUID,
    "user_id" UUID,
    "organization_id" UUID,
    "requester_member_id" UUID,
    "service" "booking_service" NOT NULL,
    "timing" "booking_timing" NOT NULL,
    "status" "trip_lifecycle_status" NOT NULL DEFAULT 'booked',
    "payment_status" "trip_payment_status" NOT NULL DEFAULT 'paid',
    "pickup_location" VARCHAR(255) NOT NULL,
    "dropoff_location" VARCHAR(255),
    "hours" INTEGER,
    "scheduled_at" TIMESTAMPTZ(6) NOT NULL,
    "booked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "vehicle_class_slug" VARCHAR(40) NOT NULL,
    "vehicle_class_name_snapshot" VARCHAR(80) NOT NULL,
    "vehicle_model_snapshot" VARCHAR(120),
    "pricing_kind" "pricing_kind" NOT NULL,
    "package_id" VARCHAR(64),
    "fare_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "requester_name_snapshot" VARCHAR(120),
    "contact_name" VARCHAR(120) NOT NULL,
    "contact_email" VARCHAR(254) NOT NULL,
    "contact_phone" VARCHAR(32) NOT NULL,
    "passenger_name" VARCHAR(120) NOT NULL,
    "passenger_phone" VARCHAR(32),
    "is_airport_pickup" BOOLEAN NOT NULL DEFAULT false,
    "flight_number" VARCHAR(24),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "trip_id" UUID,
    "booking_hold_id" UUID,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "status" "payment_status" NOT NULL DEFAULT 'pending',
    "provider" VARCHAR(40) NOT NULL,
    "provider_reference" VARCHAR(128),
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receipts" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "receipt_reference" VARCHAR(20) NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "snapshot_json" JSONB NOT NULL,

    CONSTRAINT "receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inquiries" (
    "id" UUID NOT NULL,
    "topic" "inquiry_topic" NOT NULL,
    "full_name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "country_code" VARCHAR(8) NOT NULL,
    "phone" VARCHAR(32) NOT NULL,
    "message" TEXT NOT NULL,
    "locale" "supported_locale" NOT NULL,
    "status" "inquiry_status" NOT NULL DEFAULT 'new',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inquiries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_google_sub_key" ON "users"("google_sub");

-- CreateIndex
CREATE INDEX "verification_tokens_email_purpose_expires_at_idx" ON "verification_tokens"("email", "purpose", "expires_at");

-- CreateIndex
CREATE INDEX "verification_tokens_user_id_purpose_idx" ON "verification_tokens"("user_id", "purpose");

-- CreateIndex
CREATE INDEX "organization_members_organization_id_status_role_idx" ON "organization_members"("organization_id", "status", "role");

-- CreateIndex
CREATE UNIQUE INDEX "organization_members_organization_id_invited_email_key" ON "organization_members"("organization_id", "invited_email");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_classes_slug_key" ON "vehicle_classes"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_models_slug_key" ON "vehicle_models"("slug");

-- CreateIndex
CREATE INDEX "vehicle_models_vehicle_class_id_is_available_idx" ON "vehicle_models"("vehicle_class_id", "is_available");

-- CreateIndex
CREATE INDEX "booking_holds_status_expires_at_idx" ON "booking_holds"("status", "expires_at");

-- CreateIndex
CREATE INDEX "booking_holds_user_id_status_idx" ON "booking_holds"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "trips_reference_key" ON "trips"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "trips_booking_hold_id_key" ON "trips"("booking_hold_id");

-- CreateIndex
CREATE INDEX "trips_user_id_booked_at_idx" ON "trips"("user_id", "booked_at" DESC);

-- CreateIndex
CREATE INDEX "trips_organization_id_booked_at_idx" ON "trips"("organization_id", "booked_at" DESC);

-- CreateIndex
CREATE INDEX "trips_organization_id_requester_member_id_booked_at_idx" ON "trips"("organization_id", "requester_member_id", "booked_at" DESC);

-- CreateIndex
CREATE INDEX "trips_status_idx" ON "trips"("status");

-- CreateIndex
CREATE UNIQUE INDEX "payments_idempotency_key_key" ON "payments"("idempotency_key");

-- CreateIndex
CREATE INDEX "payments_trip_id_status_idx" ON "payments"("trip_id", "status");

-- CreateIndex
CREATE INDEX "payments_booking_hold_id_idx" ON "payments"("booking_hold_id");

-- CreateIndex
CREATE UNIQUE INDEX "receipts_trip_id_key" ON "receipts"("trip_id");

-- CreateIndex
CREATE UNIQUE INDEX "receipts_payment_id_key" ON "receipts"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "receipts_receipt_reference_key" ON "receipts"("receipt_reference");

-- CreateIndex
CREATE INDEX "inquiries_status_created_at_idx" ON "inquiries"("status", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "verification_tokens" ADD CONSTRAINT "verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_invited_by_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_models" ADD CONSTRAINT "vehicle_models_vehicle_class_id_fkey" FOREIGN KEY ("vehicle_class_id") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_holds" ADD CONSTRAINT "booking_holds_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_holds" ADD CONSTRAINT "booking_holds_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_holds" ADD CONSTRAINT "booking_holds_vehicle_class_id_fkey" FOREIGN KEY ("vehicle_class_id") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_holds" ADD CONSTRAINT "booking_holds_vehicle_model_id_fkey" FOREIGN KEY ("vehicle_model_id") REFERENCES "vehicle_models"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_booking_hold_id_fkey" FOREIGN KEY ("booking_hold_id") REFERENCES "booking_holds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_requester_member_id_fkey" FOREIGN KEY ("requester_member_id") REFERENCES "organization_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_booking_hold_id_fkey" FOREIGN KEY ("booking_hold_id") REFERENCES "booking_holds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- PostgreSQL Defense-in-Depth Constraints & Partial Unique Indexes
ALTER TABLE "trips"
  ADD CONSTRAINT "trips_scope_organization_check"
  CHECK (
    ("scope" = 'corporate' AND "organization_id" IS NOT NULL)
    OR ("scope" = 'personal' AND "organization_id" IS NULL)
  );

ALTER TABLE "trips"
  ADD CONSTRAINT "trips_fare_cents_positive_check"
  CHECK ("fare_cents" > 0);

ALTER TABLE "trips"
  ADD CONSTRAINT "trips_reference_format_check"
  CHECK ("reference" ~ '^MSR-[0-9]{8}-[0-9]{4}$');

ALTER TABLE "booking_holds"
  ADD CONSTRAINT "booking_holds_quoted_fare_cents_positive_check"
  CHECK ("quoted_fare_cents" > 0);

ALTER TABLE "booking_holds"
  ADD CONSTRAINT "booking_holds_ondemand_class_only_check"
  CHECK ("timing" <> 'onDemand' OR "vehicle_model_id" IS NULL);

ALTER TABLE "booking_holds"
  ADD CONSTRAINT "booking_holds_hourly_hours_check"
  CHECK ("service" <> 'hourly' OR ("hours" IS NOT NULL AND "hours" > 0));

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_amount_cents_positive_check"
  CHECK ("amount_cents" > 0);

ALTER TABLE "receipts"
  ADD CONSTRAINT "receipts_amount_cents_positive_check"
  CHECK ("amount_cents" > 0);

ALTER TABLE "receipts"
  ADD CONSTRAINT "receipts_reference_format_check"
  CHECK ("receipt_reference" ~ '^RCP-[0-9]{6}-[0-9]{4}$');

CREATE UNIQUE INDEX "organization_members_org_user_not_null_key"
  ON "organization_members" ("organization_id", "user_id")
  WHERE "user_id" IS NOT NULL;

CREATE UNIQUE INDEX "payments_trip_id_succeeded_key"
  ON "payments" ("trip_id")
  WHERE "status" = 'succeeded' AND "trip_id" IS NOT NULL;
