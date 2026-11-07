# Governance, approvals and multi-company: gap matrix (Phase 1)

Grounded in the repository on 2026-10-19 (branch `snapshot/business-os-2026-10-19`). Status words: **Verified** (exercised by an automated test), **Partial** (exists, with the gaps listed), **Missing**, **Broken**. "Browser" means the screen was exercised in the real-browser smoke test.

## Identity, companies, membership

| Requirement | Status | Evidence and gaps |
|---|---|---|
| One login, one personal finance account per person | Verified | users, personal_* tables, personal-finance API with isolation tests (`entity/isolation.int.test.ts`, personal finance in `finance/tenancy.int.test.ts`). |
| A person in several companies; company switcher | Partial | `GET /api/entities` lists every company the user belongs to and the dashboard lists them (Browser). Switching between two companies has not been exercised end to end. |
| Company creation with name, currency, country, tax id, owners | Partial | `POST /api/entities` (`server/entity/routes.ts`). No time zone, legal-structure rules or governance settings captured at creation. |
| Separate finances per company | Verified | company finance routes are workspace-scoped; cross-company tests exist. |
| Platform administration separate from company ownership | Partial | Step 1 done: a platform role on the person (platform_admin / platform_support), set only by the server command `npm run platform:grant`, useless without two-step sign-in, with its own append-only hash-chained audit trail (`/api/platform/*`). Existing support access accepts it. Still to build: the registry of companies and people, company approval, suspend/reactivate, user resets. |

## Invitations

| Requirement | Status | Evidence and gaps |
|---|---|---|
| Create + accept a partner invitation (token hashed, single use, expiry) | Verified | `POST /:id/invitations`, `POST /invitations/:token/accept`; email must match the signed-in user. |
| Statuses: pending, accepted, declined, expired, revoked, resent, draft | **Partial/Missing** | Only pending/accepted exist for entity (partner) invitations. **No decline, revoke, resend or list endpoint.** (The separate staff/client `workspace_invitations` flow has revoke and expiry.) |
| Invitee reviews proposed role and ownership terms before accepting | Partial | The preview endpoint serves workspace invitations; partner invitations carry the terms but no review/decline step. |
| Duplicate invitation or membership prevented | Partial | token unique; no unique key on (company, email, pending). |
| Ownership proposed at invitation time validated against 100% | **Missing** | Each invitation's percentage is validated 0-100 individually; the sum across members is never checked, and acceptance writes the ownership directly with no governance approval. |

## Ownership and governance

| Requirement | Status | Evidence and gaps |
|---|---|---|
| Ownership separate from roles | Partial | `entity_ownerships` is separate from memberships/RBAC. |
| Effective-dated ownership history | **Missing** | `entity_ownerships` is one current row; `ownership_history` table exists but is not written by acceptance. |
| Ownership change requires approvals | **Missing/Broken** | `POST /ownership/change-requests` creates a pending request (validates a 100% total) but **nothing can approve, reject or apply it.** A pending request is a dead end. |
| Configurable governance settings and policy versions | **Missing** | No governance policy table; the only configurable rules are loan eligibility and project/commission settings. |
| Separation of duties | Partial | Verified for loans (requester cannot approve own), project tasks/deliverables, time, commissions. No company-wide configurable rule. |
| Owner cannot bypass an enforced multi-party rule | **Missing** | Owner role has every permission; there is no multi-party rule to bypass yet. |

## Approvals (the central gap)

| Requirement | Status | Evidence and gaps |
|---|---|---|
| One reusable approval engine | **Missing** | Approvals are separate one-off implementations: loan applications (single approver), agreement approvals (table, no endpoints), ownership change (no approve path), quotes, commissions, time, deliverables. |
| Policies: single, two distinct, majority, unanimous, by role, by amount, sequential | **Missing** | |
| Deadlines, reminders, escalation | **Missing** | Background scheduler now exists (`server/jobs`) and can host it. |
| Absence and delegation, backup approvers | **Missing** | |
| Silence never counted as consent | n/a | Will be enforced by the engine; no timeout ever records a vote. |
| Approval separate from execution | Partial | Loans keep approval and disbursement as separate steps (Verified). Not generalised. |

## Loans and personal liabilities

| Requirement | Status | Evidence and gaps |
|---|---|---|
| Request, eligibility, approve, disburse, repay | Verified | `loans.int.test.ts`; row locks, no double disbursement, exact cents, concurrency tests. |
| Company receivable linked to the borrower's personal liability | Verified | `company_loans.personal_liability_id` / `personal_liabilities.linked_company_loan_id`; ledger reconciles. |
| Installment schedule, interest, amendments, grace, early repayment | **Missing** | Instalment is principal/term; interest stored but never applied; no schedule table; no restructuring (FIN-09). |
| Approval through a configurable multi-party policy | **Missing** | A single decision by one approver with `allowAdminOverride`. |
| Borrower's dashboard shows lender, next instalment, history | Partial | liability appears; no schedule so no "next instalment". |

## Charity and recurring allocations

| Requirement | Status | Evidence and gaps |
|---|---|---|
| Charity requests, budgets, recurring mandates | **Missing** | Nothing exists. Needs the approval engine and the finance ledger. |

## Finance

