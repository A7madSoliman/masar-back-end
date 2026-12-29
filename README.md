# MASAR Backend API (`v1.0`)

Production-ready REST API for **MASAR (مَسَار)** — a private chauffeur and executive mobility platform serving individual and corporate clients in Egypt and France.

MASAR enforces a **Single Identity** account model shared across personal accounts and corporate workspaces, with a **prepaid-only** online checkout lifecycle (no postpaid corporate credit billing), integer-cent USD accounting, and UTC timestamp persistence.

---

## Architecture & Implemented Modules (`BE-001` – `BE-007`)

The codebase follows strict layered modularity (`src/app.ts` → `routes/` → `controllers/` → `services/` → `utils/` / `config/`) with zero circular dependencies and centralized Zod + JSend contracts:

| Milestone  | Scope & Capabilities                                                                                                                                                                                                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **BE-001** | Express 5 + TypeScript (strict) + PostgreSQL/Prisma 7 foundation, validated env loader, `helmet`, strict `cors` (`credentials: true`), tiered `express-rate-limit`, centralized JSend error handler, `GET /health` & `GET /ready` DB probes, bounded graceful shutdown                               |
| **BE-002** | Single Identity authentication (`/api/v1/auth/*`): signup, 6-digit email OTP verification & resend cooldown, login, `HttpOnly` JWT cookie (`masar_session`, `SameSite=Lax`, `Secure` in prod) with `token_version` revocation, forgot/reset password OTP, Google OAuth ID token verification, logout |
| **BE-003** | Fleet catalog (`executive-sedan`, `luxury-sedan`, `executive-suv` + 6 scheduled-only models), capacity-filtered search (`POST /api/v1/booking/search`), read-only fare & availability revalidation (`POST /api/v1/booking/revalidate`), fixed packages & server-side integer-cent pricing            |
| **BE-004** | Expiring booking holds (`POST`/`GET`/`DELETE /api/v1/booking/holds`), guest hold tokens (`X-Hold-Token`), and atomic idempotent prepaid checkout (`POST /api/v1/booking/payments`, alias `/checkout`) generating `MSR-YYYYMMDD-NNNN` trips and frozen `RCP-YYYYMM-NNNN` receipts                     |
| **BE-005** | Authenticated, strictly `userId`-scoped Personal Account (`/api/v1/account/*`): overview KPIs, paginated bookings & detail, paginated individual receipts & detail, whitelisted profile updates (read-only verified email), and password change with session rotation                                |
| **BE-006** | Tenant-scoped Corporate Portal (`/api/v1/corporate/*`): role-scoped overview & trips (`admin` vs `employee`), `X-Organization-Id` multi-org selection, derived monthly statements (`STM-YYYY-MM`, admin-only), member roster & invitations, and transactional **Last Active Admin** protection       |
| **BE-007** | Public contact & corporate inquiries (`POST /api/v1/inquiries`) with `.strict()` validation, E.164 normalization, atomic `INQ-YYYYMMDD-NNNN` references, dual IP + per-email rate limiting, and lazy Nodemailer SMTP transactional emails (RTL-safe `ar`/`en`/`fr` templates)                        |

### Technology Stack

- **Runtime & Language:** Node.js `24.x`, TypeScript `6` (`strict`, `NodeNext`)
- **HTTP & Security:** Express `5`, `helmet`, strict `cors`, `cookie-parser`, `express-rate-limit`
- **Database & ORM:** PostgreSQL `17`, Prisma ORM `7` (`@prisma/adapter-pg` + `pg`)
- **Validation & Auth:** Zod `4`, `bcrypt`, `jsonwebtoken`
- **Email & Testing:** `nodemailer`, Vitest `5`, Supertest `7`, ESLint `10`, Prettier `3`

---

## Local Setup

### Prerequisites

- Node.js `24.x`
- `pnpm` `11.x` (managed via `packageManager` / Corepack)
- PostgreSQL `17` running locally (with databases `masar_dev` and `masar_test`)

### 1. Install & Configure Environment

```bash
pnpm install
cp .env.example .env
cp .env.test.example .env.test
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
Copy-Item .env.test.example .env.test
```

