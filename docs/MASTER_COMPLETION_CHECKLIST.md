# Master Completion Checklist

Provisional inventory (v1, 2026-10-19). It is built from the repository as inspected plus the product requirements given in conversation. Items marked "not yet inspected" are counted as `NOT_STARTED` until proven otherwise. The denominator will grow as the inventory is refined; metrics in `PROJECT_STATUS.md` are therefore provisional.

Status: NOT_STARTED, IN_PROGRESS, IMPLEMENTED_UNVERIFIED, VERIFIED_COMPLETE, BLOCKED, DEFERRED_WITH_REASON.
Verification: NOT_TESTED, TEST_FAILED, PARTIALLY_VERIFIED, VERIFIED.

| ID | Pri | Requirement | Status | Verification | Evidence / remaining work |
|---|---|---|---|---|---|
| SEC-01 | P0 | Legacy `x-user-id` header auth is opt-in and never active in production | VERIFIED_COMPLETE | VERIFIED | `server/auth/middleware.test.ts` (5 tests) |
| SEC-02 | P0 | Tenant guard derives identity only from the authenticated session and re-checks workspace membership and permission | IMPLEMENTED_UNVERIFIED | PARTIALLY_VERIFIED | `server/middleware/tenantAuth.test.ts` (7 tests, authorization layer mocked). Needs DB-backed integration test. Guard is not yet mounted on any route. |
| SEC-03 | P0 | Destructive demo reset refused in production | VERIFIED_COMPLETE | VERIFIED | `server/portal/routes.test.ts` |
| SEC-04 | P0 | `GET /invitations` requires `people.manage`; non-members get 403 | IMPLEMENTED_UNVERIFIED | NOT_TESTED | Needs DB-backed route test |
| SEC-05 | P0 | Cross-tenant access tests for every workspace-scoped route (direct calls, swapped IDs) | NOT_STARTED | NOT_TESTED | Needs a real test database |
| SEC-06 | P1 | Rate limiting, CSRF review, upload validation, dependency audit | NOT_STARTED | NOT_TESTED | Not assessed |
| FND-01 | P1 | Authentication: sessions, bearer tokens, logout | IMPLEMENTED_UNVERIFIED | NOT_TESTED | `server/auth/routes.ts`, `middleware.ts` |
| FND-02 | P1 | Password recovery and account security | NOT_STARTED | NOT_TESTED | Not yet inspected |
| FND-03 | P1 | RBAC resolution and role/permission editing (API enforced) | IMPLEMENTED_UNVERIFIED | NOT_TESTED | `server/auth/authorization.ts`, `workspaceRbac.ts`, roles routes |
| FND-04 | P1 | Invitations: create, accept, expiry, revoke | IN_PROGRESS | NOT_TESTED | Revoke not confirmed |
| FND-05 | P1 | Multi-company membership and workspace switching | IMPLEMENTED_UNVERIFIED | NOT_TESTED | |
| FND-06 | P1 | Workspace configuration is generic: no hard-coded company identity in product defaults | IN_PROGRESS | NOT_TESTED | Demo data and the mock DB store still contain sample company data; audit needed |
| FND-07 | P2 | Audit trail for sensitive changes | IN_PROGRESS | NOT_TESTED | Partial (portal audit events, role changes unverified) |
| HR-01 | P1 | Employee directory and profile | IMPLEMENTED_UNVERIFIED | NOT_TESTED | `WorkspaceEmployeeDirectory.tsx`, `/employees` |
| HR-02 | P1 | Compensation history | IMPLEMENTED_UNVERIFIED | NOT_TESTED | `/employees/:id/compensation` |
| HR-03 | P1 | Attendance: manual entry, monthly view, employee self clock-in/out | IMPLEMENTED_UNVERIFIED | NOT_TESTED | Self clock uses UTC date; migration 0007 not applied |
| HR-04 | P1 | Leave requests and approval | IMPLEMENTED_UNVERIFIED | NOT_TESTED | `/hr/leave-requests` |
| HR-05 | P1 | Leave policies and balances | NOT_STARTED | NOT_TESTED | |
| HR-06 | P1 | Payroll: draft, approve, mark paid, cancel | IMPLEMENTED_UNVERIFIED | NOT_TESTED | Migration 0007 unapplied; gross only, no tax/net; no Finance ledger link |
| HR-07 | P1 | Payroll posts to Finance ledger without duplicates | NOT_STARTED | NOT_TESTED | |
| HR-08 | P2 | Payslips and payroll history | NOT_STARTED | NOT_TESTED | |
| HR-09 | P2 | Recruitment, onboarding, probation | NOT_STARTED | NOT_TESTED | |
| HR-10 | P2 | Performance, training, certifications | NOT_STARTED | NOT_TESTED | |
| HR-11 | P2 | Employment documents, equipment, HR cases | NOT_STARTED | NOT_TESTED | |
| HR-12 | P2 | Offboarding and final settlement | NOT_STARTED | NOT_TESTED | |
| HR-13 | P2 | Employee advances and payroll deductions | NOT_STARTED | NOT_TESTED | |
| HR-14 | P1 | Employee bank details | DEFERRED_WITH_REASON | NOT_TESTED | Owner deferred credentials and bank details for now |
| HR-15 | P2 | Role-based HR/Finance portal previews from real role data | IMPLEMENTED_UNVERIFIED | NOT_TESTED | `RolePortalHrPreview`, `RolePortalFinancePreview` |
| FIN-01 | P1 | Company accounts and transactions | IMPLEMENTED_UNVERIFIED | NOT_TESTED | `/api/finance/company/*` |
| FIN-02 | P1 | Loan eligibility policies, applications, decisions | IMPLEMENTED_UNVERIFIED | NOT_TESTED | |
| FIN-03 | P1 | Loan disbursement and repayments | IMPLEMENTED_UNVERIFIED | NOT_TESTED | Duplicate-posting protection unverified |
| FIN-04 | P1 | Expenses, invoices, invoice payments | IMPLEMENTED_UNVERIFIED | NOT_TESTED | |
| FIN-05 | P1 | Reconciliation and deterministic money maths tests | NOT_STARTED | NOT_TESTED | |
| PRJ-01 | P1 | Clients, contacts, onboarding | IN_PROGRESS | NOT_TESTED | Several screens still use sample data |
| PRJ-02 | P1 | Projects, assignment, status, deliverables | IN_PROGRESS | NOT_TESTED | |
| PRJ-03 | P1 | Configurable services/categories/templates | NOT_STARTED | NOT_TESTED | Not yet inspected |
| PRJ-04 | P2 | Quotations and proposals | IN_PROGRESS | NOT_TESTED | |
| PRJ-05 | P1 | Client-side review, change requests and addenda against persisted jobs | IN_PROGRESS | NOT_TESTED | UI exists on demo store only |
| COM-01 | P1 | Reminders (personal, tagged, company-wide) persisted per workspace | IN_PROGRESS | PARTIALLY_VERIFIED | Demo store only (`portalStore.ts`, 20 unit tests); no server persistence |
| COM-02 | P1 | Persistent notifications | IN_PROGRESS | PARTIALLY_VERIFIED | Same: demo store only |
| COM-03 | P1 | Internal messaging and per-job threads | IN_PROGRESS | PARTIALLY_VERIFIED | Same: demo store only |
| COM-04 | P1 | Owner oversight: monitoring policy, alerts, full client-thread access | IN_PROGRESS | PARTIALLY_VERIFIED | Same: demo store only; scanner is pattern-based |
| COM-05 | P2 | Email/SMS delivery | NOT_STARTED | NOT_TESTED | |
| RPT-01 | P2 | Search, filters, pagination, exports, reports | NOT_STARTED | NOT_TESTED | Not yet inspected |
| QA-01 | P1 | Automated test suite | IN_PROGRESS | PARTIALLY_VERIFIED | `npm test`: 29 tests |
| QA-02 | P1 | CI pipeline (typecheck, tests, build) | NOT_STARTED | NOT_TESTED | No `.github/workflows` |
| QA-03 | P1 | Test database harness for integration tests | NOT_STARTED | NOT_TESTED | |
| OPS-01 | P1 | Migration process documented and safe to run | IN_PROGRESS | NOT_TESTED | Migrations 0001-0007 exist; snapshots only for 0000-0001 |
| OPS-02 | P1 | Backup, recovery, deployment and rollback documentation | NOT_STARTED | NOT_TESTED | |
