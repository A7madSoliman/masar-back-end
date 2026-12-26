# MASAR Backend API

Backend REST API for **MASAR (مَسَار)** — a premium private chauffeur and executive mobility platform serving individual and corporate customers in Egypt and France.

MASAR operates a **Single Identity** account model across personal accounts and corporate workspaces, with a **prepaid-only** online payment model (no postpaid corporate credit billing).

## Current Status

**Bootstrap complete (documentation & governance).** Application source code, `package.json`, dependencies, and Prisma configuration will be introduced in milestone `BE-001` on a dedicated feature branch.

## Approved Technology Stack

- **Runtime & Language:** Node.js, TypeScript (strict mode)
- **HTTP Framework:** Express
- **Package Manager:** pnpm
- **Database & ORM:** PostgreSQL, Prisma ORM
- **Validation:** Zod (`body`, `params`, `query`)
- **Authentication & Passwords:** `bcrypt`, JWT stored in `HttpOnly` cookies with `token_version` invalidation
- **Security & Transport:** `helmet`, strict `cors` (`credentials: true`), `express-rate-limit`
- **Testing:** Vitest, Supertest

## Domain Alignment

This backend aligns strictly with the `masar-front-end` domain model:

- **Identity:** Single Identity (`users`) shared between personal accounts and corporate workspaces. Pending corporate invitations allow a nullable `user_id` until accepted.
- **Prepaid-only checkout:** Every booking requires full online payment before confirmation. No postpaid credit billing exists.
- **Money:** Stored as integer cents (`fare_cents`, `amount_cents`) in USD corresponding to whole illustrative USD on the frontend.
- **Time:** Stored in UTC (`TIMESTAMPTZ`) and formatted in `Africa/Cairo` at the presentation layer. Language (`ar`, `en`, `fr`), market, currency, and timezone remain independent concerns.
- **References:** Trip references use `MSR-YYYYMMDD-NNNN`, individual prepaid receipts use `RCP-YYYYMM-NNNN`, and corporate monthly expense statements use derived `STM-YYYY-MM` identifiers.
- **Status separation:** Trip lifecycle (`booked`, `inProgress`, `completed`, `cancelled`) is strictly separate from payment status (`paid`).
- **Corporate governance:** Organization roles are `admin` and `employee`; member statuses are `active`, `pending`, and `disabled`; **Last Active Admin** protection blocks demoting or disabling the sole remaining active admin. Corporate administration grants zero platform-admin privileges.
- **Booking rules:** Services are `pointToPoint` and `hourly`; timing is `scheduled` (class or specific model) and `onDemand` (class only); vehicle classes are `executive-sedan`, `luxury-sedan`, and `executive-suv`.

## Git Flow Workflow

After the initial bootstrap commit on `main`:

1. **Never commit or push directly to `main`.**
2. Branch from up-to-date `main` for each milestone (for example, `feat/be-001-foundation`).
3. Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for atomic commits.
4. Run all configured quality checks (`format:check`, `lint`, `typecheck`, `test`, `build`) before opening a pull request.
5. Open a pull request to `main` and wait for explicit human review and approval before merging.

## Documentation

- [AGENTS.md](AGENTS.md) — Operating rules for coding agents working in this repository
- [docs/CONSTITUTION.md](docs/CONSTITUTION.md) — Architecture, layering, API contract, and security constitution
- [docs/SCHEMA.md](docs/SCHEMA.md) — PostgreSQL relational schema blueprint and architectural rationale
- [docs/ROADMAP.md](docs/ROADMAP.md) — Milestones `BE-001` through `BE-007` and incremental frontend integration plan