Update `.env` with your local `DATABASE_URL`, `JWT_SECRET`, `OTP_PEPPER`, and (optionally) `SEED_DEV_PASSWORD`. Keep `.env.test` pointing at your isolated `masar_test` database before running `pnpm test`. See [`.env.example`](.env.example) and [`.env.test.example`](.env.test.example) for all variables and validation rules.

### 2. Generate Client, Apply Migrations & Seed Data

```bash
pnpm db:generate
pnpm db:migrate:deploy
```

Choose the appropriate seed script for your environment:

| Command                | Safe in `NODE_ENV=production`?      | What It Writes                                                                                                                                                                                |
| ---------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:seed:catalog` | **Yes** (idempotent)                | Upserts **only** the canonical 3 `vehicle_classes` and 6 `vehicle_models`. Zero demo users, organizations, trips, or inquiries.                                                               |
| `pnpm db:seed`         | **No** (hard-refused in production) | Calls `seedCatalog` plus idempotent demo users (Nukhba Executive Group + Tarek El-Masry), memberships, paid trips, payments, and receipts. Requires a strong non-default `SEED_DEV_PASSWORD`. |

```bash
# Minimal production-parity fleet catalog only:
pnpm db:seed:catalog

# Full local development demo dataset (requires SEED_DEV_PASSWORD in .env):
pnpm db:seed
```

### 3. Run the Server & Quality Checks

```bash
pnpm dev            # Watch mode on http://localhost:4000
pnpm test           # Full Vitest + Supertest integration & unit suite (uses .env.test)
pnpm format:check   # Prettier check
pnpm lint           # ESLint (--max-warnings=0)
pnpm typecheck      # tsc --noEmit
pnpm build          # Compile to dist/
pnpm audit --prod   # Production dependency vulnerability check
```

### 4. Local SMTP Testing with Mailpit (Optional)

By default, `EMAIL_PROVIDER=console` acts as a safe non-network dry run that logs only redacted dispatch metadata (`toDomain`, `subject`, `hasReplyTo`) and **never** logs OTP codes, raw invitation tokens, credentials, or message bodies. Whenever you need to inspect rendered RTL/LTR HTML emails, read OTP codes, or open corporate invitation links locally, run [Mailpit](https://mailpit.axllent.org/) with `EMAIL_PROVIDER=smtp`:

```bash
# Start Mailpit (SMTP on :1025, Web UI on http://localhost:8025)
docker run --rm -p 1025:1025 -p 8025:8025 axllent/mailpit
```

Then set in `.env`:

```env
EMAIL_PROVIDER=smtp
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
SMTP_SECURE=false
EMAIL_FROM="MASAR <no-reply@masar.local>"
INQUIRY_NOTIFY_EMAIL=concierge@masar.local
INQUIRY_CORPORATE_EMAIL=corporate@masar.local
```

---

## Postman Collection & Environments

Complete Postman v2.1.0 artifacts covering every live route are stored in [`docs/postman/`](docs/postman/):

- [`docs/postman/masar-api.postman_collection.json`](docs/postman/masar-api.postman_collection.json) — 6 folders (`01. Health & Readiness`, `02. Auth`, `03. Booking (3-Stage Checkout)`, `04. Personal Account`, `05. Corporate Portal`, `06. Public Inquiries`), 40 requests using `{{baseUrl}}` with zero hardcoded hosts or secrets
- [`docs/postman/masar-local.postman_environment.json`](docs/postman/masar-local.postman_environment.json) — pre-configured for `http://localhost:4000`
- [`docs/postman/masar-production.postman_environment.json`](docs/postman/masar-production.postman_environment.json) — placeholder template for deployed APIs (`https://your-masar-api.onrender.com`)

### Importing & Running

1. In Postman, click **Import** and select `masar-api.postman_collection.json` plus your target environment JSON.
2. Select **MASAR Local** (or **MASAR Production**) in the top-right environment picker.
3. For seeded local testing, set `seedPassword` in the environment to your local `SEED_DEV_PASSWORD`.
4. Send `01. Health & Readiness -> Health Check` (`GET /health`) and `Readiness Probe` (`GET /ready`).
5. Send `02. Auth -> Login`. Postman's Cookie Jar automatically stores and sends the `HttpOnly` `masar_session` cookie on all subsequent requests to `{{baseUrl}}`.
6. Follow-up variables (`organizationId`, `holdId`, `guestHoldToken`, `personalBookingReference`, `personalReceiptReference`, `corporateTripReference`, `memberId`, `inquiryReference`) are captured automatically on `2xx` responses, and `POST /api/v1/booking/payments` auto-generates a unique `Idempotency-Key` header in its pre-request script.

