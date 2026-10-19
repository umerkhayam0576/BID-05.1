# Test Strategy

Framework: Vitest 5 with Supertest. Type check: `npm run lint` (`tsc --noEmit`). Build: `npm run build`.

| Command | What it runs |
|---|---|
| `npm test` | unit tests, no database (41 tests) |
| `npm run test:int` | integration tests against a disposable PostgreSQL (234 tests, about 50 seconds) |

## Unit tests
| File | Covers |
|---|---|
| `server/auth/middleware.test.ts` | legacy header auth is opt-in and never in production |
| `server/middleware/tenantAuth.test.ts` | tenant guard ignores client user ids, status mapping, permission check, no error leakage |
| `server/portal/routes.test.ts` | demo reset refused in production |
| `server/middleware/safeErrors.test.ts` | server error messages and raw database errors are replaced |
| `server/audit/auditLog.test.ts` | audit redaction of credentials and bank-like fields |
| `server/finance/validation.test.ts` | finance error handler, cent arithmetic, positive amounts, duplicate mapping |
| `src/components/employee/portalStore.test.ts` | demo portal store: policy scanner, flag/block modes, alert review rights, job workflow, reminder tagging, private chats |

## Integration tests (real PostgreSQL + the real Express app)
| File | Covers |
|---|---|
| `server/workspace/tenancy.int.test.ts` | 401 without credentials, header auth rejected, cross-tenant reads and writes blocked, role gates (invitations, HR, salaries, roles) |
| `server/workspace/hr.int.test.ts` | payroll lifecycle and concurrency, clock-in/out rules, leave flow, attendance validation and conflicts |
| `server/workspace/invitations.int.test.ts` | create, role restrictions, custom role with people.manage, accept (wrong email/token, reuse, expiry), revoke, token hashes never exposed |
| `server/finance/tenancy.int.test.ts` | company finance auth, cross-tenant reads and writes, Finance/HR/Employee roles |
| `server/finance/loans.int.test.ts` | loan disbursement, repayment, concurrency (no overdraw, no overpayment, single approval), applications and eligibility policy |
| `server/finance/ledger.int.test.ts` | ledger postings, reconciliation invariant, expenses, invoices, invoice payments posting to the ledger (duplicates, concurrency, currency, tenancy) |
| `server/workspace/writes.int.test.ts` | employee edits, compensation history, departments, roles and permissions: gating, validation, cross-company blocking |
| `server/communications/comms.int.test.ts` | reminders (personal, tagged, company, department, per-person done, delete), notifications, team chat (default channel, DMs, channels, pagination), message policy and security alerts, portal summary, tenant isolation |
| `server/projects/projects.int.test.ts` | clients, project creation and validation, visibility for staff and clients, access grants, task review cycle and separation of duties, deliverable versions, internal review and client acceptance, what clients never see, project conversation with the message policy, completion rules, people picker |
| `server/groups/groups.int.test.ts` | group roles, consent (direct link, pending request, approval only by the company owner), withdrawal and re-request, overview per currency, privacy of people and payroll, audit of cross-company views, no access inside companies |
| `server/audit/audit.int.test.ts` | audit trail: access control, no edit or delete, actions recorded with actor and before/after, no tokens stored, pagination and filters |
| `server/entity/isolation.int.test.ts` | entities, ownership-legal and personal-finance: cross-company and cross-user isolation, client restrictions, tax id and ownership visibility, malformed ids |
| `server/testing/schemaBaseline.int.test.ts` | `db:init` builds a fresh database equal to the code (tables, columns, constraints, indexes) and refuses to touch a used one |
| `server/testing/dbConstraints.int.test.ts` | the database itself rejects invalid HR and payroll rows (positive amounts, statuses, date order, currency, cross-company references) |

Harness (`server/testing/`):
- `startTestDb.ts` starts embedded PostgreSQL in a temp folder on a free port and creates the schema from the Drizzle definitions (what `db:push` does). The legacy SQL files in `drizzle/` are not used because they cannot build a database (OPS-01). `server/db/schema.ts` and `app-schema.ts` both export `users`, `financeAccounts` and `financeTransactions`, so the harness prefixes keys to avoid silently losing three tables.
- `globalSetup.ts` starts it once per run and sets `DATABASE_URL` for the test workers.
- `fixtures.ts` creates companies with real RBAC roles, users, employees and signed tokens, and refuses to run unless `DATABASE_URL` is the disposable database.

Test-writing pitfall: some DELETE routes read `workspaceId` from the query string, not the body. A request that sends it in the body gets a 400 before the rule under test runs, so always assert exact status codes rather than 'at least 400'.

Notes:
- vitest 5's `vi.fn().mockRejectedValue` leaves rejected promises unhandled, so unit tests use plain functions.
- If `npm install` fails to fetch the Windows PostgreSQL binary with an SSL error, download `@embedded-postgres/windows-x64` with curl and run `npm i --no-save <file.tgz>`.

## Not covered by automated tests
The live portal screens (`src/components/employee/live/*`), the projects screens and client portal (`src/components/projects/*`), the group screen and the invoice payment dialog. A browser test tool (Playwright) is the next step.

## CI
`.github/workflows/ci.yml` runs type check, unit tests, integration tests and the production build on every push and pull request. Not yet run on GitHub.

## Gaps (in priority order)
1. Stripe webhook and the few remaining read routes (memberships, role detail).
2. Finance features not built yet: expense approval, loan interest and amortization (FIN-08, FIN-09).
3. Audit coverage for logins, logouts and document access once those features exist.
4. End-to-end browser tests (Playwright) for login, invitation acceptance, the invoice payment dialog and the portals.

## Browser smoke test (added 2026-10-19)

`npm run test:browser` builds the front end, boots the real Express app and built UI on a disposable PostgreSQL (never the database in `.env`), seeds a company through the real API, and drives Edge or Chrome (installed locally; `puppeteer-core` downloads nothing) through four sign-ins: owner, salesperson, detailer and client. Each person gets an isolated browser context (pages share cookies otherwise and silently swap identities). It writes screenshots to a folder you can pass as the first argument and prints any page error or unexpected failed API call. It found a deleted route that made every company workspace unopenable and a malformed URL in the new sales screen, neither of which the API tests could see. Extend it whenever a screen is added. It is not part of CI yet.
