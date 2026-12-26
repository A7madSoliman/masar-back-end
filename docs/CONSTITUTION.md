# MASAR Backend Engineering & Security Constitution

These rules apply unconditionally to every endpoint, middleware, database query, migration, and test in `masar-back-end`.

## 1. Layered Architecture

Organize application code under `src/` with strict separation of responsibilities:

```text
prisma/               # Prisma schema, migrations, and deterministic seed scripts
src/
├── config/           # Validated environment variables, constants, and logger config
├── routes/           # Express routers mapping HTTP verbs/paths to middlewares & controllers
├── controllers/      # Thin HTTP handlers: read validated input, call services, return JSend
├── services/         # Domain logic, authorization rules, and Prisma queries/transactions
├── middlewares/      # Auth, RBAC/tenant guards, Zod validation, rate limiting, error handler
├── validators/       # Zod schemas for body, params, and query on every endpoint
├── utils/            # Pure helpers (JSend builders, AppError, references, dates, money)
├── app.ts            # Builds and exports Express app (NO app.listen())
└── server.ts         # Loads config, starts HTTP server, handles graceful shutdown
```

- **Routes** declare middleware order (rate limit → auth → validation → controller) and contain no business logic.
- **Controllers** stay thin: they never import Prisma directly or execute SQL/business rules.
- **Services** own domain rules, ownership/tenant checks, transactions, and explicit Prisma `select` projections. They remain decoupled from Express `req`/`res`.
- **Mandatory `app.ts` / `server.ts` separation:** `src/app.ts` must build and export the Express application without calling `.listen()`. `src/server.ts` binds the port and manages graceful shutdown (`SIGINT`/`SIGTERM`, closing Prisma connections). This guarantees fast, deterministic in-process integration testing with **Supertest**.

## 2. Unified JSend Response Format

Every API response (including `/health`, validation failures, auth errors, 404s, and 500s) uses the **JSend** envelope:

- **Success (`2xx`)** — Request completed successfully:
  ```json
  { "status": "success", "data": { ... } }
  ```
- **Fail (`4xx`)** — Client error (validation failure, auth/permission denial, conflict, not found):
  ```json
  { "status": "fail", "data": { "message": "...", "code": "...", "fields": { ... } } }
  ```
- **Error (`5xx`)** — Unexpected server or upstream failure:
  ```json
  {
    "status": "error",
    "message": "Internal server error",
    "code": "INTERNAL_ERROR"
  }
  ```

Do not return ad-hoc response shapes or mix plain strings with JSON objects.

## 3. Input Validation & Mass Assignment Prevention

- Validate **every** incoming `req.body`, `req.params`, and `req.query` using **Zod** before the controller runs.
- Use strict object schemas (`z.object(...).strict()` or explicit destructuring of parsed output) to reject or strip unknown fields.
- **Never pass raw `req.body` into Prisma/database calls.** Always map explicitly whitelisted, validated fields when calling `create` or `update`.
- Normalize email addresses (trim + lowercase) at the validation boundary.
- Treat client-supplied `userId`, `organizationId`, `role`, `status`, `fare_cents`, `currency`, `paymentStatus`, or booking references as untrusted — derive authoritative values on the server.

## 4. Ownership, Tenant Scoping & IDOR Prevention

- **Personal resources:** Scope every read and write by the authenticated `userId` (`WHERE id = :id AND user_id = :authUserId`).
- **Corporate resources:** Scope every read and write by the authenticated member's `organizationId` and active membership status (`status = 'active'`).
  - `employee` role may only access their own requested trips within their organization.
  - `admin` role may access all organization trips, derived monthly statements (`STM-YYYY-MM`), and member lifecycle operations within their own organization only.
  - **Cross-tenant isolation:** Never allow a user or admin of Organization A to read, enumerate, or mutate resources belonging to Organization B.
  - **Privilege boundary:** Corporate `admin` grants **zero** platform-admin privileges.
- Return `404` or `403` consistently without leaking whether another user's or tenant's record exists.

## 5. Secrets, PII & Response Redaction

- **Never** return `password_hash`, OTP/verification `token_hash`, internal signing secrets, or raw provider tokens in API responses.
- **Never** log passwords, OTP codes, cookies, `Authorization` headers, payment secrets, or unnecessary PII.
- Use explicit Prisma `select` projections or DTO mappers on every query returning user or member records rather than returning raw ORM entities.
- Never return `err.stack`, SQL snippets, or Prisma internals in production responses (`NODE_ENV === "production"`).