---

## Production Deployment Notes (Free-Tier Stack)

This `v1.0` deployment uses a zero-cost production architecture while preserving cookie security, same-origin sessions, and operational resilience:

### 1. Database (Neon PostgreSQL)

- Provision a PostgreSQL 17 database on [Neon](https://neon.tech/) and copy the pooled/direct TLS connection string (`sslmode=require`) into `DATABASE_URL`.
- Apply schema migrations and populate the canonical fleet catalog (**never** run `pnpm db:seed` in production; it is hard-refused):

```bash
NODE_ENV=production pnpm db:migrate:deploy
NODE_ENV=production pnpm db:seed:catalog
```

### 2. Backend Service (Render Web Service)

- **Build Command:** `pnpm install --frozen-lockfile && pnpm db:generate && pnpm build`
- **Pre-Deploy / Release Command:** `pnpm db:migrate:deploy && pnpm db:seed:catalog`
- **Start Command:** `pnpm start` (`node dist/server.js`)
- **Health / Readiness Check Path:** `/ready` (or `/health`)
- **Graceful Shutdown:** `src/server.ts` handles `SIGTERM`/`SIGINT` by closing idle keep-alive sockets (`server.closeIdleConnections()`), draining in-flight requests, closing SMTP + Prisma pools, and enforcing a `10s` forced-exit ceiling.

### 3. Same-Origin Frontend Proxy (Vercel) & `TRUST_PROXY`

- Configure `masar-front-end` on Vercel to proxy `/api/*` (or backend requests) to the Render service origin so `masar_session` (`HttpOnly`, `SameSite=Lax`, `Secure`) remains first-party and works reliably across Safari/mobile browsers without `SameSite=None`.
- Set `FRONTEND_ORIGIN` to the exact canonical HTTPS frontend origin (no trailing slash, path, or query string).
- Set `TRUST_PROXY=1` (or the exact proxy hop count `1`–`10`) behind Render/Vercel so `express-rate-limit` keys clients by real IP rather than the proxy IP. Never set `TRUST_PROXY=true`.

### 4. Transactional Email (Brevo / SMTP)

Set `EMAIL_PROVIDER=smtp` with TLS/STARTTLS credentials:

```env
EMAIL_PROVIDER=smtp
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<your-brevo-smtp-login>
SMTP_PASS=<your-brevo-smtp-key>
SMTP_TIMEOUT_MS=10000
EMAIL_FROM="MASAR <no-reply@your-verified-domain.com>"
INQUIRY_NOTIFY_EMAIL=concierge@your-domain.com
INQUIRY_CORPORATE_EMAIL=corporate@your-domain.com
```

### 5. Required Production Secrets & Payment Mode

- Generate high-entropy `JWT_SECRET` and `OTP_PEPPER` (32+ random characters each; placeholder/low-entropy values are rejected at boot in production).
- **v1.0 Portfolio Payment Mode:** `createSimulatedPaymentGateway` remains enabled for non-production environments (`allowPaymentSimulation: !isProduction`). In production, simulated failure/cancellation overrides are disabled and real PSP integration is deferred to a post-`v1.0` milestone.

---

## Documentation

- [docs/API.md](docs/API.md) — Endpoint contracts, JSend envelopes, error codes, and SMTP operational runbook
- [docs/SCHEMA.md](docs/SCHEMA.md) — PostgreSQL relational schema blueprint and constraints
- [docs/CONSTITUTION.md](docs/CONSTITUTION.md) — Architecture, security, transaction, and modularity constitution
- [docs/ROADMAP.md](docs/ROADMAP.md) — Milestone plan (`BE-001` through `BE-007`) and frontend integration steps
- [AGENTS.md](AGENTS.md) — Engineering and Git workflow rules
