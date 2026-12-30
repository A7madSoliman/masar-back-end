# MASAR Backend Database Schema Blueprint

This document defines the approved PostgreSQL relational schema blueprint for `masar-back-end`, implemented via Prisma ORM starting in `BE-001` and evolved through `BE-007`.

## Conventions

- **Engine:** PostgreSQL with `TIMESTAMPTZ` for all timestamps (always stored in **UTC**; display timezone `Africa/Cairo` is applied at the presentation layer).
- **Primary keys:** UUID (`gen_random_uuid()` / Prisma `uuid()`).
- **Money:** Integer cents (`INTEGER`, e.g., `12000` = `$120.00` USD). Never use `FLOAT` or `REAL` for currency.
- **Naming:** `snake_case` tables and columns in PostgreSQL; camelCase mapped in TypeScript/Prisma via `@map` / `@@map`.
- **Emails:** Normalized trimmed lowercase before storage and lookup.
- **References:**
  - Trip reference: `MSR-YYYYMMDD-NNNN` (`^MSR-\d{8}-\d{4}$`)
  - Individual prepaid receipt reference: `RCP-YYYYMM-NNNN` (`^RCP-\d{6}-\d{4}$`)
  - Corporate monthly statement ID: `STM-YYYY-MM` (**derived**, never stored as a table)
  - Public contact inquiry reference: `INQ-YYYYMMDD-NNNN` (`^INQ-\d{8}-\d{4}$`)

## Entity Overview

```text
users ──< verification_tokens
users ──< organization_members >── organizations
vehicle_classes ──< vehicle_models
booking_holds >── vehicle_classes / vehicle_models
booking_holds ──? trips ──1 payments ──1 receipts
users / organizations / organization_members ──< trips
users ──< inquiries
reference_counters (standalone atomic trip/receipt/inquiry reference sequences)
```

---

## Tables

### 1. `users`

Single Identity account shared across personal bookings/account and corporate workspace memberships.

| Column              | Type           | Constraints / Notes                                              |
| ------------------- | -------------- | ---------------------------------------------------------------- |
| `id`                | `UUID`         | PK                                                               |
| `email`             | `VARCHAR(254)` | `NOT NULL`, `UNIQUE` (normalized lowercase)                      |
| `password_hash`     | `TEXT`         | `NULL` (nullable for Google-only or invited-before-signup flows) |
| `full_name`         | `VARCHAR(120)` | `NOT NULL`                                                       |
| `phone`             | `VARCHAR(32)`  | `NULL`                                                           |
| `email_verified_at` | `TIMESTAMPTZ`  | `NULL`                                                           |
| `google_sub`        | `VARCHAR(255)` | `UNIQUE`, `NULL`                                                 |
| `token_version`     | `INTEGER`      | `NOT NULL DEFAULT 0`, `CHECK (token_version >= 0)`               |
| `created_at`        | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                         |
| `updated_at`        | `TIMESTAMPTZ`  | `NOT NULL`                                                       |

**Never expose** `password_hash` or `google_sub` in public API responses or logs.

---

### 2. `verification_tokens`

One-time hashed tokens for email verification OTPs, password resets, and corporate invitations.

| Column                   | Type           | Constraints / Notes                                                                                          |
| ------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------ |
| `id`                     | `UUID`         | PK                                                                                                           |
| `user_id`                | `UUID`         | `NULL`, FK → `users(id)` (`ON DELETE CASCADE`)                                                               |
| `organization_member_id` | `UUID`         | `NULL`, FK → `organization_members(id)` (`ON DELETE CASCADE`) — required when `purpose = 'corporate_invite'` |
| `email`                  | `VARCHAR(254)` | `NOT NULL` (normalized lowercase)                                                                            |
| `purpose`                | `VARCHAR(32)`  | `NOT NULL`, `CHECK (purpose IN ('email_verification', 'password_reset', 'corporate_invite'))`                |
| `token_hash`             | `TEXT`         | `NOT NULL` (never store raw OTP/token)                                                                       |
| `attempts`               | `INTEGER`      | `NOT NULL DEFAULT 0`, `CHECK (attempts >= 0)`                                                                |
| `expires_at`             | `TIMESTAMPTZ`  | `NOT NULL`                                                                                                   |
| `consumed_at`            | `TIMESTAMPTZ`  | `NULL`                                                                                                       |
| `created_at`             | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                                                                     |

