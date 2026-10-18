# Project Status

Updated 2026-10-19. Source of truth for requirements is `MASTER_COMPLETION_CHECKLIST.md`.

## Baseline (verified this session)

| Check | Command | Result |
|---|---|---|
| Type check | `npx tsc --noEmit` | passes |
| Unit/API tests | `npm test` | 4 files, 29 tests, all pass |
| Frontend build | `npx vite build` | passes (large-chunk warning only) |
| Server bundle | `esbuild server.ts ...` | passes |
| Database-backed tests | none exist | not available (no test DB harness) |
| CI | none | `.github/workflows` absent |

Branch: `feature/company-loan-eligibility-workflow`. The working tree holds a large amount of uncommitted feature work (HR module, role previews, employee portal). It was not committed wholesale because it mixes unrelated changes.

## Metrics (provisional, 49 inventoried requirements)

| Metric | Value |
|---|---|
| Implemented (implemented-unverified + verified-complete) | 17 / 49 |
| Verified complete | 2 / 49 |
| Partially verified (in progress, unit tests only) | 5 / 49 |
| In progress | 13 / 49 |
| Not started | 18 / 49 |
| Deferred with reason | 1 / 49 |
| Backend/API completion, frontend completion, integration, release readiness | unknown: needs a complete inventory and DB-backed tests |

The denominator will grow as modules not yet inspected (projects, clients, documents, reporting) are audited.

## Changes this session

- SEC-01: `x-user-id` header auth was on by default in any non-production environment. It is now opt-in (`ALLOW_DEV_HEADER_AUTH=true`) and never active in production. `.env.example` default changed to `false`. Your local `.env` already sets it to `true`, so local development is unchanged.
- SEC-02: `server/middleware/tenantAuth.ts` trusted `x-user-id` and a body `userId`, so it could be used to impersonate users. It now uses only the authenticated session and re-checks membership and permission. It is not mounted on any route yet.
- SEC-03: `POST /api/portal/demo/reset` deleted the caller's data even in production while reporting "disabled". It now returns 403 in production.
- HR: payroll approve/pay/cancel and employee clock-in/out (needs migration `0007`).
- Employee portal: page-per-section navigation, reminders (personal, tagged, company), notifications, per-job client threads with approval, internal team messaging, owner oversight with a message policy. All of it runs on a browser-side demo store, not the server.

## Known defects and risks

- Migration `0007_hr_payroll_lifecycle_self_clock.sql` has not been applied to any database; the payroll status route and clock route will fail until it is.
- Drizzle snapshots exist only for migrations 0000-0001; `drizzle-kit generate` may try to re-create later changes.
- The employee portal communication features are not persisted server-side, so none of it is shared between users or devices.
- Repository root contains one-off patch scripts and `.before-*` backup files (`*.ps1`, `backend-rbac.txt`, `schema-section.txt`, `workspace-search.txt`); they should be removed once confirmed unneeded.
- Mock in-memory database is used whenever `DATABASE_URL` is a placeholder, which hides persistence bugs in development.
- The message policy scanner is pattern-based and can miss obfuscated contact details.

## Blockers

None. Integration tests need a disposable PostgreSQL database; until one is provisioned, authorization is tested with the authorization layer mocked.

## Next action

See `SESSION_HANDOFF.md`.
