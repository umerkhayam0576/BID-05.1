# Implementation Log

Newest first. The requirement list and statuses live in `MASTER_COMPLETION_CHECKLIST.md` (this project's feature matrix; its statuses map to the standard ones: IMPLEMENTED_UNVERIFIED, PARTIALLY_VERIFIED, VERIFIED = VERIFIED_COMPLETE, and so on). The resume point is in `SESSION_HANDOFF.md`.

## 2026-10-19 (session 10): invoice accepted deliverables
- Task: add the recommended manual per-deliverable invoice flow; finance staff enter the amount rather than allocating quotation line prices.
- Files: `server/db/app-schema.ts`, `server/finance/routes.ts`, `src/components/views/InvoicesArView.tsx`, `database/schema.sql`, new `database/invoice_deliverable_upgrade.sql`, operations/status/checklist/handoff docs.
- Behavior: the finance UI lists accepted deliverables with an active client, lets finance staff enter invoice number, issue/due dates and amount, and posts to a workspace-scoped route. The server confirms the deliverable is accepted, its project/client belong to the workspace, the client is active, and currency matches the project quote currency when present. A nullable source-deliverable link with a workspace-scoped unique constraint prevents repeat billing. Tax remains zero. Creation is audited.
- Verification: generated schema export succeeded. Tests, type-check and build intentionally remain deferred until the requested later full verification pass. No database upgrade was applied.

## 2026-10-19 (session 9): live sales lead pipeline foundation
- Task: start the sales-to-cash backlog with persistent workspace-scoped leads and sales activity.
- Files: `server/sales/routes.ts` (new API), `server.ts` (mount `/api/sales`), `server/db/app-schema.ts`, `server/auth/workspaceRbac.ts`, `database/schema.sql`, `database/sales_quotes_upgrade.sql`, `src/components/employee/live/LiveSales.tsx` (new live portal), `src/components/views/EmployeeRolePortal.tsx` (sales portal wiring), operations/architecture docs and this checklist.
- Behavior: sales.view reads workspace leads and quotes; sales.manage creates and updates leads, manages stages and logs activity; sales.manage drafts and submits quotes; users with `sales.quotes.approve` approve or return them; only approved quotes can be marked sent. Owner and Admin roles have that permission by default; Manager memberships resolve to Admin permissions. Currency is selected per quote and tax is not calculated. The intended client email must match an active client portal account to view and accept/decline a sent quote. Accepted quotes can atomically create a client record/project and grant access to that exact client account. Lead owner/team lead assignments must be active internal workspace members. Mutations are audited.
- Verification: tests and build intentionally deferred until the requested later verification pass. `database/schema.sql` was regenerated. No operational database was changed.
- Remaining chain: client-specific invitation/onboarding tied to client records and email delivery for quotations. The accepted-deliverable invoice workflow is implemented but untested.

## 2026-10-19 (session 8): private deliverable file storage
- Task: PRJ-09 first complete slice: store company copies, secure downloads and storage limits.
- Existing architecture: PostgreSQL already tracked deliverable versions, file names/sizes and nullable `storageRef`; there was no persistent file body. The legacy documents UI uses a mock browser service and is not reused for project deliverables.
- Files: `server/projects/fileStorage.ts` (new private filesystem adapter and provider interface), `server/projects/routes.ts`, `server/db/app-schema.ts`, `database/schema.sql`, `database/deliverable_file_storage_upgrade.sql` (additive upgrade/backfill), project staff/client screens and API helper, integration tests, `.gitignore`, architecture/operations/checklist/status docs.
- Behavior: raw streamed uploads with random opaque keys, extension/size/quota checks, SHA-256, no public URLs, access-controlled streamed attachments, audit records, duplicate checksum rejection. The company copy remains untouched by client delivery, acceptance, revision or download. Client visibility and acceptance reference an exact version.
- Cloud decision research: Cloudflare R2 pricing was checked against its official pricing page on 2026-10-19; terms and remaining costs are documented in `docs/OPERATIONS.md`. No provider or paid service is configured because production data residency, credentials and durable-volume policy still need approval.
- Verification: type check pass; unit tests 41/41; PostgreSQL integration tests 234/234; production build pass. Schema baseline is regenerated. No authenticated browser test; the configured development database has not been migrated.
- Limitations: no malware scanner, S3/R2 or client Drive/SharePoint adapter, OAuth connection, resumable upload, automated orphan reconciliation or external delivery confirmation.
- Commit: none.
- Next: apply the additive schema update after backup; configure a durable private production volume or select an object-store provider and location; browser-test staff/client file upload, delivery and download.

## 2026-10-19 (session 7): project delivery workflow and client portal
- Task: PRJ-01, PRJ-02, PRJ-05 to PRJ-08.
- Files: `server/projects/routes.ts` (new), `server/db/app-schema.ts` (4 tables, project reference on security alerts), `database/schema.sql`, `server.ts`, `server/communications/routes.ts` (summary flag), `src/components/projects/*` (new), `EmployeePortalView.tsx`, `src/App.tsx` (client routing), `liveApi.ts`, tests `server/projects/projects.int.test.ts`.
- Schema: new tables `app_project_tasks`, `app_project_deliverables`, `app_deliverable_versions`, `app_project_messages`; new column `app_security_alerts.project_id`. Apply with `npm run db:push`.
- Tests: type check pass; `npm test` 41/41; `npm run test:int` 234/234; `npx vite build` pass. Screens not browser-tested.
- Commit: none.
- Next: browser check; deliverable file storage; sales-to-cash chain.

## 2026-10-19 (session 6): multi-company owner command center
- Task: GRP-01 to GRP-05.
- Files: `server/groups/routes.ts` (new), `server/db/app-schema.ts` (3 tables), `database/schema.sql`, `server.ts`, `src/components/wealth/GroupCommandCenter.tsx` (new), `PersonalFinanceHub.tsx`, `WealthSidebar.tsx`, `src/types/wealth.ts`, tests `server/groups/groups.int.test.ts`.
- Schema: new tables `app_groups`, `app_group_members`, `app_group_companies`. Apply with `npm run db:push`.
- Tests: type check pass; `npm test` 41/41; `npm run test:int` 207/207 (one earlier full run had hook failures during heavy memory pressure and passed on rerun); `npx vite build` pass. Screen not browser-tested.
- Commit: none.
- Next: browser check; project/task/deliverable workflow.

## 2026-10-19 (session 5): fresh-install database and constraints
- Task: OPS-01 (P0), OPS-05/06 documentation.
- Files: `scripts/dbInit.ts` (new), `server/db/app-schema.ts` (15 CHECK constraints), `database/schema.sql` (regenerated), `server/testing/schemaBaseline.int.test.ts`, `server/testing/dbConstraints.int.test.ts` (new), `docs/OPERATIONS.md` (new), `drizzle/README.md` (new), `package.json` (`db:init`).
- Schema: CHECK constraints only (no new tables). Existing databases get them through `npm run db:push`; it will fail if existing rows break a rule.
- Tests: `npx tsc --noEmit` pass; `npm test` 41/41; `npm run test:int` 192/192; `npx vite build` pass.
- Not done: backup restore test (no `pg_dump` here).
- Commit: none.
- Next: browser check of the live portal; multi-company owner design.

## 2026-10-19 (session 4): live communications
- Task: COM-01 to COM-04 server side, plus UI wiring.
- Files: `server/communications/routes.ts` (new), `server/db/app-schema.ts` (6 tables, `audience` column on reminders), `database/schema.sql`, `server.ts`, `src/shared/messagePolicy.ts` (shared scanner), `src/components/employee/live/*` (new), `EmployeePortalView.tsx`, `PortalInbox.tsx`, `EmployeeRolePortal.tsx`, `App.tsx`, tests `server/communications/comms.int.test.ts`.
- Schema: new tables `app_reminder_targets`, `app_chats`, `app_chat_members`, `app_chat_messages`, `app_message_policies`, `app_security_alerts`; new column `app_reminders.audience`. Apply with `npm run db:push`.
- Tests: `npx tsc --noEmit` pass; `npm test` 41/41; `npm run test:int` 187/187; `npx vite build` pass. UI not browser-tested.
- Commit: none.
- Next: browser check of the live portal; client job threads on the server.

## 2026-10-19 (session 3): audit trail, departments on permissions
- Task: FND-07 audit trail, RBAC-02.
- Files: `server/audit/auditLog.ts` (new), `server/workspace/routes.ts`, `server/finance/routes.ts`, tests `server/audit/*.test.ts`, `server/workspace/writes.int.test.ts`, `server/finance/loans.int.test.ts`.
- Schema/migrations: none (`app_audit_logs` already existed).
- Tests: `npx tsc --noEmit` pass; `npm test` 41/41; `npm run test:int` 163/163; `npx vite build` pass.
- Known defects: see `PROJECT_STATUS.md`.
- Commit: none (changes sit in files that also hold earlier uncommitted branch work).
- Next: push and confirm CI, then server-side persistence for reminders, notifications and messages.

## 2026-10-19 (session 2): finance integrity, ledger, CI
- Row locks and positive-amount rules for loans, repayments, approvals and ledger postings; invoice payments post to the ledger; account picker in the invoice dialog; workspace write-route tests; CI workflow written.
- Tests at checkpoint: 39 unit, 153 integration.

## 2026-10-19 (session 1): baseline, security fixes, real-database test harness
- Baseline audit and documentation; fixes for header auth, tenant guard, demo reset, unique-violation handling, status mapping, RBAC on finance, members/ownership joins, async error handling, error leakage, client privacy; disposable PostgreSQL harness; HR payroll lifecycle and clock-in/out; employee portal communication demo; commit d6aad66.
