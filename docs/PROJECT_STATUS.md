# Project Status

Updated 2026-10-19. Source of truth for requirements is `MASTER_COMPLETION_CHECKLIST.md`.

## Baseline (verified 2026-10-19)

| Check | Command | Result |
|---|---|---|
| Type check | `npx tsc --noEmit` | passes (was briefly failing with 20 errors in sales/finance routes after the sales work; fixed 2026-10-19) |
| Unit tests | `npm test` | 10 files, 59 tests, all pass |
| Integration tests (real PostgreSQL, real Express app) | `npm run test:int` | 21 files, 359 tests, all pass (22 telephony, 24 lead, 20 commission, 20 project-operations, 12 time-clock, 23 background-job tests and the upgrade-script test); unit tests 59 |
| Frontend build | `npx vite build` | passes (large-chunk warning only) |
| Server bundle | `esbuild server.ts ...` | passes |
| CI | written, not yet run | `.github/workflows/ci.yml` (type check, unit, integration, build) |

Integration tests start a disposable PostgreSQL (embedded binaries, random port, temp folder) and never touch the database in `.env`.

## Since the verified baseline

The live Sales portal and workspace-scoped lead/activity API are implemented but not verified. Quotation drafts, line items, per-quote currency, no-tax totals, audit events and an approval gate are also implemented. Every quote must be approved by a role with `sales.quotes.approve` before being marked sent; Owner/Admin have the permission by default and Manager membership resolves to Admin. Matched client accounts can accept or decline sent quotes in the client portal; accepted quotes can create a client/project and grant access to that client account. Finance staff can create manual invoices from accepted deliverables, entering amount, number and dates; the backend prevents duplicates and enforces project quote currency when present. These changes are intentionally unverified until the requested full testing pass. Existing databases need `database/sales_quotes_upgrade.sql` and `database/invoice_deliverable_upgrade.sql` or a reviewed `npm run db:push`.

Branch: `feature/company-loan-eligibility-workflow`. The working tree holds a large amount of uncommitted feature work (HR module, role previews, employee portal) mixed with the fixes below, so it was not committed wholesale. See `SESSION_HANDOFF.md`.

## Metrics (provisional, 72 inventoried requirements)

| Metric | Value |
|---|---|
| Implemented (implemented-unverified + verified-complete) | 42 / 72 |
| Verified complete | 29 / 72 |
| Partially verified (any status) | 13 / 72 |
| In progress | 10 / 72 |
| Not started | 19 / 72 |
| Deferred with reason | 1 / 59 |
| Backend/API completion, frontend completion, integration, release readiness | unknown: needs a complete inventory |

The denominator will grow as modules not yet inspected (projects, clients, documents, reporting) are audited.

## Fixed this session

