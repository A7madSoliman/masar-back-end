# MASAR Backend Roadmap

Delivery is organized into seven focused milestones (`BE-001` through `BE-007`). Each milestone lands on a dedicated feature branch via pull request to `main` (following [AGENTS.md](../AGENTS.md) and [CONSTITUTION.md](CONSTITUTION.md)) and pairs with an incremental `masar-front-end` integration step.

---

## BE-001 — Foundation, Tooling & Health Baseline

**Backend Deliverables:**

- Initialize `pnpm`, `package.json`, strict `tsconfig.json`, ESLint, Prettier, Vitest, and Supertest.
- Scaffold layered `src/` structure (`config`, `routes`, `controllers`, `services`, `middlewares`, `validators`, `utils`).
- Implement validated environment loader (`src/config/env.ts`) and tracked `.env.example`.
- Implement strict `src/app.ts` (Express factory without `.listen()`) and `src/server.ts` (HTTP listen + graceful shutdown).
- Add security baseline: `helmet`, strict `cors` (`credentials: true`), baseline `express-rate-limit`, centralized error handler hiding `err.stack` in production, and JSend response helpers.
- Initialize PostgreSQL + Prisma ORM with initial schema baseline matching [SCHEMA.md](SCHEMA.md) and first migration.
- Implement `GET /health` (JSend `success` + DB ping) and Supertest smoke tests.
- Add GitHub Actions CI workflow (`format:check`, `lint`, `typecheck`, `test`, `build`).

**Incremental Frontend Integration:**

- Add typed frontend environment config (`.env.example`, backend base URL) and verify connectivity against `GET /health` without altering existing mock screens yet.

---

## BE-002 — Single Identity Authentication & Session Security

**Backend Deliverables:**

- Implement `users` and `verification_tokens` workflows: email registration, email OTP verification & resend cooldown, email/password sign-in, Google sign-in token verification path, forgot-password OTP request & reset, and sign-out.
- Hash passwords and OTP/verification tokens with `bcrypt` / cryptographic hashing; never log or return hashes.
- Issue JWT in `HttpOnly` cookie (`SameSite=Lax`, `Secure` in production, `Path=/`) carrying `sub` and `tokenVersion`.
- Build auth middleware verifying signature, expiration, and `tokenVersion === user.token_version`.
- Expose `GET /api/v1/auth/me` with explicit DTO projection (Single Identity + active corporate memberships summary if any).
- Enforce strict rate limiting on auth and OTP endpoints.
- Write Vitest + Supertest tests covering happy paths, invalid credentials, expired/reused OTPs, `token_version` invalidation, and cookie flags.

**Incremental Frontend Integration:**

- Replace simulated auth calls in `/signup`, `/login`, `/forgot-password`, and the inline `/booking` conditional authentication gateway with real REST calls and cookie-based session hydration (preserving guest checkout and draft retention).

---

## BE-003 — Fleet Catalog, Availability & Quote Engine

**Backend Deliverables:**

- Seed `vehicle_classes` (`executive-sedan`, `luxury-sedan`, `executive-suv`) and `vehicle_models` deterministically (no physical registration plates exposed).
- Implement `POST /api/v1/booking/search` (Zod-validated) enforcing:
  - Service modes (`pointToPoint`, `hourly` requiring positive `hours`)
  - Timing rules (`scheduled` allows class or specific model; `onDemand` is **class-only**)
  - Passenger and luggage capacity filtering
  - Fixed package vs custom quote pricing computed strictly server-side in integer cents (`USD`)
- Implement read-only `POST /api/v1/booking/revalidate` detecting price drift, unavailability, and invalid transitions without creating a hold.
- Write unit and Supertest tests covering all four service/timing combinations, capacity boundaries, and price tamper rejection.

**Incremental Frontend Integration:**

- Connect `/booking` step 2 (vehicle selection) and step 5 (review availability revalidation) to the live search and revalidate endpoints, keeping loading, empty, error, price-change consent, and stale-quote invalidation UX intact.

---

## BE-004 — Expiring Holds & Atomic Prepaid Checkout

**Backend Deliverables:**

- Implement `POST /api/v1/booking/holds` atomically validating availability and expected server-computed `quoted_fare_cents`, creating an expiring `booking_holds` row (UTC `TIMESTAMPTZ`).
- Implement `POST /api/v1/booking/payments` (with simulated/test-mode payment adapter initially) inside `prisma.$transaction`:
  - Require unique `idempotency_key` (safe retries never double-create trips or receipts)
  - Verify hold ownership (when authenticated), `active` status, and `expires_at > NOW()`
  - Atomically consume hold, create `payments` (`paid`), create `trips` (`booked` / `paid` with unique `MSR-YYYYMMDD-NNNN` and frozen snapshots), and create `receipts` (`RCP-YYYYMM-NNNN` with frozen `snapshot_json`)
- Handle failed, cancelled, and expired hold outcomes cleanly without fabricating confirmation.
- Write concurrency/idempotency and expired-hold Supertest integration tests.

**Incremental Frontend Integration:**

