# MASAR Backend API & Transactional Email Reference (`BE-007`)

All endpoints return unified **JSend** envelopes (`success`, `fail`, `error`) as required by [CONSTITUTION.md](CONSTITUTION.md).

## 1. Public Route Summary

| Prefix              | Purpose                                                                               |
| ------------------- | ------------------------------------------------------------------------------------- |
| `GET /health`       | Liveness & PostgreSQL readiness check (dedicated rate limiter)                        |
| `/api/v1/auth`      | Single Identity auth, OTP verification, password reset, Google                        |
| `/api/v1/packages`  | Public active fixed mobility packages & class supplements                             |
| `/api/v1/booking`   | Fleet capacity, search, quote revalidation, expiring holds, checkout                  |
| `/api/v1/account`   | Authenticated personal overview, bookings (including cancellation), receipts, profile |
| `/api/v1/corporate` | Tenant-scoped overview, trips, derived `STM-YYYY-MM`, members                         |
| `/api/v1/inquiries` | Public contact & corporate inquiry submissions (`BE-007`)                             |

---

## 2. `POST /api/v1/inquiries`

Public contact inquiry endpoint aligned with `masar-front-end`'s Contact Us form. Optionally links `userId` server-side when a valid session cookie is present; invalid or expired cookies degrade gracefully to anonymous submission.

- **Authentication:** Optional (`optionalAuth` via `HttpOnly` cookie).
- **Rate Limits (executed before auth & DB work):**
  - IP bucket: `5` requests / `15` minutes (IPv6 `/56`-safe keying).
  - Normalized email bucket: `3` requests / `15` minutes.
- **Payload Cap:** Global `100kb` JSON limit plus strict Zod field bounds.

### Request Body (`.strict()`)

Unknown fields (including `userId`, `status`, `reference`, or `id`) return `400 VALIDATION_ERROR`.

| Field         | Type                       | Validation / Normalization                                                              |
| ------------- | -------------------------- | --------------------------------------------------------------------------------------- |
| `topic`       | `"general" \| "corporate"` | Optional; defaults to `"general"`                                                       |
| `fullName`    | `string`                   | Trimmed, `3–80` chars; CR/LF and ASCII control characters rejected                      |
| `email`       | `string`                   | Trimmed, lowercased, max `254`, valid email                                             |
| `phone`       | `string`                   | Arabic-Indic/Persian digits normalized, separators stripped, `00` → `+`, E.164 (`8–15`) |
| `countryCode` | `string` (optional)        | Optional `+` dial prefix matching `/^\+[1-9]\d{0,3}$/` (bare `"+"` rejected)            |
| `message`     | `string`                   | `\r\n?` normalized to `\n`, trimmed, `10–2000` chars; unsupported control chars blocked |
| `locale`      | `"ar" \| "en" \| "fr"`     | Optional; falls back to `Accept-Language` header, then `"ar"`                           |

### Responses

- **`201 Created`** (JSend `success`):

  ```json
  {
    "status": "success",
    "data": {
      "inquiry": {
        "id": "b1f0c5b4-0000-4000-8000-000000000000",
        "reference": "INQ-20261229-0001",
        "topic": "general",
        "status": "new",
        "locale": "en",
        "createdAt": "2026-12-29T16:00:00.000Z"
      }
    }
  }
  ```

  _(Omits `userId` and internal email delivery fields `notificationStatus` / `notifiedAt`.)_

- **`400 Bad Request`**: `VALIDATION_ERROR` (with `fields`) or `INVALID_JSON`.
- **`413 Payload Too Large`**: `PAYLOAD_TOO_LARGE`.
- **`429 Too Many Requests`**: `RATE_LIMIT_EXCEEDED`.
- **`503 Service Unavailable`**: `INQUIRY_REFERENCE_EXHAUSTED` when the daily `inquiry:YYYYMMDD` sequence exceeds `9999` (transaction rolls back; no row persisted and no email dispatched).

### Persistence & Email Failure Semantics

1. Atomically allocate `inquiry:YYYYMMDD` in `reference_counters` and persist the `inquiries` row (`status = "new"`, `notification_status = "pending"`).
2. Strictly outside the database transaction, dispatch:
   - **Ops Notification:** Sent to `INQUIRY_CORPORATE_EMAIL ?? INQUIRY_NOTIFY_EMAIL` (for `corporate`) or `INQUIRY_NOTIFY_EMAIL` (for `general`) with `Reply-To` set to the customer email and escaped HTML + plain-text content.
   - **Customer Auto-Reply:** Localized (`ar` RTL, `en`, `fr`) static confirmation containing only the `INQ-YYYYMMDD-NNNN` reference and topic label (**zero** raw message reflection).