| Requirement | Status | Evidence and gaps |
|---|---|---|
| Accounts, ledger, income, expenses, invoices, reconciliation read-only | Verified/Partial | See FIN-01..07. |
| Double-entry chart of accounts and journals | **Missing** | The ledger is a single-entry account ledger with a reconciliation invariant; no chart of accounts. |
| Budgets, cost centres, payment requests, expense approval | **Missing** | FIN-08. |
| Partner capital contributions / distributions with approval | Partial | Demo UI and a `ledger event` model; no governed workflow. |
| Currency-safe (never add different currencies) | Verified | group overview and commissions keep currencies apart. |

## Audit

| Requirement | Status | Evidence and gaps |
|---|---|---|
| Structured audit events for many actions, redacted | Verified | `server/audit/auditLog.ts`, `audit.int.test.ts`; no edit/delete API. |
| Append-only enforced in the database | **Missing** | Only the absence of an API. Anyone with database access, or a future bug, can alter history. |
| Tamper-evident chain | **Missing** | |
| Actor role, correlation id, reason, source (human/automation/admin) | **Missing** | Columns absent; a before/after pair exists. |
| Failed authorization attempts and exceptional access recorded | **Missing** | |
| Audit screen with filters and export | Partial | `GET /api/workspace/audit-logs` filters by action/entity/date; the screen in the owner UI (`WealthAuditLogModal`) is demo data. |

## Notifications, dashboards, security, automation

| Requirement | Status | Evidence and gaps |
|---|---|---|
| In-app notification centre; email via queue | Verified (API) / Browser | `/api/comms/notifications`, job queue and SMTP adapter. No per-user preferences. |
| Company overview from authoritative data | Partial | Group command centre and finance reports are real; the main owner dashboard still has sample wealth cards (FND-09). |
| Tenant isolation, IDOR, validation, redaction | Verified | extensive cross-tenant tests. |
| Idempotency keys on financial requests | Partial | unique keys on commissions, webhooks, jobs; loan/payment posting uses row locks, but there is no client idempotency-key header. |
| Rate limiting, CSRF review | **Missing** | SEC-06. |
| Durable retryable jobs | Verified | `server/jobs`. |

## Priority order (what to build, and why)

1. **Audit hardening** (small, protects everything built after it): database-level immutability, hash chain, actor role / correlation / source / reason, verification endpoint.
2. **Approval engine** (the foundation every later item needs): versioned policies, requests, decisions, quorum/unanimous/sequential, deadlines, escalation, absence and delegation, execution kept separate, audit + notifications.
3. **Invitation lifecycle and ownership governance**: decline/revoke/resend/list, 100% validation, ownership changes that go through the engine and are effective-dated.
4. **Charity requests and recurring mandates** on the engine.
5. **Loans on the engine**, instalment schedules and restructuring.
6. Payment requests, budgets, partner distributions; double-entry; platform support access.

## Status update (after this session)

- Priority 1 **done**: audit immutability triggers, hash chain, actor role/correlation/source/reason, verify endpoint, real audit screen, tests (`auditChain.int.test.ts`). A browser run found and fixed a hashing defect (undefined/date values in payloads) that unit tests missed.
- Priority 2 **done for the core**: approval engine, routes, delegation/absence, deadline scanner, execution separation, UI tab, 25 integration tests and browser checks. See `docs/APPROVALS.md` for the honest list of what is not built.
- Priority 3 **done for the core**: invitation lifecycle (create, list, resend, revoke, decline, accept with membership only, expiry, email job), exact 100% ownership validation, approval-gated and effective-dated ownership changes with history and audit, UI tab, 14 integration tests and 6 browser checks. See `docs/PARTNERS_OWNERSHIP.md`.
- Priority 4 **done for the core**: charity requests and bounded recurring mandates on the engine; ledger payment recorded once, never overdrawn; pause/resume/cancel; UI tab; 12 integration tests and 5 browser checks. See `docs/CHARITY.md`. No real money moves.
- Priority 5 **done for the core**: loan applications decided by the engine (opt-in by policy), disbursement kept separate and finance-controlled, installment schedules, idempotent repayments allocated to installments, approved restructuring with superseded history, overdue notices, UI tab; 17 integration tests. See `docs/LOANS.md`.
- Priority 6 (payment requests, budgets, distributions, double-entry, platform support access): not started.

- Priority 6 **done for the core**: payment requests and budgets (per currency, reservation, over-budget reasons, approved limit changes), partner distributions (exact cent split, frozen shares), double-entry ledger enforced by database triggers (with reversal, trial balance, per-currency report, reconciliation), platform support access (company-approved, time-limited, logged), per-request track record, and currency made a setting everywhere (policies, loans, accounts, budgets, reports). See `docs/FINANCE_GOVERNANCE.md`. Honest limits listed there: no exchange rates, other flows not yet journaled, no manual journals.

## Addendum: denial logging, manual journals, watchers (2026-10-20)
| Item | Status | Evidence |
|---|---|---|
| Refused requests recorded (members in their company audit trail, outsiders in a platform table) | Verified | `server/security/denials.ts`, `denials.int.test.ts` |
| Platform-only reader for outsider denials and probing patterns | Verified | `GET /api/support-access/security-events`, `support.int.test.ts` |
| Manual journal entries only through approval (`journal_entry`), posted once, lines shown to approvers | Verified | `server/ledger/manual.ts`, `manualJournal.int.test.ts`, approval record |
| Scheduled watchers: repeated denials, probing, ledger drift | Verified | `server/security/watch.ts`, `watch.int.test.ts` |