- SEC-01: `x-user-id` header auth was on by default in any non-production environment. It is now opt-in (`ALLOW_DEV_HEADER_AUTH=true`) and never active in production. `.env.example` default is `false`; your local `.env` already sets `true`, so local development is unchanged.
- SEC-02: `server/middleware/tenantAuth.ts` trusted `x-user-id` and a body `userId`. It now uses only the authenticated session. It is not mounted on any route yet.
- SEC-03: `POST /api/portal/demo/reset` deleted data in production while reporting "disabled". It now returns 403 in production.
- OPS-03: duplicate payroll runs, attendance rows and other unique-key conflicts returned HTTP 500 instead of 409 because Drizzle wraps driver errors (`error.cause.code`). Fixed in `server/workspace/routes.ts`.
- Roles and permissions routes returned 500 instead of 403 to non-members (not a data leak). Status mapping is centralised in `authzErrorStatus`.
- Company finance routes used the old membership role only, so a user holding the Finance role was denied. They now honour RBAC `finance.manage` (writes) and `finance.view` (reads).
- Members and ownership endpoints (`/api/entities/:id/members`, `/api/ownership-legal/:id/ownership`) crashed on real PostgreSQL because they joined a text column to a uuid column. Fixed with a cast.
- Personal-finance handlers had no error handling: a malformed id caused an unhandled rejection that hangs the request and can crash the Node process. Fixed app-wide (`express-async-errors` plus a final error handler).
- Raw database errors (SQL text, table names, parameters) were returned to browsers in about 116 places. A response filter now replaces every 5xx message and any raw database error, and logs the original on the server.
- External client accounts could list the company's members (emails, ownership percentages) and read legal documents and agreements. Clients are now refused; employees no longer see ownership figures.
- Invitation creation now uses RBAC permissions (`people.manage`) instead of legacy role names; added `POST /api/workspace/invitations/:id/revoke`.
- Ownership-legal routes accept a workspace id or slug consistently and refuse anything else before touching the database.
- **Money integrity (P0):** concurrent loan repayments could repay more than was owed (six simultaneous 300 repayments on a 1,000 loan all succeeded), concurrent disbursements could overdraw an account, and two simultaneous approvals of one application could disburse the loan twice. All balance-changing operations now lock the rows they read (`FOR UPDATE`) and approvals claim the application inside the transaction.
- Manual company-ledger adjustments were recorded without changing the account balance (ledger and balance drifted apart). They now change the balance, may be negative, and cannot overdraw.
- Zero-value loans, repayments, expenses and requested amounts were accepted; all now require an amount greater than zero.
- Duplicate invoice numbers returned a server error; they now return 409.
- Legal documents and agreements are now limited to owners, admins and managers (owner decision).
- Invoice payments now post to the company ledger (payment plus processing fee) when the account is unambiguous or explicitly chosen; the invoice dialog has an account picker. Previously a paid invoice changed no balance.
- **Audit trail:** the `app_audit_logs` table existed but nothing wrote to it or read from it. Sensitive actions across roles, departments, invitations, HR, payroll, loans, ledger and invoices are now recorded with actor, before/after and timestamp (credentials and bank-like fields redacted), and `GET /api/workspace/audit-logs` serves them to holders of `security.audit`. There are no edit or delete routes.
- Department create/edit/delete now check the `people.manage` permission instead of legacy owner/admin role names.
- Test hygiene: three of my earlier role-delete and cross-company tests passed for the wrong reason (they sent `workspaceId` in the body of a DELETE that reads it from the query string, so the server answered 400 before reaching the rule being tested). They now use the correct request and assert the exact status.
- **Communications moved to the server:** reminders (personal, tagged, company-wide, by department), notifications, team chat (channels and direct messages) and the owner's message policy with security alerts now live in the database behind `/api/comms`, scoped to the company and tested against a real PostgreSQL. The employee portal (services), and the HR and Finance portals, use the live API when opened for a company workspace; the role preview in Organization Settings still shows demo data. New tables: reminder targets, chats, chat members, chat messages, message policies, security alerts (`database/schema.sql` regenerated). Client job threads remain demo-only.
- **Fresh installs (OPS-01, was the top P0):** `npm run db:init` now builds a complete database from `database/schema.sql` (73 tables) and refuses to run against a database that already has tables. A test proves it equals the code's schema, including constraints and indexes. The 15 HR and payroll CHECK rules that only existed in the old migration files are now part of the schema, and the database rejects bad rows even when the API is bypassed (tested directly). `docs/OPERATIONS.md` documents setup, backups and the environment.
- **Multi-company owner command center (new):** groups (holding companies) with owner, admin and viewer roles. A group sees a company only after that company's owner consents; the owner can withdraw at any time; a withdrawn company can be re-requested but not silently re-linked. The overview shows each company side by side plus group totals (cash, receivables, overdue invoices, 30-day income and expenses, people, pending leave, loans, and payroll totals for owners and admins), per currency, never converted or merged across currencies or companies, with no names or salaries. Every grant, request, withdrawal and view is written to the affected company's own audit trail. Group membership gives no access inside the companies. New tables: groups, group members, group companies (`database/schema.sql` regenerated). Screen: Personal Hub > Group Command Center (not yet exercised in a browser).
- **Project delivery workflow (new, server side):** clients, projects, tasks, deliverables with versions, and a project conversation, at `/api/projects`. Work is assigned; the reviewer must be someone other than the assignee (also enforced in the database); deliverables go through independent internal review, a manager hands them to the client, and only the client's users accept or ask for a revision. Clients see only projects they were given access to and only what was handed over: no tasks, internal notes, staff names or costs. Staff messages to the client are scanned against the message policy (flag or block, owner alerted). A project cannot be completed while tasks or deliverables are open. New tables: tasks, deliverables, deliverable versions, project messages (and a project reference on security alerts).
- **Deliverable file storage (PRJ-09, partial):** file bodies now stream to a private filesystem adapter; version metadata, SHA-256 and size remain in PostgreSQL. Manager-configurable max size, extension allowlist and per-workspace quota are enforced. Downloads re-check project access and clients can fetch only the exact revision handed over; the accepted version is persisted. The company copy is never removed by delivery, acceptance or client revisions. PostgreSQL integration tests cover these rules. Deployment still needs a durable shared private volume or approved object-storage adapter, virus scanning, resumable uploads, operational reconciliation and browser testing; the filesystem implementation is not a cloud-drive integration.
- **Client users now get a client portal:** the app used to send anyone without an employee membership into the company dashboard shell, including client accounts. A user whose only memberships are client accounts now gets the client portal (`ClientProjectsPortal`). Data was already protected by the APIs; this fixes what they see.
- Impossible dates (such as 2026-02-31) in the new project routes are rejected with 400 instead of reaching the database.
- HR: payroll approve/pay/cancel and employee clock-in/out are implemented and verified end-to-end.
- Employee portal (demo data only): page-per-section navigation, reminders (personal, tagged, company), notifications, per-job client threads with approval, internal team messaging, owner oversight with a message policy.

## Known defects and risks

- Backups are documented but untested: `pg_dump` is not available on the development machine (OPS-05). Run the runbook in `docs/OPERATIONS.md` once on the real server.
- Finance gaps found (not defects in what exists): there is no expense approval or reimbursement workflow (FIN-08); loan interest is stored but never applied and there is no amortization schedule (FIN-09).
- The live portal pages (reminders, notifications, messages, alerts, projects) and the client portal are compiled and their API is tested, but the screens themselves have not been exercised in an authenticated browser. Projects, tasks and estimates in the services portal are still sample data (a notice says so), and the older demo job threads now exist only in the read-only role preview. Deliverable file storage currently uses a private filesystem adapter and is not yet backed by an approved cloud object store or malware scanner.
- Drizzle snapshots exist only for migrations 0000-0001.
- Repository root contains one-off patch scripts and `.before-*` backup files; remove once confirmed unneeded.
- A mock in-memory database is used whenever `DATABASE_URL` is a placeholder, which hides persistence bugs in development.
- The message policy scanner is pattern-based and can miss obfuscated contact details.
- Attendance clock-in uses the UTC date for "today".

## Blockers

None. Environment note: the type checker (`tsc`) can run out of memory when another large process is running on the machine; use `GOMEMLIMIT=300MiB GOGC=40 npx tsc --noEmit --checkers 1`.

## Next action

See `SESSION_HANDOFF.md`.