3. Both sends are independently failure-isolated via `Promise.allSettled`. SMTP failures record `notification_status = "failed"` and redacted diagnostics without losing the inquiry or failing the `201 Created` response. When `EMAIL_PROVIDER=console`, `notification_status` is recorded as `"skipped"`.

---

## 3. Transactional Email Integration & Environment Variables

All transactional emails use `src/services/mail/mail-transport.ts` (lazy Nodemailer SMTP instantiation on first `send()`, zero `verify()` calls at boot, `requireTLS` enforced on `secure: false` in `production` or whenever SMTP auth is configured, bounded timeouts, graceful `close()` on shutdown) and localized RTL-safe HTML + plain-text templates (`src/services/mail/mail-templates.ts`).

| Variable                  | Default                        | Rules                                                                           |
| ------------------------- | ------------------------------ | ------------------------------------------------------------------------------- |
| `EMAIL_PROVIDER`          | `console`                      | `console` (safe dev/CI fallback) or `smtp`                                      |
| `SMTP_HOST`               | —                              | Required when `EMAIL_PROVIDER=smtp` (CRLF-free)                                 |
| `SMTP_PORT`               | `587`                          | `1–65535` (`465` defaults `SMTP_SECURE=true`, `587` defaults `false`/STARTTLS)  |
| `SMTP_SECURE`             | derived from `SMTP_PORT`       | Explicit `"true"` or `"false"`                                                  |
| `SMTP_USER`               | —                              | Paired with `SMTP_PASS`; required in `production` when `EMAIL_PROVIDER=smtp`    |
| `SMTP_PASS`               | —                              | Paired with `SMTP_USER`; placeholders/low-entropy rejected in `production` SMTP |
| `SMTP_TIMEOUT_MS`         | `10000`                        | `1000–60000`; socket timeout is `1.5×` capped at `60000` ms                     |
| `EMAIL_FROM`              | `MASAR <no-reply@masar.local>` | Required when `EMAIL_PROVIDER=smtp` (`Name <addr>` or bare email)               |
| `INQUIRY_NOTIFY_EMAIL`    | `concierge@masar.local`        | Required when `EMAIL_PROVIDER=smtp`                                             |
| `INQUIRY_CORPORATE_EMAIL` | falls back to notify email     | Optional dedicated ops inbox for `topic = "corporate"`                          |

- **Corporate Invite Links:** Built from the validated `FRONTEND_ORIGIN` as `${FRONTEND_ORIGIN}/${locale}/dashboard/accept-invite?token=${rawToken}` (never logged in plaintext). `POST /api/v1/corporate/members/invite` accepts an optional `locale` (`"ar" | "en" | "fr"`), defaulting to `Accept-Language` → `"ar"`.
- **Failure Semantics Across Workflows:**
  - `POST /api/v1/auth/signup`, `POST /api/v1/auth/forgot-password`, `POST /api/v1/corporate/members/invite`, and `POST /api/v1/inquiries`: catch, log redacted diagnostics (never OTPs, raw tokens, SMTP passwords, or raw inquiry messages), and preserve the committed response.
  - `POST /api/v1/auth/verify-email/resend` and `POST /api/v1/corporate/members/:memberId/resend-invite`: map SMTP transport failures to `503 EMAIL_DELIVERY_UNAVAILABLE`.
- **Production Safety Warning:** Running `NODE_ENV=production` with `EMAIL_PROVIDER=console` is permitted (for staging previews) and emits a clear startup warning so operators do not forget to configure SMTP before launch.

---

## 4. Local SMTP Smoke Test (Mailpit)

To verify real SMTP delivery and RTL/LTR rendering locally without sending external mail:

```powershell
# 1. Start Mailpit (SMTP :1025, Web UI :8025)
docker run --rm -p 1025:1025 -p 8025:8025 axllent/mailpit

# 2. Run the backend against Mailpit
$env:EMAIL_PROVIDER="smtp"
$env:SMTP_HOST="127.0.0.1"
$env:SMTP_PORT="1025"
$env:SMTP_SECURE="false"
$env:EMAIL_FROM="MASAR <no-reply@masar.local>"
$env:INQUIRY_NOTIFY_EMAIL="concierge@masar.local"
$env:INQUIRY_CORPORATE_EMAIL="corporate@masar.local"
pnpm dev

# 3. Inspect captured multipart HTML/plain-text emails at http://localhost:8025
#    Verify Arabic RTL rendering and that corporate invite links point to:
#    http://localhost:3000/<locale>/dashboard/accept-invite?token=<64-hex>
```

