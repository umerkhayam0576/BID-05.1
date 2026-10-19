# Approvals and audit

One approval engine serves every kind of request (payment, charity, loan, ownership change, partner distribution, budget change, hiring, expense, policy exception, other). Code: `server/approvals/` (engine, routes, `approvals.int.test.ts`). Screen: company workspace > **Approvals & Audit**.

## How a decision is made

- **Policies** (`app_approval_policies`) say who may approve and how many must. Modes: `single`, `n_of_m`, `majority`, `unanimous`, `sequential` (ordered stages). They can be limited by amount range and category. A policy is never edited: saving the same name creates a new version and supersedes the old one.
- **No policy, no request.** If nothing covers a request it is refused; nothing goes through unapproved.
- **A request keeps a snapshot** of the policy version and the eligible approvers at submission. A later policy change does not alter requests already in flight.
- **Separation of duties.** The requester and the beneficiary cannot approve unless the policy explicitly allows it. If that leaves too few people to ever reach the required count, the request is refused at submission with a clear reason. The owner has no bypass: an owner is one vote like anyone else.
- **One vote per person**, enforced by unique constraints and row locks, so racing or repeated clicks count once. A person who loses the role that made them eligible can no longer vote.
- **Delegation.** A delegate must accept, acts only inside the dates and scope (request types, maximum amount), and always acts under their own identity (recorded as "X as delegate for Y"). A person who holds a vote and a delegation still gets one vote.
- **Absence** never lowers the number of approvals needed. It only changes who is reminded.

## Deadlines never count as consent

`processDeadlines` (run each minute by the scheduler) does: reminders before the deadline, one escalation (backups become eligible, deadline extended once), then expiry. Expiry means *not approved and nothing executed*. The only exception is a **low-risk, explicitly pre-authorised** policy (`timeoutBehavior = continue`), which continues after the deadline if a minimum number of real approvals exist; the request is marked `policy_continuation`, never as a vote. The database refuses any other policy that tries to continue.

## Approval is not execution

An approved request has `executionState`. A registered executor (`registerExecutor(type, fn)`) runs through the `approval_execute` job, once: the claim step is atomic, a completed request is never run again, a failure is recorded and retried, and a governance manager can retry it. The database refuses an execution state on a request that is not approved. Request types with no executor yet record `not_applicable`; later phases (loans, charity, ownership) register executors.

## Audit trail

- Append-only in the database (UPDATE, DELETE and TRUNCATE are refused by triggers).
- Hash-chained per company: each event stores its sequence, the previous hash and its own hash. `GET /api/workspace/audit-logs/verify` (and the "Verify integrity" button) recomputes the chain and reports the first altered or missing event. Events written before the chain existed are reported as not covered, never as trusted.
- Each event records actor, role, source (`human` / `automation` / `admin`), a reason and a correlation id (the approval request id for approval events), so a request's full history is one query.
- Honest limit: a database administrator can still disable the triggers and rewrite the whole chain. The chain makes that detectable only if a recent hash has been kept somewhere else (external anchoring is not built).

## Not built yet

Policy edit UI for sequential stages and named people, request attachments, per-user notification preferences, external hash anchoring, failed-authorization events in the audit log, executors for loans/charity/ownership/payments (see `docs/GOVERNANCE_GAP_MATRIX.md`, priorities 3 to 6).
