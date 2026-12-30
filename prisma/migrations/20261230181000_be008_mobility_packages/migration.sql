-- BE-008 Database-driven fixed mobility packages and per-class pricing columns.
-- Strictly additive migration: zero changes to existing booking_holds, trips,
-- payments, or receipts snapshot columns.

-- AlterTable: vehicle_classes
ALTER TABLE "vehicle_classes"
  ADD COLUMN "package_supplement_cents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "on_demand_premium_cents" INTEGER NOT NULL DEFAULT 1500;

-- Backfill canonical package supplements for existing vehicle classes immediately
UPDATE "vehicle_classes"
SET "package_supplement_cents" = CASE "slug"
  WHEN 'luxury-sedan' THEN 5500
  WHEN 'executive-suv' THEN 7000
  ELSE 0
END;

ALTER TABLE "vehicle_classes"
  ADD CONSTRAINT "vehicle_classes_package_supplement_cents_check"
  CHECK ("package_supplement_cents" >= 0);

ALTER TABLE "vehicle_classes"
  ADD CONSTRAINT "vehicle_classes_on_demand_premium_cents_check"
  CHECK ("on_demand_premium_cents" >= 0);

-- CreateTable: mobility_packages
CREATE TABLE "mobility_packages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "slug" VARCHAR(64) NOT NULL,
  "name_en" VARCHAR(120) NOT NULL,
  "name_ar" VARCHAR(120) NOT NULL,
  "name_fr" VARCHAR(120) NOT NULL,
  "base_fare_cents" INTEGER NOT NULL,
  "currency" CHAR(3) NOT NULL DEFAULT 'USD',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "image_url" VARCHAR(512),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "mobility_packages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mobility_packages_slug_format_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "mobility_packages_base_fare_cents_check" CHECK ("base_fare_cents" > 0),
  CONSTRAINT "mobility_packages_currency_format_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "mobility_packages_sort_order_check" CHECK ("sort_order" >= 0),
  CONSTRAINT "mobility_packages_image_url_not_blank_check" CHECK ("image_url" IS NULL OR char_length(btrim("image_url")) > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "mobility_packages_slug_key" ON "mobility_packages"("slug");

-- CreateIndex
CREATE INDEX "mobility_packages_is_active_sort_order_idx" ON "mobility_packages"("is_active", "sort_order");
