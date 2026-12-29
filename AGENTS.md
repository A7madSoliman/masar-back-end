# MASAR Backend — Agent Operating Rules

These rules govern every coding agent working inside `masar-back-end`.

Start with [docs/CONSTITUTION.md](docs/CONSTITUTION.md). Load [docs/SCHEMA.md](docs/SCHEMA.md) and [docs/ROADMAP.md](docs/ROADMAP.md) before designing or modifying models, endpoints, or migrations.

## 1. Branching & Git Flow

- After the initial bootstrap commit on `main`, **NEVER commit or push directly to `main`**.
- Always create a dedicated branch from current `main` per milestone (e.g., `feat/be-001-foundation`, `feat/be-002-auth`).
- Write clear, atomic [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (e.g., `feat: add health endpoint and jsend helpers`).
- Open a pull request targeting `main` and **wait for explicit human review and approval before merging**.
- Never force-push, squash shared history, or enable auto-merge without explicit owner instruction.

## 2. Secrets & Repository Hygiene

- Keep all changes strictly inside `masar-back-end/`. Never modify sibling repositories (`masar-front-end/`) unless explicitly instructed in a separate task.
- **NEVER commit secrets or environment files** (`.env`, `.env.*`). Only `.env.example` with non-secret placeholder values may be committed.
- **NEVER commit temporary planning files** (`implementation_plan.md`) or local report directories (`.reports/`).
- Do not install speculative packages; every dependency must be justified by the active milestone.

## 3. Constitution & Schema Compliance

- Strictly obey [docs/CONSTITUTION.md](docs/CONSTITUTION.md) on every route, controller, service, middleware, validator, Prisma query, and test.
- Keep `src/` modules focused (~150–400 lines; split above ~500 lines), strictly acyclic, and zero-overhead—preserving atomic `prisma.$transaction` blocks and `FOR UPDATE` lock sequences intact per [docs/CONSTITUTION.md](docs/CONSTITUTION.md) §9.
- Keep database models, constraints, indexes, and terminology aligned with [docs/SCHEMA.md](docs/SCHEMA.md).
- Follow the milestone order and scope boundaries in [docs/ROADMAP.md](docs/ROADMAP.md).
- Never pass raw `req.body`, `req.params`, or `req.query` directly to Prisma/DB calls.
- Never omit ownership (`userId`) or tenant/role (`organizationId`, `admin`/`employee`) scoping on protected queries and mutations.
- Never expose `password_hash`, OTP/token hashes, stack traces in production, or sensitive PII in API responses or logs.

## 4. Quality Checks

Once scripts are configured in `BE-001`, run the full verification suite before committing or opening a pull request:

1. `pnpm format:check`
2. `pnpm lint`
3. `pnpm typecheck`
4. `pnpm test`
5. `pnpm build`

Report actual command outputs honestly. Clearly call out any failed, skipped, or blocked checks and explain why.

## 5. Domain Alignment & Review Clarity

- Maintain 100% domain parity with `masar-front-end` terminology (`Single Identity`, prepaid-only, integer cents `fare_cents` / USD, `MSR-YYYYMMDD-NNNN`, `RCP-YYYYMM-NNNN`, derived `STM-YYYY-MM`, `booked`/`inProgress`/`completed`/`cancelled` vs `paid`, `admin`/`employee`, `active`/`pending`/`disabled`, Last Active Admin protection, UTC storage with `Africa/Cairo` display).
- Write documentation, code comments, commit messages, and summaries in English.
- Summarize every milestone change clearly — explaining architectural decisions, security controls, database transactions, and trade-offs — so the developer can review and learn from every change.

## 6. Structured Handoff Report & Windows Clipboard Rule

At the end of every completed milestone or delivery checkpoint, provide a clear, concise structured Markdown handoff report covering:

- Delivered architecture & **"why"** behind key design and security decisions
- Atomic commits and Pull Request link (never auto-merged)
- Verification results across all checks (`format:check`, `lint`, `typecheck`, `build`, `test`) and database migrations/seeds
- Seeded demo accounts/data summary (when applicable — **never** include real credentials, API keys, or production secrets)
- Exact next step

On Windows, copy the exact final Markdown report cleanly to the clipboard using UTF-8 encoding via native PowerShell:

```powershell
Set-Content -LiteralPath $reportFile -Value $report -Encoding UTF8
Get-Content -LiteralPath $reportFile -Raw -Encoding UTF8 | Set-Clipboard
```