**Constraints & Indexes:**

- `CHECK ((purpose = 'corporate_invite' AND organization_member_id IS NOT NULL) OR (purpose <> 'corporate_invite' AND organization_member_id IS NULL))` — enforces per-member isolation of corporate invite tokens
- `(email, purpose, expires_at)` — lookup active unexpired tokens
- `(user_id, purpose)` — invalidate previous tokens per user/purpose
- `(organization_member_id, purpose)` — per-member invite resend/cancel invalidation and Single Identity consumption
- `(purpose, token_hash)` — constant-time lookup during authenticated invite token acceptance

---

### 3. `organizations`

Corporate tenants using the prepaid MASAR corporate workspace.

| Column       | Type           | Constraints / Notes                         |
| ------------ | -------------- | ------------------------------------------- |
| `id`         | `UUID`         | PK                                          |
| `name`       | `VARCHAR(160)` | `NOT NULL`                                  |
| `tax_id`     | `VARCHAR(64)`  | `NULL` (shown on corporate statements only) |
| `created_at` | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                    |
| `updated_at` | `TIMESTAMPTZ`  | `NOT NULL`                                  |

---

### 4. `organization_members`

Membership link between `organizations` and `users` (Single Identity), supporting pending invitations before account creation.

| Column               | Type           | Constraints / Notes                                                                |
| -------------------- | -------------- | ---------------------------------------------------------------------------------- |
| `id`                 | `UUID`         | PK                                                                                 |
| `organization_id`    | `UUID`         | `NOT NULL`, FK → `organizations(id)` (`ON DELETE CASCADE`)                         |
| `user_id`            | `UUID`         | `NULL`, FK → `users(id)` (`ON DELETE SET NULL`) — **nullable for pending invites** |
| `invited_email`      | `VARCHAR(254)` | `NOT NULL` (normalized lowercase)                                                  |
| `display_name`       | `VARCHAR(120)` | `NULL` (optional name supplied during invite)                                      |
| `role`               | `VARCHAR(16)`  | `NOT NULL`, `CHECK (role IN ('admin', 'employee'))`                                |
| `status`             | `VARCHAR(16)`  | `NOT NULL`, `CHECK (status IN ('active', 'pending', 'disabled'))`                  |
| `invited_by_user_id` | `UUID`         | `NULL`, FK → `users(id)` (`ON DELETE SET NULL`)                                    |
| `invited_at`         | `TIMESTAMPTZ`  | `NULL`                                                                             |
| `joined_at`          | `TIMESTAMPTZ`  | `NULL`                                                                             |
| `created_at`         | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                                           |
| `updated_at`         | `TIMESTAMPTZ`  | `NOT NULL`                                                                         |

**Constraints & Indexes:**

- `UNIQUE (organization_id, invited_email)` — prevents duplicate invites across all statuses (`active`, `pending`, `disabled`)
- Partial unique index: `UNIQUE (organization_id, user_id) WHERE user_id IS NOT NULL` — one membership record per user per organization
- `CHECK (invited_email = lower(btrim(invited_email)) AND length(invited_email) > 0)` — enforces normalized lowercase invite emails in PostgreSQL
- `CHECK (status <> 'pending' OR (user_id IS NULL AND joined_at IS NULL))` — ensures pending invitations remain unlinked until verified Single Identity activation
- Index: `(organization_id, status, role)` — fast roster filtering and transactional Last Active Admin counting
- Index: `(user_id, status)` — fast Single Identity membership lookups (`/auth/me`, `/account/profile`, corporate tenant guards)
- Index: `(invited_email, status)` — fast pending invitation activation during email verification and Google OAuth

---

### 5. `vehicle_classes`

Customer-selectable vehicle tiers. MASAR assigns physical vehicles internally; registration plates are never exposed.

