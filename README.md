# MASAR Backend API (`v1.0`)

Production REST API for **MASAR (مَسَار)** — a private chauffeur and executive mobility platform serving individual and corporate clients in Egypt and France.

MASAR enforces a **Single Identity** account model shared across personal accounts and corporate workspaces, with a **prepaid-only** online checkout lifecycle (no postpaid corporate credit billing), integer-cent USD accounting, and UTC timestamp persistence.

- **Live Production Health Check:** `https://masar-back-end.vercel.app/health`

---

## Tech Stack

- **Runtime & Language:** Node.js `24.x`, TypeScript `6` (`strict`, `NodeNext`, ESM `"type": "module"`)
- **HTTP & Security:** Express `5`, `helmet`, strict `cors` (`credentials: true`), `cookie-parser`, tiered `express-rate-limit`
- **Database & ORM:** PostgreSQL `17` on [Neon](https://neon.tech/), Prisma ORM `7` (`@prisma/adapter-pg` + `pg`)
- **Validation & Auth:** Zod `4`, `bcrypt`, `jsonwebtoken`, `HttpOnly` cookie sessions (`masar_session`)
- **Email:** Nodemailer (Gmail SMTP in production, console dry-run by default in dev/CI, optional Mailpit locally)
- **Testing & Quality:** Vitest `5`, Supertest `7`, ESLint `10`, Prettier `3`

---

## Architecture & Folder Structure

The codebase uses a strict layered architecture with zero circular dependencies, centralized Zod + JSend contracts, and a **dual entrypoint** setup so local Node servers and Vercel Serverless Functions share the exact same Express `app`:

```text
masar-back-end/
├── api/
│   └── index.mjs         # Vercel Serverless entrypoint (exports built `dist/app.js` as default, no `app.listen()`)
├── src/
│   ├── app.ts            # Shared Express app factory (env validation, security, routes, error middleware)
│   ├── server.ts         # Local HTTP server (`app.listen()` + graceful SIGINT/SIGTERM shutdown)
│   ├── config/
│   │   ├── env.ts        # Zod-validated environment loader (fails fast on invalid/missing vars)
│   │   └── prisma.ts     # Prisma 7 + `@prisma/adapter-pg` (`pg.Pool`) cached on `globalThis`
│   ├── controllers/      # Route handlers with explicit Express `Request`/`Response` types
│   ├── middlewares/      # Auth, corporate tenant context, validation, rate limiting, error & 404 handlers
│   ├── routes/           # Express routers (`/health`, `/ready`, `/api/v1/*`)
│   ├── services/         # Domain logic, transactions, payment gateway isolation & mail transport
│   ├── types/            # Shared Express augmentation types
│   ├── utils/            # JSend envelopes, cookies, duration parsing, email sanitization & errors
│   ├── validators/       # Zod schemas for request bodies, params, and queries
│   └── generated/        # Gitignored Prisma 7 generated client (`pnpm run db:generate`)
├── prisma/
│   ├── schema.prisma     # PostgreSQL schema & enums
│   ├── migrations/       # SQL migrations
│   ├── seed-catalog.ts   # Production-safe fleet catalog seed (3 classes, 6 models, 6 packages)
│   ├── seed-showcase.ts  # Opt-in production-safe portfolio showcase bootstrap & public-only reset
│   ├── showcase-data.ts  # Disjoint showcase organizations, synthetic employees & relative UTC trip blueprints
│   └── seed.ts           # Dev-only full demo seed (hard-refused in production)
├── tests/                # Vitest + Supertest integration & unit test suites
├── docs/                 # API, schema, roadmap, constitution & Postman collection
└── vercel.json           # Rewrites all incoming requests (`/(.*)`) to `/api`
```

### Dual Entrypoint & Serverless Pool Reuse

- **Local (`src/server.ts`):** Used by `pnpm dev` and `pnpm start` (`node dist/server.js`). Calls `app.listen(env.PORT)` and drains HTTP, SMTP, and Prisma pools on `SIGINT`/`SIGTERM` with a `10s` force-exit ceiling.
- **Vercel (`api/index.mjs` + `vercel.json`):** `vercel.json` rewrites `/(.*)` to `/api`, where `api/index.mjs` imports and default-exports the pre-built `app` from `../dist/app.js` without calling `app.listen()` or triggering `@vercel/node` TypeScript re-compilation of `src/`. All env validation, Helmet, CORS, rate limiting, and `/api/v1/*` routes run identically in both modes.
- **Prisma 7 Singleton (`src/config/prisma.ts`):** `pg.Pool` and `PrismaClient` (using `@prisma/adapter-pg`) are cached on `globalThis` so warm Vercel Serverless invocations and dev reloads reuse a single pool instead of opening new connections on every request.

### Implemented Modules (`BE-001` – `BE-007`)

| Milestone  | Scope & Capabilities                                                                                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **BE-001** | Express 5 + TypeScript + PostgreSQL/Prisma 7 foundation, validated env loader, `helmet`, strict `cors`, tiered `express-rate-limit`, centralized JSend error handler, `GET /health` & `GET /ready` DB probes, graceful shutdown        |
| **BE-002** | Single Identity auth (`/api/v1/auth/*`): signup, 6-digit email OTP verification & resend cooldown, login, `HttpOnly` JWT cookie (`masar_session`) with `token_version` revocation, forgot/reset password OTP, Google Sign-In, logout   |
| **BE-003** | Fleet catalog (`executive-sedan`, `luxury-sedan`, `executive-suv` + 6 scheduled-only models), capacity-filtered search (`POST /api/v1/booking/search`), fare/availability revalidation, fixed packages & integer-cent pricing          |
| **BE-004** | Expiring booking holds (`POST`/`GET`/`DELETE /api/v1/booking/holds`), guest hold tokens (`X-Hold-Token`), atomic idempotent prepaid checkout (`POST /api/v1/booking/payments`), `MSR-YYYYMMDD-NNNN` trips & `RCP-YYYYMM-NNNN` receipts |
| **BE-005** | `userId`-scoped Personal Account (`/api/v1/account/*`): overview KPIs, paginated bookings & receipts, whitelisted profile updates (read-only verified email), password change with session rotation                                    |
| **BE-006** | Tenant-scoped Corporate Portal (`/api/v1/corporate/*`): role-scoped overview & trips (`admin` vs `employee`), `X-Organization-Id` multi-org selection, derived monthly statements, member invites & **Last Active Admin** guard        |
| **BE-007** | Public contact & corporate inquiries (`POST /api/v1/inquiries`) with `.strict()` validation, E.164 normalization, atomic `INQ-YYYYMMDD-NNNN` references, dual IP + per-email rate limiting & Nodemailer RTL-safe emails                |

---

## Local Development Setup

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
pnpm run db:generate
pnpm run db:migrate
```

Choose the appropriate seed script:

| Command                           | Safe in `NODE_ENV=production`?                                 | What It Writes                                                                                                                                                                                                                                                                              |
| --------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run db:seed:catalog`        | **Yes** (idempotent)                                           | Upserts the canonical 3 `vehicle_classes` (resets class defaults if modified), 6 `vehicle_models`, and insert-only bootstraps the 6 `mobility_packages` (`update: {}`, preserving live price, name, `imageUrl`, and `isActive` edits). Zero demo users, organizations, trips, or inquiries. |
| `pnpm run db:seed:showcase`       | **Opt-in** (`ALLOW_PRODUCTION_SHOWCASE_SEED=true`, direct URL) | Read-only catalog lookup + idempotently seeds the public portfolio showcase org (`Nile Horizon Group`, `demo@masar.test`) and (only when `OWNER_ADMIN_EMAIL` is set) a strictly separate private showcase org. Allocates conflict-free `MSR-`/`RCP-` refs via `reference_counters`.         |
| `pnpm run db:reset:showcase-demo` | **Opt-in** (`ALLOW_PRODUCTION_SHOWCASE_SEED=true`, direct URL) | Resets **only** rows scoped to the public showcase org (`Nile Horizon Group`) and `demo@masar.test`, increments demo `tokenVersion`, and re-seeds the public dataset. Ignores `OWNER_ADMIN_*`, never decrements `reference_counters`, and never mutates private or organic records.         |
| `pnpm run db:seed`                | **No** (hard-refused in production)                            | Calls `seedCatalog` plus idempotent demo users (Nukhba Executive Group + Tarek El-Masry), memberships, paid trips, payments, and receipts. Requires a non-default `SEED_DEV_PASSWORD`.                                                                                                      |

```bash
# Minimal production-parity fleet catalog only:
pnpm run db:seed:catalog

# Full local development demo dataset (requires SEED_DEV_PASSWORD in .env):
pnpm run db:seed
```

### 3. Run the Server & Verification Checks

```bash
pnpm dev                # Watch mode on http://localhost:4000 (`tsx watch src/server.ts`)
pnpm run typecheck      # tsc --noEmit (checks api/, src/, prisma/, tests/)
pnpm run lint           # eslint . --max-warnings=0
pnpm run format:check   # prettier --check .
pnpm run build          # Compile src/ to dist/ (`tsc -p tsconfig.build.json`)
pnpm start              # Run compiled local server (`node dist/server.js`)
pnpm test               # Full Vitest + Supertest integration & unit suite (uses .env.test)
```

### 4. Local SMTP Testing with Mailpit (Optional)

By default, `EMAIL_PROVIDER=console` logs only redacted dispatch metadata (`toDomain`, `subject`, `hasReplyTo`) and **never** logs OTP codes, raw invitation tokens, credentials, or message bodies. To inspect rendered RTL/LTR emails locally, run [Mailpit](https://mailpit.axllent.org/):

```bash
docker run --rm -p 1025:1025 -p 8025:8025 axllent/mailpit
```

Then configure `.env`:

```env
EMAIL_PROVIDER=smtp
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
SMTP_SECURE=false
EMAIL_FROM="MASAR <email@domain>"
INQUIRY_NOTIFY_EMAIL=concierge@masar.local
INQUIRY_CORPORATE_EMAIL=corporate@masar.local
```

---

## Production Deployment Strategy (Vercel + Neon PostgreSQL)

### 1. Vercel Project Settings

Configure the Vercel project with these exact Build & Output settings:

| Setting              | Value                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| **Framework Preset** | `Other`                                                                                                 |
| **Install Command**  | `pnpm install --frozen-lockfile --prod=false`                                                           |
| **Build Command**    | `pnpm run db:generate && pnpm run build && mkdir -p public && echo "User-agent: *" > public/robots.txt` |
| **Output Directory** | `public`                                                                                                |
| **Node.js Version**  | `24.x`                                                                                                  |

Why each setting is required:

- `--prod=false` ensures `prisma`, `typescript`, and `@types/*` devDependencies are installed during the Vercel build.
- `pnpm run db:generate` creates the gitignored Prisma 7 client in `src/generated/prisma/` before `pnpm run build` (`tsc -p tsconfig.build.json`) runs. Because `prisma.config.ts` reads `env("DATABASE_URL")`, `DATABASE_URL` must be configured in Vercel's build environment.
- Generating `public/robots.txt` with Output Directory `public` satisfies Vercel's static output check while `vercel.json` routes all API traffic (`/(.*)`) to the `api/index.mjs` Serverless Function.

### 2. Why Migrations & Catalog Seeding Run Outside Vercel Preview Builds

**Do not** run `pnpm run db:migrate:deploy` or `pnpm run db:seed:catalog` inside Vercel's Build Command:

- Every pull request and preview deployment triggers a Vercel build; running schema migrations during builds could mutate the production database before code is reviewed or merged.
- Run both commands intentionally from a controlled release step or local CLI against the **direct (non-pooled)** Neon connection string:

```bash
NODE_ENV=production DATABASE_URL="<neon-direct-url>" pnpm run db:migrate:deploy
NODE_ENV=production DATABASE_URL="<neon-direct-url>" pnpm run db:seed:catalog
```

**Never** run `pnpm run db:seed` against production — it is hard-refused when `NODE_ENV=production`.

### 3. Required Production Environment Variables (Vercel)

Set these variables in **Vercel → Project Settings → Environment Variables** (see [`.env.example`](.env.example) for full descriptions):

| Variable                  | Required          | Production Notes                                                                                                       |
| ------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                | Yes               | `production`                                                                                                           |
| `DATABASE_URL`            | Yes               | Use Neon's **pooled** (`-pooler`) URL with `sslmode=require` for serverless runtime; use **direct** URL for migrations |
| `FRONTEND_ORIGIN`         | Yes               | Exact canonical `https://` frontend origin (no trailing slash, path, or query string)                                  |
| `JWT_SECRET`              | Yes               | High-entropy random string, 32+ characters (placeholders are rejected in production)                                   |
| `JWT_EXPIRES_IN`          | Optional          | Default `7d` (explicit unit required: `s`, `m`, `h`, or `d`)                                                           |
| `COOKIE_NAME`             | Optional          | Default `masar_session`                                                                                                |
| `OTP_PEPPER`              | Yes               | High-entropy random string, 32+ characters (placeholders are rejected in production)                                   |
| `TRUST_PROXY`             | **Yes on Vercel** | Set to `1` so `express-rate-limit` and client IP parsing read the single Vercel proxy hop. Never set `true`.           |
| `GOOGLE_CLIENT_ID`        | Optional          | Google OAuth 2.0 Web Client ID for `POST /api/v1/auth/google`                                                          |
| `EMAIL_PROVIDER`          | Yes for email     | `smtp` (using `console` in production emits a startup warning and skips email delivery)                                |
| `SMTP_HOST`               | When `smtp`       | e.g., `smtp.gmail.com` for Gmail SMTP                                                                                  |
| `SMTP_PORT`               | When `smtp`       | `587` (STARTTLS, `SMTP_SECURE=false`) or `465` (TLS, `SMTP_SECURE=true`)                                               |
| `SMTP_SECURE`             | Optional          | Defaults to `true` when `SMTP_PORT=465`, `false` otherwise                                                             |
| `SMTP_USER` / `SMTP_PASS` | When `smtp`       | Required pair in production (for Gmail SMTP, use a Google App Password)                                                |
| `SMTP_TIMEOUT_MS`         | Optional          | Default `10000` (`1000`–`60000`)                                                                                       |
| `EMAIL_FROM`              | When `smtp`       | Must match `"MASAR <email@domain>"` or a valid bare email address                                                      |
| `INQUIRY_NOTIFY_EMAIL`    | When `smtp`       | General inquiry operations inbox (also used as fallback for corporate inquiries)                                       |
| `INQUIRY_CORPORATE_EMAIL` | Optional          | Dedicated operations inbox for corporate inquiries                                                                     |
| `PROTECTED_DEMO_EMAILS`   | Optional          | Comma-separated emails guarded against shared portfolio demo abuse (e.g. `demo@masar.test`); leave unset locally/CI    |

- **Same-Origin Frontend Proxy:** Configure `masar-front-end` on Vercel with `NEXT_PUBLIC_API_BASE_URL=/` and server-only `BACKEND_INTERNAL_URL=https://masar-back-end.vercel.app` so `masar_session` (`HttpOnly; SameSite=Lax; Secure`) behaves as a first-party cookie across all browsers.
- **v1.0 Portfolio Payment Mode:** `createSimulatedPaymentGateway` enables failure/cancellation overrides only outside production (`allowPaymentSimulation: !isProduction`). In production, simulated failure/cancellation overrides are disabled and real PSP integration is deferred post-`v1.0`.

---

## Health Check Endpoints

Both endpoints are mounted before the general API rate limiter with their own high-ceiling probe limiter ([`src/routes/health.routes.ts`](src/routes/health.routes.ts)) and execute `SELECT 1` against PostgreSQL with a `2,000 ms` timeout:

- **`GET /health`** — Live URL: `https://masar-back-end.vercel.app/health`
- **`GET /ready`** — Live URL: `https://masar-back-end.vercel.app/ready`

**`200 OK` Response (database connected):**

```json
{
  "status": "success",
  "data": {
    "status": "ok",
    "database": "connected",
    "uptimeSeconds": 42,
    "timestamp": "2026-12-30T02:41:00.000Z"
  }
}
```

If PostgreSQL is unreachable or exceeds the timeout, both endpoints return **`503 Service Unavailable`** with code `DATABASE_UNAVAILABLE`.

---

## Postman Collection & Environments

Complete Postman v2.1.0 artifacts covering every live route live in [`docs/postman/`](docs/postman/):

- [`docs/postman/masar-api.postman_collection.json`](docs/postman/masar-api.postman_collection.json) — 6 folders, 40 requests using `{{baseUrl}}` with zero hardcoded hosts or secrets
- [`docs/postman/masar-local.postman_environment.json`](docs/postman/masar-local.postman_environment.json) — `http://localhost:4000`
- [`docs/postman/masar-production.postman_environment.json`](docs/postman/masar-production.postman_environment.json) — production template

1. Import `masar-api.postman_collection.json` and your target environment JSON into Postman.
2. Set `baseUrl` (e.g., `https://masar-back-end.vercel.app` for production) and `seedPassword` (local dev only).
3. Test `GET /health` or `GET /ready`, then call `02. Auth -> Login` so Postman's Cookie Jar captures `masar_session` automatically.

---

## Documentation

- [docs/API.md](docs/API.md) — Endpoint contracts, JSend envelopes, error codes, and SMTP operational runbook
- [docs/SCHEMA.md](docs/SCHEMA.md) — PostgreSQL relational schema blueprint and constraints
- [docs/CONSTITUTION.md](docs/CONSTITUTION.md) — Architecture, security, transaction, and modularity constitution
- [docs/ROADMAP.md](docs/ROADMAP.md) — Milestone plan (`BE-001` through `BE-007`) and frontend integration steps
- [AGENTS.md](AGENTS.md) — Engineering and Git workflow rules
