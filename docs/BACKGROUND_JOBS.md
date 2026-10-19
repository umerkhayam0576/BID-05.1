# Background jobs, scheduler and email

Code: `server/jobs/` (`queue.ts`, `handlers.ts`, `scanners.ts`, `scheduler.ts`, `email.ts`, `routes.ts`). UI: company workspace > **System Health** (`SystemHealthPanel.tsx`). Tests: `jobs.int.test.ts` (23, real PostgreSQL and a real SMTP server on localhost), `scheduler.test.ts` (3).

## What runs

The scheduler starts with the server (not in tests; off with `SCHEDULER_ENABLED=false`). It is safe to run on several servers at once.

| Loop | Every | Does |
|---|---|---|
| Scan | 60 s | Looks for things needing attention and queues notification jobs. Takes a database lock so only one server scans at a time. |
| Worker | 10 s | Runs queued jobs, 25 at a time, until none are due. |

| Scan | Notifies | Rule |
|---|---|---|
| Follow-ups | the lead owner (in-app + email) | follow-up time has passed, within the last 7 days, lead not won/lost/merged. Rescheduling a follow-up earns a new reminder. |
| Follow-up escalation | everyone holding `sales.leads.assign` except the owner (in-app) | the follow-up is more than 24 h overdue |
| Quotations | the lead owner (in-app + email) | sent 3+ days ago (within 14 days), still not answered |
| Deadlines | project team (in-app; email on the due day) | `due_soon` (<= 2 working days) or due today, once per day, in the company's calendar/time zone |
| Overdue projects | the project's managers (in-app + email), once | past due and not waiting on the client; finished projects ignored |
| Forgotten timers | the person (in-app) | a running timer older than 12 h; once per timer. It is not stopped for them. |

**Clients are never notified by these scans**: the company has not defined a client-notification policy. A new company's first scan only looks back a limited window (7 or 14 days), so switching the scheduler on does not flood anyone with old items.

## Guarantees

- **No duplicates.** Every job has a unique dedupe key (for example `followup:<lead>:<time>`). Re-running a scan, two servers scanning, or retrying a job cannot notify or email twice.
- **Exactly one worker per job.** Jobs are claimed with `FOR UPDATE SKIP LOCKED`. Tested with five workers draining 30 jobs: each ran once.
- **Retries.** A failed attempt is retried after 30 s, 60 s, 2 min... (max 1 h), up to 5 attempts, then `dead`. Error text is stored without anything that looks like a password, token or Authorization header.
- **Crash recovery.** A job left "running" for 10 minutes by a crashed process is put back.
- **Blocked, not retried.** A job that needs a person to fix configuration (no email server, recipient has no email address) becomes `blocked`, waits, and is listed in System Health. Re-queue it after fixing.
- **Notifications never depend on email.** The in-app notification is written first; the email is a separate job.
- **Recipients are checked when the job runs.** Only active internal members of the job's own company receive anything.

## Email

SMTP, configured in the server environment: `SMTP_HOST`, `SMTP_FROM` (required), `SMTP_PORT` (587), `SMTP_SECURE` (`true` for port 465), `SMTP_USER`/`SMTP_PASS`. TLS is required unless `SMTP_ALLOW_INSECURE=true` (local testing only).
"Configured" is not "working": System Health shows **verified** only after **Send me a test email** succeeded. Recipients and subjects are validated against header injection. Credentials are never returned by any API.
Email is global to the server in this version (one sender for all companies); per-company senders, branded templates, delivery receipts/message ids and per-user notification preferences are not built.
**Verified against:** the SMTP protocol on a local test server. **Not verified against:** any real provider (Gmail, SES, SendGrid SMTP, ...) because no credentials were available.

## System Health (`GET /api/system/status`)

For people with `integrations.manage` or `security.audit`: whether scans ran in the last 3 minutes (otherwise it says plainly that reminders are not being processed), each scan's last result/error, email state, job counts, and failing/blocked/dead/stuck jobs with their errors. Managers can retry a job, re-queue all blocked jobs, and send a test email. All of it is scoped to the company.

## Known limits

- No quiet hours or digest; a person with many due items gets one notification each.
- No per-user notification preferences or unsubscribe yet.
- Push/SMS/browser notifications are not built (in-app and email only).
- Deadline warnings use whole days; there is no hour-level warning.
- The scheduler is in-process: if the server is down nothing runs, and a restart resumes where the queue left off. A separate worker process is a deployment choice for later.

## Client invitation emails

Kind `invitation_email` (see `server/clients/routes.ts`). The one-time link is AES-GCM encrypted in the job payload (needs `INTEGRATION_ENCRYPTION_KEY`) and erased as soon as the mail is sent; a withdrawn, replaced, used or expired invitation is never emailed and its stored link is erased. Needs `APP_URL` to build the link; without email or `APP_URL` the job waits as blocked. Without the encryption key nothing is queued and the staff member is shown the link to share themselves.