| Column                     | Type          | Constraints / Notes                                                       |
| -------------------------- | ------------- | ------------------------------------------------------------------------- |
| `id`                       | `UUID`        | PK                                                                        |
| `slug`                     | `VARCHAR(40)` | `NOT NULL`, `UNIQUE` (`executive-sedan`, `luxury-sedan`, `executive-suv`) |
| `name_en`                  | `VARCHAR(80)` | `NOT NULL`                                                                |
| `name_ar`                  | `VARCHAR(80)` | `NOT NULL`                                                                |
| `name_fr`                  | `VARCHAR(80)` | `NOT NULL`                                                                |
| `max_passengers`           | `INTEGER`     | `NOT NULL`, `CHECK (max_passengers > 0)`                                  |
| `max_luggage`              | `INTEGER`     | `NOT NULL`, `CHECK (max_luggage >= 0)`                                    |
| `base_fare_cents`          | `INTEGER`     | `NOT NULL`, `CHECK (base_fare_cents > 0)`                                 |
| `hourly_rate_cents`        | `INTEGER`     | `NOT NULL`, `CHECK (hourly_rate_cents > 0)`                               |
| `package_supplement_cents` | `INTEGER`     | `NOT NULL DEFAULT 0`, `CHECK (package_supplement_cents >= 0)`             |
| `on_demand_premium_cents`  | `INTEGER`     | `NOT NULL DEFAULT 1500`, `CHECK (on_demand_premium_cents >= 0)`           |
| `currency`                 | `CHAR(3)`     | `NOT NULL DEFAULT 'USD'`                                                  |
| `is_active`                | `BOOLEAN`     | `NOT NULL DEFAULT true`                                                   |
| `sort_order`               | `INTEGER`     | `NOT NULL DEFAULT 0`                                                      |
| `created_at`               | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()`                                                  |
| `updated_at`               | `TIMESTAMPTZ` | `NOT NULL`                                                                |

---

### 5b. `mobility_packages` (`BE-008`)

Database-driven fixed-route mobility packages. `booking_holds.package_id` and `trips.package_id` remain scalar snapshot strings with **no foreign key** so historical bookings and receipts stay immutable when packages are repriced or deactivated.

| Column            | Type           | Constraints / Notes                                                      |
| ----------------- | -------------- | ------------------------------------------------------------------------ |
| `id`              | `UUID`         | PK, `DEFAULT gen_random_uuid()`                                          |
| `slug`            | `VARCHAR(64)`  | `NOT NULL`, `UNIQUE`, `CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')`        |
| `name_en`         | `VARCHAR(120)` | `NOT NULL`                                                               |
| `name_ar`         | `VARCHAR(120)` | `NOT NULL`                                                               |
| `name_fr`         | `VARCHAR(120)` | `NOT NULL`                                                               |
| `base_fare_cents` | `INTEGER`      | `NOT NULL`, `CHECK (base_fare_cents > 0)`                                |
| `currency`        | `CHAR(3)`      | `NOT NULL DEFAULT 'USD'`, `CHECK (currency ~ '^[A-Z]{3}$')`              |
| `is_active`       | `BOOLEAN`      | `NOT NULL DEFAULT true`                                                  |
| `sort_order`      | `INTEGER`      | `NOT NULL DEFAULT 0`, `CHECK (sort_order >= 0)`                          |
| `image_url`       | `VARCHAR(512)` | `NULL`, `CHECK (image_url IS NULL OR char_length(btrim(image_url)) > 0)` |
| `created_at`      | `TIMESTAMPTZ`  | `NOT NULL DEFAULT CURRENT_TIMESTAMP`                                     |
| `updated_at`      | `TIMESTAMPTZ`  | `NOT NULL DEFAULT CURRENT_TIMESTAMP`                                     |

**Index:** `(is_active, sort_order)`

---

### 6. `vehicle_models`

Specific models eligible **only** for `scheduled` trips (`onDemand` trips are class-only).

