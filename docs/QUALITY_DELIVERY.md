# Quality review and delivery

Code: `server/quality/gates.ts` (rules and records), `server/quality/routes.ts` (API), hooks in `server/projects/routes.ts`, scan in `server/jobs/scanners.ts`, client email job `client_notify` in `server/jobs/handlers.ts`. UI: `DeliverableQuality.tsx` (staff), `ClientProjectsPortal.tsx` (client history), `OwnerProjectOps.tsx` (policy and standards). Tests: `server/quality/quality.int.test.ts` (22) and the browser smoke test.

## The flow

draft -> **internal review** (independent reviewer) -> **approved** -> **delivered to the client** -> client **accepts** or **requests a revision** -> archived. (The status flow already existed; this adds the controls around it.)

| Step | Who | Rules |
|---|---|---|
| Review checklist | the assigned reviewer, never the person responsible | Start from a company **review standard** or type a quick list. The items are copied into the review, so editing the standard never changes a review in progress. Required items cannot be N/A; a failed item needs a note. Completing the checklist passes or fails it; each failed item is logged as a defect automatically (once). |
| Defects | reviewer or a project manager log them | Found against a version. The responsible person marks one fixed **only in a newer version** (a fix with no new file is refused). The reviewer verifies it or sends it back with a reason. A manager can **waive** one with a mandatory reason. |
| Send for review again | responsible person | Refused while any defect is still open. |
| Approve | reviewer | Refused while any defect is open or fixed-but-unchecked. If the company turned on **require a passed checklist**, also refused unless this version has a passed checklist. |
| Deliver to the client | project manager | Records a delivery (version, who, when), sends the in-app notice, and queues the client email (if the company allows it). |
| Accept / request revision | the client's own account only | Recorded as its own step. A revision request starts the next version; a re-delivery is a new delivery. |

## The delivery timeline

Each fact is stored separately with its own time (`app_deliveries`, `app_delivery_events`):
file uploaded, internal review passed (when and by whom), delivered to the client, client emailed, client opened it (first time the person opens the project while the delivery waits), client downloaded the file, client accepted, client asked for a revision, closed.
An email being sent does not mean it was seen, and seeing it does not mean acceptance; the screen says so. "Emailed" is recorded only after the mail server accepted the message, and shows waiting / sent / failed honestly.
**Clients see only their own side**: delivered to you, you opened it, you downloaded it, your response. They never see checklists, defects, reviewers or email states.

## Client email

Sent through the job queue (`client_notify`), one job per contact, only to active client members who still have access to the project. Contents: company, project name and number, deliverable and version, delivery date and time (UTC), status "waiting for your review", and the publisher's name. It points to the signed-in portal (`APP_URL`). **It never contains a file, a permanent file link or a password.** If email is not set up it waits as a blocked job and nothing is lost; a mail failure never undoes the delivery. A company can switch client delivery emails off (the in-app notice always remains).

## Acceptance period

Setting "tell managers when a client has not responded after N days" (off by default). After N days a delivery that is still waiting alerts the project's managers once (in-app and email). Optionally "also remind the client" (off by default; in-app plus email, once per delivery). **Nothing is ever accepted automatically**; acceptance stays the client's decision.

## Permissions

Review standards and the policy settings need `projects.override`. Reviewing and verifying: the assigned independent reviewer. Waiving, handing to the client: project managers. Everything is also scoped to the company and, for clients, to projects they were given.

## Not built

Multi-file delivery packages (a version is one file); transferring the delivery to the client's own cloud drive (needs per-provider OAuth and verification, so it is marked blocked, not faked); per-service review templates beyond the checklist; SLA clocks; satisfaction surveys; automatic "closed" after acceptance (closing a deliverable is archiving it, and closing the project follows the existing completion rule).