- Connect `/booking` steps 6 (hold creation, countdown, renewal, payment submission with idempotency key) and 7 (confirmation rendered exclusively from authoritative backend snapshot).

---

## BE-005 — Personal Account & Individual Receipts

**Backend Deliverables:**

- Implement authenticated, strictly `userId`-scoped endpoints:
  - `GET /api/v1/account/overview` (KPIs, next upcoming trip, recent bookings)
  - `GET /api/v1/account/bookings` (paginated with max `limit` cap, lifecycle status & search filters)
  - `GET /api/v1/account/bookings/:reference` (booking detail + individual `RCP-YYYYMM-NNNN` receipt snapshot)
  - `PATCH /api/v1/account/profile` (whitelisted `full_name` and `phone` updates only; verified email remains read-only)
  - `POST /api/v1/account/change-password` (verifies current password, updates hash, increments `token_version` to revoke stale sessions, re-issues fresh cookie)
- Write comprehensive IDOR tests proving User A can never read or modify User B's bookings, receipts, or profile.

**Incremental Frontend Integration:**

- Connect `/account`, `/account/bookings` (including print-ready individual receipt dialog), and `/account/profile` (including greeting sync, read-only verified email badge, and password change flow) to live APIs.

---

## BE-006 — Corporate Dashboard, Derived Statements & Member Governance

**Backend Deliverables:**

- Implement tenant-scoped corporate endpoints enforcing active membership and role (`admin` vs `employee`):
  - `GET /api/v1/corporate/overview` (whole organization for `admin`; own requested trips for `employee`)
  - `GET /api/v1/corporate/trips` & `GET /api/v1/corporate/trips/:reference` (paginated, role-first filtering by UTC booking month, lifecycle status, and text search)
  - `GET /api/v1/corporate/statements` & `GET /api/v1/corporate/statements/:id` (`admin` only) — **derived purely** from `trips` grouped by UTC `booked_at` month (`STM-YYYY-MM`), reconciling 1:1 with overview/trips and disclosing cancelled prepaid trips inside gross online payments
  - `GET /api/v1/corporate/members` (`admin` only) — KPIs, status/search filters, reconciled trip counts
  - `POST /api/v1/corporate/members/invite` (`admin` only) — normalized email, duplicate rejection across all statuses, nullable `user_id` pending invite + hashed `verification_tokens` entry
  - Member lifecycle mutations (`admin` only): resend invite, cancel invite, change role, disable, reactivate — wrapped in transactions enforcing **Last Active Admin** protection
- Link pending invites automatically inside a transaction when the matching email completes Single Identity verification.
- Write strict cross-tenant IDOR, RBAC (`employee` denied financial/roster data), and Last Active Admin race-condition tests.

**Incremental Frontend Integration:**

- Remove the simulated role switcher in production mode and connect `/dashboard`, `/dashboard/trips`, `/dashboard/expenses`, `/dashboard/expenses/[id]`, and `/dashboard/members` to real tenant-scoped APIs while preserving corporate prepaid booking handoff and print views.

---

## BE-007 — Public Inquiries, SMTP Transactional Email, Operational Hardening & Launch Verification

**Backend Deliverables:**

- Implement `POST /api/v1/inquiries` (`topic`: `general` | `corporate`, strict `.strict()` Zod validation matching frontend fields, canonical E.164 phone normalization, atomic `INQ-YYYYMMDD-NNNN` reference via `reference_counters`, optional authenticated `userId` linkage, `ar`/`en`/`fr` locale tracking, dual IP + per-email rate limiting).
- Add lazy Nodemailer SMTP transport (`EMAIL_PROVIDER=console|smtp`, `SMTP_*` env validation, bounded timeouts, graceful shutdown close hook) with safe non-network fallback for local dev/CI and zero boot-time `verify()`.
- Wire localized RTL-safe HTML + plain-text templates (with CRLF header sanitization and HTML escaping) into Auth OTP verification, Password Reset OTP, Corporate Invite / Resend (`${FRONTEND_ORIGIN}/${locale}/dashboard/accept-invite?token=...`), and Contact Inquiry Ops notification + static confirmation auto-reply (zero raw message reflection, independently failure-isolated).
- Align frontend validator parity (`strongPasswordSchema` → `"Password is too long"`, 8–15 digit `phoneSchema` on booking holds, shared `fullNameSchema` `3–80` chars).
- Publish concise REST contract & SMTP runbook in [API.md](API.md) and update [SCHEMA.md](SCHEMA.md).
- Verify full regression suite (`format:check`, `lint`, `typecheck`, `test`, `build`), migrations, seed checks, and `CONSTITUTION.md §9` module-size/DAG gates.

**Incremental Frontend Integration:**

- Wire `/contact` inquiry form (`general` and `corporate` topics) to `POST /api/v1/inquiries` with accessible server validation/rate-limit error handling.
- Execute end-to-end verification across Arabic (RTL), English, and French (LTR) covering auth, booking, holds, prepaid confirmation, personal account, corporate dashboard, and contact inquiries.