| Column              | Type           | Constraints / Notes                                           |
| ------------------- | -------------- | ------------------------------------------------------------- |
| `id`                | `UUID`         | PK                                                            |
| `vehicle_class_id`  | `UUID`         | `NOT NULL`, FK → `vehicle_classes(id)` (`ON DELETE RESTRICT`) |
| `slug`              | `VARCHAR(64)`  | `NOT NULL`, `UNIQUE`                                          |
| `display_name`      | `VARCHAR(120)` | `NOT NULL`                                                    |
| `price_delta_cents` | `INTEGER`      | `NOT NULL DEFAULT 0`, `CHECK (price_delta_cents >= 0)`        |
| `is_available`      | `BOOLEAN`      | `NOT NULL DEFAULT true`                                       |
| `created_at`        | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                      |
| `updated_at`        | `TIMESTAMPTZ`  | `NOT NULL`                                                    |

**Index:** `(vehicle_class_id, is_available)`

---

### 7. `booking_holds`

Temporary expiring reservation hold created after availability revalidation and before online prepaid payment.

| Column              | Type           | Constraints / Notes                                                           |
| ------------------- | -------------- | ----------------------------------------------------------------------------- |
| `id`                | `UUID`         | PK                                                                            |
| `user_id`           | `UUID`         | `NULL`, FK → `users(id)` (`ON DELETE SET NULL`) — nullable for guest checkout |
| `organization_id`   | `UUID`         | `NULL`, FK → `organizations(id)` (`ON DELETE SET NULL`)                       |
| `service`           | `VARCHAR(16)`  | `NOT NULL`, `CHECK (service IN ('pointToPoint', 'hourly'))`                   |
| `timing`            | `VARCHAR(16)`  | `NOT NULL`, `CHECK (timing IN ('scheduled', 'onDemand'))`                     |
| `pickup_location`   | `VARCHAR(255)` | `NOT NULL`                                                                    |
| `dropoff_location`  | `VARCHAR(255)` | `NULL` (nullable for hourly bookings without fixed dropoff)                   |
| `hours`             | `INTEGER`      | `NULL`                                                                        |
| `scheduled_at`      | `TIMESTAMPTZ`  | `NOT NULL`                                                                    |
| `passengers_count`  | `INTEGER`      | `NOT NULL`, `CHECK (passengers_count > 0)`                                    |
| `luggage_count`     | `INTEGER`      | `NOT NULL`, `CHECK (luggage_count >= 0)`                                      |
| `vehicle_class_id`  | `UUID`         | `NOT NULL`, FK → `vehicle_classes(id)`                                        |
| `vehicle_model_id`  | `UUID`         | `NULL`, FK → `vehicle_models(id)`                                             |
| `pricing_kind`      | `VARCHAR(16)`  | `NOT NULL`, `CHECK (pricing_kind IN ('fixedPackage', 'customQuote'))`         |
| `package_id`        | `VARCHAR(64)`  | `NULL`                                                                        |
| `quoted_fare_cents` | `INTEGER`      | `NOT NULL`, `CHECK (quoted_fare_cents > 0)`                                   |
| `currency`          | `CHAR(3)`      | `NOT NULL DEFAULT 'USD'`                                                      |
| `contact_name`      | `VARCHAR(120)` | `NOT NULL`                                                                    |
| `contact_email`     | `VARCHAR(254)` | `NOT NULL`                                                                    |
| `contact_phone`     | `VARCHAR(32)`  | `NOT NULL`                                                                    |
| `passenger_name`    | `VARCHAR(120)` | `NOT NULL`                                                                    |
| `passenger_phone`   | `VARCHAR(32)`  | `NULL`                                                                        |
| `is_airport_pickup` | `BOOLEAN`      | `NOT NULL DEFAULT false`                                                      |
| `flight_number`     | `VARCHAR(24)`  | `NULL`                                                                        |
| `status`            | `VARCHAR(16)`  | `NOT NULL`, `CHECK (status IN ('active', 'consumed', 'expired', 'released'))` |
| `expires_at`        | `TIMESTAMPTZ`  | `NOT NULL`                                                                    |
| `created_at`        | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                                      |
| `updated_at`        | `TIMESTAMPTZ`  | `NOT NULL`                                                                    |

**Key `CHECK` constraints:**

- `CHECK (quoted_fare_cents > 0)`
- `CHECK (timing <> 'onDemand' OR vehicle_model_id IS NULL)` — enforces class-only on-demand rule in the database
- `CHECK (service <> 'hourly' OR (hours IS NOT NULL AND hours > 0))`