---

## 5. `GET /api/v1/packages` (`BE-008`)

Public read-only catalog endpoint returning active database-driven fixed mobility packages ordered by `sortOrder ASC, slug ASC`, plus active vehicle class package supplements and on-demand premiums.

- **Authentication:** None (public, covered by baseline rate limiter).
- **Cache Header:** `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=60`.
- **Empty Table Behavior:** Returns `200 OK` with `packages: []` and `minStartingFareCents: null`.
- **Currency Integrity:** Throws `500 MIXED_CATALOG_CURRENCIES` if active packages and vehicle classes contain mixed currencies.

### Booking Error Codes for Fixed Packages

- `404 PACKAGE_NOT_FOUND` — Requested `packageId` slug does not exist in `mobility_packages`.
- `409 PACKAGE_INACTIVE` — Requested `packageId` exists in `mobility_packages` with `is_active = false`.
- `400 VALIDATION_ERROR` — Malformed `packageId` slug (must match `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, 1–64 chars) or `packageId` supplied on an `hourly` booking.

---

## 6. Booking Validation & Fleet Capacity (`BE-010`)

### `GET /api/v1/booking/fleet-capacity`

Public read-only endpoint returning the active fleet capacity envelope. It powers pre-search trip validation; live time-slot availability remains the concern of `POST /api/v1/booking/search`.

- **Authentication:** None (public, covered by the baseline rate limiter).
- **Cache Header:** `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=60`.
- **Empty Catalog Behavior:** Returns `200 OK` with `maxPassengers: 0`, `maxLuggage: 0`, and `classes: []`.

```json
{
  "status": "success",
  "data": {
    "maxPassengers": 6,
    "maxLuggage": 5,
    "classes": [
      {
        "slug": "executive-sedan",
        "maxPassengers": 3,
        "maxLuggage": 2
      },
      {
        "slug": "luxury-sedan",
        "maxPassengers": 3,
        "maxLuggage": 3
      },
      {
        "slug": "executive-suv",
        "maxPassengers": 6,
        "maxLuggage": 5
      }
    ]
  }
}
```

### Write-Validation Hardening

- **Person names** (`auth signup`, account profile, booking contact/passenger names, corporate invite names, and inquiry names) are trimmed, normalized to Unicode NFC, bounded to 3–80 characters, and must contain only standard Arabic and Latin BMP letters (`\u0621-\u063A`, `\u0641-\u064A`, `\u0671-\u06D3`, `\u06D5`; `\u0041-\u005A`, `\u0061-\u007A`, `\u00C0-\u00D6`, `\u00D8-\u00F6`, `\u00F8-\u024F`, `\u1E00-\u1EFF`) plus Arabic/Latin combining marks for French diacritics and Arabic tashkeel (`\u0300-\u036F`, `\u064B-\u065F`, `\u0670`), with single internal spaces, hyphens, or apostrophes between letter runs. Fullwidth Latin, Arabic mathematical/presentation forms, modifier letters (`\p{Lm}` such as `ʰ`), lookalike symbols (`ª`, `º`, `×`, `÷`), foreign-script combining marks (e.g., Devanagari/Hebrew), Arabic-Indic/Persian digits, tatweel, Arabic punctuation, leading/standalone combining marks, digits, markup/code fragments, emoji, control characters, non-Arabic/non-Latin scripts, repeated separators, dangling separators, and other symbols return `400 VALIDATION_ERROR`.
- **Google display names** are sanitized deterministically on sign-in: disallowed characters and repeated/dangling separators are removed, the result is NFC-normalized and truncated safely within 3–80 characters, then falls back to the email local-part letters and finally `"MASAR User"` if no valid name remains. Persisted `users.full_name` values always satisfy the person-name policy without blocking Google sign-in.
- **Profile email is immutable.** `PATCH /api/v1/account/profile` rejects any payload containing `email` (including the current email) with `400 VALIDATION_ERROR` and `fields.email = ["Email address cannot be changed"]`; other unknown fields are rejected by the strict body schema. Valid editable payloads continue to accept only `fullName` and/or `phone`.
- **Authenticated booking holds** authoritatively persist the session account's normalized `users.email` as `contactEmail`, ignoring any client-supplied value. Guest holds keep using the validated guest `contactEmail` and `guestHoldToken`.
- **Identical point-to-point locations** are rejected with `400 VALIDATION_ERROR` and `fields.dropoffLocation = ["Pickup and dropoff locations must be different"]`. Comparison uses NFKC, trim, collapsed whitespace, and lowercase; the optional hourly `dropoffLocation` is not subject to this check.
- **Selected-class capacity failures** return the existing `422 CAPACITY_EXCEEDED` plus `fields.passengers` and/or `fields.luggage` containing the selected vehicle class's actual maxima. Search itself keeps its existing `200` / `emptyReason: "capacity"` contract.
- **Payment card metadata:** `POST /api/v1/booking/payments` keeps `paymentMethod` optional for backward-compatible card-less checkout. Whenever `paymentMethod` is supplied, `last4` is required, trimmed, and must match exactly 4 ASCII digits (`/^\d{4}$/`). Missing or malformed values (`"12ab"`, `"12"`, `""`, or omitted) return `400 VALIDATION_ERROR` with `fields["paymentMethod.last4"] = ["last4 must be exactly 4 digits"]` before any payment intent is created. The simulated gateway never fabricates `"4242"` or a default `"visa"` brand: card-less or invalid metadata yields `card: null`, valid metadata is persisted verbatim in `payment.card` and the receipt snapshot (with neutral `"card"` when brand is omitted), and idempotent replay returns the stored metadata. Fare checks, `quotedFareCents`, and idempotency semantics are unchanged.

---

## 7. Protected Portfolio Demo Guard (`BE-009`)

Configured via optional comma-separated `PROTECTED_DEMO_EMAILS` (empty by default; normalized lowercase). When a request targets or acts as a listed email, the API applies minimal anti-abuse safeguards while leaving non-listed accounts completely unaffected:

- **`403 DEMO_ACCOUNT_RESTRICTED`** (JSend `fail`):
  - `POST /api/v1/auth/signup` — prevents pre-seed squatting on protected demo emails (zero DB mutation, zero OTP dispatch).
  - `POST /api/v1/auth/google` — prevents Google sign-in, `googleSub` linking, or unverified `passwordHash` clearing on protected demo emails.
  - `POST /api/v1/account/change-password` — prevents shared password lockout.
  - `PATCH /api/v1/account/profile` — prevents shared profile defacement.
  - `POST /api/v1/auth/verify-email/resend` — blocks OTP abuse (reset-password uses the unified non-enumerating response described below).
  - `POST /api/v1/corporate/members/invite` and `POST /api/v1/corporate/members/:memberId/resend-invite` — blocks both protected demo actors AND protected demo targets (zero DB mutation, zero SMTP dispatch) to prevent external SMTP spam and cross-org invitation abuse.
  - `PATCH /api/v1/corporate/members/:memberId/role`, `POST /api/v1/corporate/members/:memberId/disable`, and `POST /api/v1/corporate/members/:memberId/reactivate` when targeting a protected member — evaluated before status-transition checks as defense-in-depth alongside `LAST_ACTIVE_ADMIN`.
- **Silent / Non-Disruptive Guards:**
  - `POST /api/v1/auth/forgot-password` — runs the same read-only user lookup shape as a non-existing email, then returns the identical generic `200 OK` message without creating or rotating a `verification_tokens` row and without invoking SMTP for protected demo emails.
  - `POST /api/v1/auth/reset-password` — returns the identical `400 INVALID_OR_EXPIRED_CODE` (`"Reset code is invalid or has expired"`) response as a non-existing email or wrong code, before any token consumption or `passwordHash`/`tokenVersion` mutation. Even a pre-existing legacy reset token cannot reset a protected demo password.
  - `POST /api/v1/auth/logout` — clears only the caller's `masar_session` cookie without incrementing `users.token_version`, so one portfolio visitor signing out never kicks out concurrent visitors.
- **Unrestricted for Demo Visitors:** `POST /api/v1/auth/login`, all `GET` endpoints, simulated booking holds/checkouts/receipts, and managing non-protected synthetic members.

---

## 8. Personal Booking Cancellation & Search Hardening (`BE-013`)

### `POST /api/v1/account/bookings/:reference/cancel`

Cancels a future `booked` personal trip owned by the signed-in user with **zero schema migration**.

- **Authentication:** Required (`requireAuth` via `HttpOnly` session cookie).
- **Params:** `:reference` accepts an `MSR-YYYYMMDD-NNNN` reference or trip UUID using `accountBookingParamsSchema`; malformed values return `400 VALIDATION_ERROR`.
- **Scope:** Strictly `userId` + `scope: "personal"`. Other users' trips and corporate trips return `404 BOOKING_NOT_FOUND` without mutation. Corporate trips remain read-only (there is intentionally no corporate cancel endpoint).
- **Protected demo guard:** Evaluated first; the protected portfolio demo account receives `403 DEMO_ACCOUNT_RESTRICTED` with zero mutation.
- **Concurrency:** Runs in a Prisma `$transaction` that locks the matching `trips` row with `SELECT ... FOR UPDATE`, so concurrent double-cancels serialize cleanly into one `200` and one `409 TRIP_ALREADY_CANCELLED`.
- **Transition rules (checked in order):**
  - `status === "cancelled"` → `409 TRIP_ALREADY_CANCELLED`
  - `status === "inProgress" || status === "completed"` → `409 TRIP_NOT_CANCELLABLE`
  - `scheduledAt <= now` → `409 CANCELLATION_WINDOW_CLOSED`
  - Any `booked` trip with `scheduledAt > now` is cancellable, even close to departure.
- **Payment separation:** Only `trips.status` changes to `"cancelled"`; `paymentStatus` remains `"paid"` per the prepaid lifecycle separation in [SCHEMA.md](SCHEMA.md). Receipts stay immutable and corporate statements continue to disclose cancelled prepaid trips in gross payments.
- **Capacity release:** Availability evaluation excludes `cancelled` trips, so cancelling immediately releases the reserved fleet unit/model for overlapping schedules.

**Success `200 OK`:**

```json
{
  "status": "success",
  "data": {
    "booking": {
      "id": "b1f0c5b4-0000-4000-8000-000000000000",
      "reference": "MSR-20280501-0001",
      "status": "cancelled",
      "paymentStatus": "paid"
    }
  }
}
```

_(Illustrative subset; `data.booking` contains the full `PersonalBookingDetailDto`, including `payment` and receipt summary.)_

**Error codes:**

| Status | Code                         | Condition                                                       |
| ------ | ---------------------------- | --------------------------------------------------------------- |
| `400`  | `VALIDATION_ERROR`           | Malformed `:reference` param                                    |
| `403`  | `DEMO_ACCOUNT_RESTRICTED`    | Caller is a protected portfolio demo account                    |
| `404`  | `BOOKING_NOT_FOUND`          | Missing, other-user, or corporate trip (no existence leak)      |
| `409`  | `TRIP_ALREADY_CANCELLED`     | Trip is already `cancelled` (including concurrent repeat calls) |
| `409`  | `TRIP_NOT_CANCELLABLE`       | Trip is `inProgress` or `completed`                             |
| `409`  | `CANCELLATION_WINDOW_CLOSED` | `scheduledAt` is at or before the current server time           |

### Symbols-Only Search Guard & `.strict()` Query Parity

- A shared `hasSearchableToken` guard (`/\p{L}|\p{N}/u`) is applied to account bookings, account receipts, corporate trips, corporate statements, and corporate members list searches.
- Empty or whitespace-only `search` values normalize to `undefined` and return the normal unfiltered list.
- Non-empty searches containing **no Unicode letter or digit** (for example `"-"`, `"---"`, `"!!!"`, `"%"`, `"_"`, `"."`, `"@"`) short-circuit and return `200 OK` with an empty result array and `pagination: { total: 0, totalPages: 0, ... }` instead of matching structural hyphens/dots in references or emails. Auxiliary metadata (`availableMonths`, `latestStatement`, member `summary`) is preserved.
- Searches containing letters or digits (for example `"<script>"`) continue through parameterized `ILIKE`/filter matching and safely return zero rows.
- `GET /api/v1/account/bookings` and `GET /api/v1/account/receipts` now use `.strict()` query schemas, matching corporate list endpoints: unknown query parameters (such as `organizationId` or `userId`) return `400 VALIDATION_ERROR`.
- Leading-zero phone numbers (for example `"01000000000"`) pass `phoneSchema` and are stored/returned verbatim as strings without numeric coercion.