## 6. Authentication, Cookies & Transport Security

- **Password hashing:** Use **`bcrypt`** with an appropriate cost factor (minimum 10–12 in production; fast-path cost allowed only inside isolated test env if explicitly configured). Never store plaintext passwords or reversible encryption.
- **Sessions:** Issue **JWT** tokens stored in **`HttpOnly` cookies** with:
  - `HttpOnly: true` (blocks JavaScript access / XSS exfiltration)
  - `SameSite: "lax"` (baseline CSRF defense)
  - `Secure: true` in production (HTTPS only)
  - `Path: "/"`
  - Short, explicit expiration aligned with product requirements.
- **Immediate revocation via `token_version`:** Every JWT carries `sub` (user ID) and `tokenVersion`. Auth middleware verifies `tokenVersion === user.token_version` against the database so password changes, password resets, or forced sign-outs invalidate all previously issued tokens immediately.
- **Security headers:** Enable **`helmet`** with safe defaults on every response.
- **Strict CORS:** Configure **`cors`** locked explicitly to the configured frontend origin(s) from validated environment variables, with `credentials: true`. Never use wildcard `*` origin with credentials.
- **Rate limiting:** Apply **`express-rate-limit`** globally as a baseline, with **stricter** limits on sensitive endpoints:
  - Auth (`/login`, `/signup`)
  - OTP request & verification (`/verify-email`, `/resend-otp`, `/forgot-password`, `/reset-password`)
  - Public inquiry submission (`/inquiries`)
  - Use safe, deterministic behavior in tests where needed without disabling middleware logic coverage.

## 7. PostgreSQL Transactions & Idempotency

Use **`prisma.$transaction`** for every atomic or race-sensitive workflow:

1. **Prepaid checkout (`booking_hold` → `payment` + `trip` + `receipt`):**
   - Require a unique client-generated `idempotency_key` on payment submission so retries never double-charge or create duplicate trips/receipts.
   - Verify the hold is `active`, unexpired (`expires_at > NOW()`), and owned by the caller.
   - Re-check expected fare against the server-stored `quoted_fare_cents` snapshot.
   - Atomically mark the hold `consumed`, create the `payments` row (`paid`), create the `trips` row (`booked` / `paid` with unique `MSR-YYYYMMDD-NNNN`), and create the `receipts` row (`RCP-YYYYMM-NNNN`).
2. **Corporate Last Active Admin guard:**
   - Before demoting (`admin` → `employee`) or disabling (`active` → `disabled`) a corporate admin, count remaining `active` admins inside a transaction (with appropriate row locking or serializable isolation) and reject the operation with `409 Conflict` if it would leave the organization with zero active admins.
3. **Single Identity invitation acceptance:**
   - When a user registers or verifies an email matching `pending` corporate invitations (`organization_members.invited_email`), link `user_id`, transition status to `active`, and record `joined_at` atomically.

## 8. Pagination, Errors, Health, Money & Time

- **Pagination cap:** Every list endpoint validates `page` (default `1`, min `1`) and `limit` (default `20`, min `1`, **hard max `100`**) via Zod. Reject or cap oversized limits to prevent unbounded queries.
- **Centralized error handling:** Map known `AppError`, Zod validation errors, Prisma constraint errors (`P2002`, `P2025`), and malformed JSON errors to safe JSend `fail` responses. Log unexpected `5xx` errors server-side and return generic JSend `error` payloads without `err.stack` in production.
- **Mandatory health endpoint:** Expose `GET /health` returning HTTP `200` with JSend `{ "status": "success", "data": { "status": "ok", ... } }` (including DB connectivity verification when applicable, returning `503` JSend `error` if unhealthy).
- **Money representation:** Store and calculate all monetary values in **integer cents** (`fare_cents`, `amount_cents`, `base_fare_cents`, `hourly_rate_cents`, `price_delta_cents`). Never use floating-point numbers for money. Currency defaults to `'USD'` (matching frontend whole illustrative USD values, e.g., `$120` = `12000`).
- **Time representation:** Store all instants in **UTC** using PostgreSQL `TIMESTAMPTZ` (ISO-8601 UTC on the wire). Never hardcode a display timezone into persisted timestamps; presentation in `Africa/Cairo` belongs at the frontend/formatting layer.