**Indexes:**

- `(status, expires_at)` — expiry sweeps and hold validation
- `(user_id, status)` — ownership lookups
- Partial composite index (`booking_holds_active_class_scheduled_idx`): `(vehicle_class_id, scheduled_at) WHERE status = 'active'` — sargable fleet availability overlap scans

---

### 8. `trips`

Immutable confirmed booking record produced atomically on successful prepaid payment. Stores frozen snapshots of route, vehicle, passenger, contact, and agreed price.

| Column                        | Type           | Constraints / Notes                                                                |
| ----------------------------- | -------------- | ---------------------------------------------------------------------------------- |
| `id`                          | `UUID`         | PK                                                                                 |
| `reference`                   | `VARCHAR(20)`  | `NOT NULL`, `UNIQUE`, `CHECK (reference ~ '^MSR-[0-9]{8}-[0-9]{4}$')`              |
| `scope`                       | `VARCHAR(16)`  | `NOT NULL`, `CHECK (scope IN ('personal', 'corporate'))`                           |
| `booking_hold_id`             | `UUID`         | `UNIQUE`, `NULL`, FK → `booking_holds(id)`                                         |
| `user_id`                     | `UUID`         | `NULL`, FK → `users(id)` (`ON DELETE SET NULL`)                                    |
| `organization_id`             | `UUID`         | `NULL`, FK → `organizations(id)` (`ON DELETE RESTRICT`)                            |
| `requester_member_id`         | `UUID`         | `NULL`, FK → `organization_members(id)` (`ON DELETE SET NULL`)                     |
| `service`                     | `VARCHAR(16)`  | `NOT NULL`, `CHECK (service IN ('pointToPoint', 'hourly'))`                        |
| `timing`                      | `VARCHAR(16)`  | `NOT NULL`, `CHECK (timing IN ('scheduled', 'onDemand'))`                          |
| `status`                      | `VARCHAR(16)`  | `NOT NULL`, `CHECK (status IN ('booked', 'inProgress', 'completed', 'cancelled'))` |
| `payment_status`              | `VARCHAR(16)`  | `NOT NULL DEFAULT 'paid'`, `CHECK (payment_status IN ('paid'))`                    |
| `pickup_location`             | `VARCHAR(255)` | `NOT NULL`                                                                         |
| `dropoff_location`            | `VARCHAR(255)` | `NULL`                                                                             |
| `hours`                       | `INTEGER`      | `NULL`                                                                             |
| `scheduled_at`                | `TIMESTAMPTZ`  | `NOT NULL` (UTC; displayed in `Africa/Cairo`)                                      |
| `booked_at`                   | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()` (UTC; drives `STM-YYYY-MM` statement month)               |
| `vehicle_class_id`            | `UUID`         | `NULL`, FK → `vehicle_classes(id)` (`ON DELETE RESTRICT`) — stable availability ID |
| `vehicle_model_id`            | `UUID`         | `NULL`, FK → `vehicle_models(id)` (`ON DELETE RESTRICT`) — stable availability ID  |
| `vehicle_class_slug`          | `VARCHAR(40)`  | `NOT NULL` (frozen snapshot)                                                       |
| `vehicle_class_name_snapshot` | `VARCHAR(80)`  | `NOT NULL` (frozen snapshot)                                                       |
| `vehicle_model_snapshot`      | `VARCHAR(120)` | `NULL` (only when scheduled with specific model)                                   |
| `pricing_kind`                | `VARCHAR(16)`  | `NOT NULL`, `CHECK (pricing_kind IN ('fixedPackage', 'customQuote'))`              |
| `package_id`                  | `VARCHAR(64)`  | `NULL`                                                                             |
| `fare_cents`                  | `INTEGER`      | `NOT NULL`, `CHECK (fare_cents > 0)` (frozen agreed price)                         |
| `currency`                    | `CHAR(3)`      | `NOT NULL DEFAULT 'USD'`                                                           |
| `requester_name_snapshot`     | `VARCHAR(120)` | `NULL` (corporate member who booked)                                               |
| `contact_name`                | `VARCHAR(120)` | `NOT NULL`                                                                         |
| `contact_email`               | `VARCHAR(254)` | `NOT NULL`                                                                         |
| `contact_phone`               | `VARCHAR(32)`  | `NOT NULL`                                                                         |
| `passenger_name`              | `VARCHAR(120)` | `NOT NULL`                                                                         |
| `passenger_phone`             | `VARCHAR(32)`  | `NULL`                                                                             |
| `is_airport_pickup`           | `BOOLEAN`      | `NOT NULL DEFAULT false`                                                           |
| `flight_number`               | `VARCHAR(24)`  | `NULL`                                                                             |
| `created_at`                  | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                                           |
| `updated_at`                  | `TIMESTAMPTZ`  | `NOT NULL`                                                                         |

**Constraints & Indexes:**

- `CHECK ((scope = 'corporate' AND organization_id IS NOT NULL) OR (scope = 'personal' AND organization_id IS NULL))` — enforces scope/tenant integrity directly in PostgreSQL
- `CHECK (fare_cents > 0)`
- `CHECK (reference ~ '^MSR-[0-9]{8}-[0-9]{4}$')`
- `(user_id, booked_at DESC)` — personal booking history
- `(organization_id, booked_at DESC)` — corporate trips & derived `STM-YYYY-MM` statements
- `(organization_id, requester_member_id, booked_at DESC)` — employee-scoped trip list
- `(status)` — lifecycle filtering
- Partial composite index (`trips_active_class_scheduled_idx`): `(vehicle_class_id, scheduled_at) WHERE status IN ('booked', 'inProgress')` — sargable fleet availability overlap scans by stable catalog ID

---

### 9. `payments`

Authoritative prepaid payment record guarded by an `idempotency_key`. Each checkout attempt is persisted as a `pending` payment intent before any payment-gateway call; multiple failed/cancelled attempts may exist before one `succeeded` payment links to a confirmed trip.

| Column                | Type           | Constraints / Notes                                                                                               |
| --------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`                  | `UUID`         | PK                                                                                                                |
| `trip_id`             | `UUID`         | `NULL`, FK → `trips(id)` (`ON DELETE RESTRICT`)                                                                   |
| `booking_hold_id`     | `UUID`         | `NULL`, FK → `booking_holds(id)` (`ON DELETE RESTRICT`)                                                           |
| `idempotency_key`     | `VARCHAR(128)` | `NOT NULL`, `UNIQUE`                                                                                              |
| `amount_cents`        | `INTEGER`      | `NOT NULL`, `CHECK (amount_cents > 0)`                                                                            |
| `currency`            | `CHAR(3)`      | `NOT NULL DEFAULT 'USD'`                                                                                          |
| `status`              | `VARCHAR(16)`  | `NOT NULL`, `CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled'))`                                   |
| `provider`            | `VARCHAR(40)`  | `NOT NULL` (e.g., `simulated`, future gateway; `'pending'` placeholder while an in-flight attempt awaits capture) |
| `provider_reference`  | `VARCHAR(128)` | `NULL` (set when the gateway returns an outcome; retained on `pending` rows for reconciliation)                   |
| `request_fingerprint` | `CHAR(64)`     | `NULL` (canonical SHA-256 of normalized checkout request payload; `NULL` for legacy/seeded rows)                  |
| `paid_at`             | `TIMESTAMPTZ`  | `NULL`                                                                                                            |
| `created_at`          | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                                                                          |
| `updated_at`          | `TIMESTAMPTZ`  | `NOT NULL`                                                                                                        |

