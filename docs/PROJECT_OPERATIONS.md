# Project operations: start rules, assignment, time and deadlines

Code: `server/projects/operations.ts` (start rule, activation, skills, recommendations, assignment, queue, deadlines, workload), `server/projects/deadline.ts` (calendar maths), `server/time/routes.ts` (time clock). UI: `src/components/projects/OwnerProjectOps.tsx` (company workspace > Project Operations) and `LiveTimeClock.tsx` (employee portal > Projects). Tests: `deadline.test.ts` (10), `operations.int.test.ts` (20), `time.int.test.ts` (12), all on real PostgreSQL.

## Start rule

Configured per company (`PUT /api/projects/settings`, permission `projects.override`). **Default is `none`**: nothing is gated until a company chooses.

| Rule | Satisfied when |
|---|---|
| none | always |
| deposit | money *collected* on invoices linked to the project >= budget x deposit % (exact cents) |
| full_payment | collected >= budget |
| purchase_order | a PO reference was recorded on the project |
| credit_terms | finance (`finance.manage`) recorded an approval with a note |

- Only recorded payments count; an issued but unpaid invoice does not, and money on other projects does not. Only payments in the project's own currency count (currencies are never added together).
- A project with no budget cannot be checked for deposit/full payment, so it is blocked, not waved through.
- A manager with `projects.override` can start a project that does not meet the rule, with a mandatory reason. The shortfall and reason are stored in `app_project_events` and the audit log.
- `PATCH /projects/:id {status:'active'}` is refused: starting goes through `POST /projects/:id/activate`, so the rule cannot be bypassed.
- Manual invoices (`POST /company/invoices`) accept an optional `projectId`, which is how a deposit invoice is tied to a project.

## Assignment

- **Skills and capacity** are stored on the employee record (`metadata.skills`, `metadata.weeklyCapacityHours`, default 40), set by project managers.
- **Recommendation** (`GET /:id/assignment-recommendations`) ranks active employees with linked accounts from live data: skills matched / required (50%), free capacity (50%; open task hours against weekly capacity, unestimated tasks count as 4h). Each candidate lists reasons and blockers. Blockers: none of the required skills, approved leave today, at or over capacity, already on the project. Owners/admins without an employee record, and clients, are never candidates.
- **Automatic** (`/auto-assign`) assigns the top eligible people. With nobody eligible it records a `queued` event, notifies the project's managers and returns the reasons.
- **Manual** (`/assign`): a manager may assign anyone, but choosing someone the rules reject needs an override reason, which is stored with the score and reasons shown at the time.
- **Queue** (`GET /assignment-queue`): active projects with nobody assigned. Activating an unstaffed project alerts its managers.
- Score weights are fixed in code (not yet configurable per company).

## Time clock

- A timer is one database row. Elapsed time = saved seconds + (now - last resume) on the server; the browser only displays it and re-syncs every 30 s and on tab focus. Refreshing, signing out/in or using another device shows the true value.
- At most one running-or-paused timer per person (partial unique index), so timers cannot overlap; simultaneous starts yield one winner. Pause/resume repeats are harmless; a stop with the entry id is idempotent.
- Tracking needs staff access to an **active** project (managers with `projects.manage` may track on any active project).
- Lifecycle: open -> submitted (employee) -> approved or rejected (a manager who is not the owner). Managers can correct submitted/returned time with a reason; the original value is kept (`original_seconds`). Approved time is final. Billable defaults to false and nothing here touches payroll or invoicing.
- A forgotten running timer keeps counting until stopped (stop clamps one entry to 24h); a manager corrects it. There is no automatic stop yet.

## Deadlines

Per company: time zone, working days (default Mon-Fri) and holidays. A due date means end of that day in the company time zone. States: none, on_track, due_soon (<= 2 working days), due_today (with hours left), overdue (calendar and working days), awaiting_client (a deliverable is with the client; not counted as lateness), closed. Staff see the full status; clients see only `state`, `dueDate` and wording for their own projects.
Not modelled: business hours within a day, SLAs, per-project time zones.

## Workload (`GET /projects/workload`, `projects.manage`)

Counts (active, due today, due in 7 days, overdue, in internal review, awaiting client, on hold, completed this month), overdue list, per-person committed vs capacity hours with any running timer, and estimated vs tracked vs approved hours per open project. Each figure's definition is returned with the data and shown on the screen.