**Constraints & Indexes:**

- Partial unique index: `UNIQUE (trip_id) WHERE status = 'succeeded' AND trip_id IS NOT NULL` — enforces at most one succeeded payment per trip while retaining failed/cancelled attempt history
- Partial unique index (`payments_booking_hold_id_pending_key`): `UNIQUE (booking_hold_id) WHERE status = 'pending'` — allows at most one in-flight payment intent per booking hold so concurrent retries receive `409 PAYMENT_IN_PROGRESS` instead of double-charging
- `CHECK (request_fingerprint IS NULL OR request_fingerprint ~ '^[0-9a-f]{64}$')`
- Index: `(trip_id, status)` and `(booking_hold_id)`

---

### 10. `receipts`

Immutable individual prepaid receipt issued 1:1 with each confirmed trip and payment.

| Column              | Type          | Constraints / Notes                                                           |
| ------------------- | ------------- | ----------------------------------------------------------------------------- |
| `id`                | `UUID`        | PK                                                                            |
| `trip_id`           | `UUID`        | `NOT NULL`, `UNIQUE`, FK → `trips(id)` (`ON DELETE RESTRICT`)                 |
| `payment_id`        | `UUID`        | `NOT NULL`, `UNIQUE`, FK → `payments(id)` (`ON DELETE RESTRICT`)              |
| `receipt_reference` | `VARCHAR(20)` | `NOT NULL`, `UNIQUE`, `CHECK (receipt_reference ~ '^RCP-[0-9]{6}-[0-9]{4}$')` |
| `amount_cents`      | `INTEGER`     | `NOT NULL`, `CHECK (amount_cents > 0)`                                        |
| `currency`          | `CHAR(3)`     | `NOT NULL DEFAULT 'USD'`                                                      |
| `issued_at`         | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()`                                                      |
| `snapshot_json`     | `JSONB`       | `NOT NULL` (frozen printable receipt snapshot)                                |

---

### 11. `inquiries`

Public contact and corporate quote inquiries submitted via `/contact` (`POST /api/v1/inquiries`).

| Column                | Type           | Constraints / Notes                                                                 |
| --------------------- | -------------- | ----------------------------------------------------------------------------------- |
| `id`                  | `UUID`         | PK                                                                                  |
| `reference`           | `VARCHAR(20)`  | `NOT NULL`, `UNIQUE`, `CHECK (reference ~ '^INQ-[0-9]{8}-[0-9]{4}$')`               |
| `user_id`             | `UUID`         | `NULL`, FK → `users(id)` (`ON DELETE SET NULL`) — linked only when authenticated    |
| `topic`               | `VARCHAR(16)`  | `NOT NULL`, `CHECK (topic IN ('general', 'corporate'))`                             |
| `full_name`           | `VARCHAR(120)` | `NOT NULL`                                                                          |
| `email`               | `VARCHAR(254)` | `NOT NULL`, `CHECK (email = lower(btrim(email)) AND length(email) > 0)`             |
| `country_code`        | `VARCHAR(8)`   | `NULL` (optional when canonical E.164 `phone` is supplied)                          |
| `phone`               | `VARCHAR(32)`  | `NOT NULL` (normalized E.164, 8–15 digits)                                          |
| `message`             | `TEXT`         | `NOT NULL`, `CHECK (length(btrim(message)) >= 10)`                                  |
| `locale`              | `CHAR(2)`      | `NOT NULL`, `CHECK (locale IN ('ar', 'en', 'fr'))`                                  |
| `status`              | `VARCHAR(16)`  | `NOT NULL DEFAULT 'new'`, `CHECK (status IN ('new', 'reviewed', 'archived'))`       |
| `notification_status` | `VARCHAR(16)`  | `NOT NULL DEFAULT 'pending'`, `CHECK (IN ('pending', 'sent', 'failed', 'skipped'))` |
| `notified_at`         | `TIMESTAMPTZ`  | `NULL` (set when post-commit SMTP notification succeeds)                            |
| `created_at`          | `TIMESTAMPTZ`  | `NOT NULL DEFAULT NOW()`                                                            |

**Indexes:**

- `(status, created_at DESC)`
- `(email, created_at DESC)`
- Partial index (`inquiries_user_id_created_at_idx`): `(user_id, created_at DESC) WHERE user_id IS NOT NULL`

---

### 12. `reference_counters`

Atomic, row-locked sequence allocators backing deterministic trip (`MSR-YYYYMMDD-NNNN`), receipt (`RCP-YYYYMM-NNNN`), and inquiry (`INQ-YYYYMMDD-NNNN`) references.

| Column       | Type          | Constraints / Notes                                                         |
| ------------ | ------------- | --------------------------------------------------------------------------- |
| `scope`      | `VARCHAR(32)` | PK — `trip:YYYYMMDD`, `receipt:YYYYMM`, or `inquiry:YYYYMMDD`               |
| `value`      | `INTEGER`     | `NOT NULL DEFAULT 0`, `CHECK (value >= 0)` — last allocated sequence ≤ 9999 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL`                                                                  |

**Allocation rules:**

- Checkout Stage 3 locks rows in strict order (`booking_holds` → `trip:YYYYMMDD` → `receipt:YYYYMM`) and increments each counter via `INSERT ... ON CONFLICT DO UPDATE ... RETURNING value` inside the same transaction that consumes the hold and creates `trips`/`receipts`.
- Inquiry creation increments `inquiry:YYYYMMDD` inside the same transaction that inserts the `inquiries` row (shared `incrementReferenceCounter` helper in `src/utils/reference-counter.ts`).
- Sequences above `9999` roll back and surface `503 CHECKOUT_REFERENCE_EXHAUSTED` (checkout) or `503 INQUIRY_REFERENCE_EXHAUSTED` (inquiries); no random retry loop or duplicate row is possible.
- Migrations backfill counters from pre-existing trip/receipt/inquiry references with `GREATEST(...)`, and `prisma/seed.ts` advances trip/receipt counters with `GREATEST(...)` so deterministic allocations never collide.

---

## Architectural Rationale

1. **Snapshot immutability (`trips`, `receipts`):** Catalog changes to vehicle class names, model labels, or pricing rules must never alter historical confirmed trips or issued receipts. Freezing `fare_cents`, vehicle snapshots, requester name, and `snapshot_json` guarantees audit accuracy and matches the frontend's immutable confirmation and receipt sheets.
2. **Derived monthly corporate statements (`STM-YYYY-MM`):** There is intentionally **no** `statements` table. Corporate statements are pure read-time aggregations grouped by `organization_id` and the UTC month of `trips.booked_at`. This guarantees 1:1 reconciliation between the corporate overview, trips list, and expense statements — including honest disclosure of cancelled prepaid trips inside gross online payments — with zero risk of drift.
3. **Single Identity with nullable `user_id` on pending invites:** Admins can invite corporate employees by normalized email before those employees register. Keeping `organization_members.user_id` nullable while enforcing `UNIQUE (organization_id, invited_email)` avoids creating phantom/stub `users` rows, blocks duplicate invites across all statuses, and cleanly links the real user upon registration or email verification.
4. **`token_version` session invalidation:** Storing an integer counter on `users` enables immediate global revocation of stateless JWT cookies on password change, password reset, or security sign-out without maintaining a heavy Redis session store.
5. **Integer cents (`fare_cents`, `amount_cents`):** Eliminates binary floating-point rounding bugs while staying 1:1 with the frontend's whole illustrative USD formatting (`12000` cents ↔ `$120`).
6. **UTC `TIMESTAMPTZ` storage with `Africa/Cairo` display:** Ensures deterministic sorting, UTC-month statement grouping (`STM-YYYY-MM`), and DST-safe scheduling while letting the frontend render `Africa/Cairo` (and future market timezones) independently of UI language.
7. **Prepaid-only lifecycle vs payment separation:** `trips.status` (`booked`, `inProgress`, `completed`, `cancelled`) tracks service execution independently from `trips.payment_status` (`paid`). Postpaid credit billing is excluded by design.
8. **Staged checkout around the payment gateway:** Checkout runs in three stages: (1) a short transaction validates the hold and persists a `pending` payment intent with `request_fingerprint` plus an in-flight grace extension of `booking_holds.expires_at` (never shortened); (2) the payment gateway is called outside any transaction or row lock; (3) a short transaction locks the hold and reference counters, consumes the hold, finalizes the payment, and creates `trips` + `receipts`. A pending row that cannot be finalized after capture is retained with its provider reference for reconciliation/refund and blocks retries (`409 PAYMENT_IN_PROGRESS`) rather than charging again.
9. **Deterministic reference allocation:** `reference_counters` replaces random 4-digit suffixes and retry loops; counters are locked in a fixed order (`trip:YYYYMMDD` then `receipt:YYYYMM`) after the hold lock, guaranteeing deadlock-free serial allocation within the `0001..9999` range.
