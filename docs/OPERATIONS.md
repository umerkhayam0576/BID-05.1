# Operations: database, backups, deployment

Status of each procedure is stated honestly: **verified** means it was run and checked, **documented only** means the steps are written but have not been executed in this project.

## 1. Database setup

| Situation | Command | Status |
|---|---|---|
| Brand-new empty database | `npm run db:init` | **verified** in an automated test (builds the same tables, columns, constraints and indexes as the code; refuses to run on a database that already has tables) |
| Existing database, after the schema changed | `npm run db:push` | used by the project; review the proposed changes before accepting them |
| Regenerate the fresh-install script after changing `server/db/app-schema.ts` | `npm run db:export` | **verified** (a test fails if `database/schema.sql` is out of date) |

`drizzle/*.sql` is the project's older migration history. It covers only 20 of the 73 tables and cannot build a database from scratch, so it is **not used** for new installs. Leave the files in place; do not delete them.

`db:init` and `db:push` read `DATABASE_URL` from `.env`. Check the value before running anything, because both commands change the database it points to.

CHECK constraints for HR and payroll (positive amounts, valid statuses, ordered dates, currency format) are now part of the schema, so a fresh install and the automated tests enforce them. If `db:push` on an existing database reports a violation, fix the offending rows first.
For an existing install upgrading project deliverables, take a backup and apply `database/deliverable_file_storage_upgrade.sql` to add the file metadata and backfill the client-visible/accepted revision pointers. This script is additive and can also be run after a schema push; it does not truncate any table.
For an existing install upgrading the sales quotation workflow, take a backup and apply `database/sales_quotes_upgrade.sql` (or review the proposed changes from `npm run db:push`). This adds quote and line-item tables plus the `sales.quotes.approve` permission for existing Owner and Admin roles. The default Manager membership maps to Admin permissions; custom Manager roles need this permission granted in workspace role settings.
Client quote acceptance requires an active workspace invitation/account with role `client` whose sign-in email matches the email on the quotation. Project conversion is blocked until that client account is active, then grants it access to the generated project.
For existing installs that use invoices from accepted deliverables, take a backup and apply `database/invoice_deliverable_upgrade.sql` (or review `npm run db:push`). It adds a nullable source-deliverable ID and a unique workspace/deliverable constraint; it does not backfill or alter existing invoices. The manual invoice flow requires an accepted deliverable on a project with an active client. Staff enter the invoice amount; the project quote currency is enforced when available, and tax is zero. The upgrade has not been applied in this environment.

## 2. Backups and recovery

What is **verified** here and what is **documented only** is marked on every step. `pg_dump` and `pg_restore` are not installed on the development machine, so the dump and restore commands themselves have **not** been run in this project. The check that proves a restore worked, `npm run db:verify`, is built and automatically tested.

### What a complete backup contains

| Item | Where it lives | Covered by `pg_dump`? | Why it matters |
|---|---|---|---|
| The database | PostgreSQL (`DATABASE_URL`) | yes | Everything: companies, people, money, ledger, audit trail, jobs |
| Stored files | the folder in `FILE_STORAGE_ROOT` (deliverables and expense receipts) | **no** | The database holds only references to these files. A database restored without them has records that point at nothing |
| Profile photos | the `uploads/` folder in the app directory | **no** | Served publicly; small, but part of the system |
| Secrets | `.env` or your secret manager: `AUTH_SECRET`, `INTEGRATION_ENCRYPTION_KEY`, `STRIPE_*`, `SMTP_*` | no | Keep them **out** of the database backup, in a separate protected place. Losing `INTEGRATION_ENCRYPTION_KEY` makes stored integration secrets (for example telephony signing keys) permanently unreadable |
| The deployed version | git tag or commit of the build | no | You need the code that matches the data |

### Taking a backup (documented only)

Order matters: **dump the database first, then copy the files.** Files are only ever added (each has a unique name), so a file copied slightly after the dump is a harmless extra, whereas a database row that points to a file the copy missed is the failure you must avoid.

    pg_dump --format=custom --no-owner --file=bidexact-YYYYMMDD-HHMM.dump "$DATABASE_URL"
    # then, immediately afterwards:
    rsync -a "$FILE_STORAGE_ROOT"/ backup-host:/backups/bidexact-files/YYYYMMDD-HHMM/     # or your platform's snapshot of the volume

On Windows, quote the connection string and use `robocopy` or a volume snapshot for the files.

Minimum practice:
1. A backup **at least daily**, kept at least 14 days, on a different machine or storage account from the database. With a daily backup you can lose up to 24 hours of work; if that is too much, ask your PostgreSQL host about continuous archiving (point-in-time recovery). That is a decision for the business, not something the software settles.
2. Encrypt backups at rest and in transit; they contain every company's data.
3. **Test a restore monthly** (below) and record the date and result in `IMPLEMENTATION_LOG.md`.
4. Back up the secrets separately and test that you can get them.

### Restoring (documented only, except step 4)

Never restore over a live database. Restore into a new, empty one, check it, then switch the application to it.

1. Create an empty database and restore into it:

        createdb bidexact_restore
        pg_restore --no-owner --dbname=bidexact_restore bidexact-YYYYMMDD-HHMM.dump

   A `pg_dump` includes the audit-log and ledger protections (triggers). Do **not** also run `npm run db:init` on it; that refuses a database that already has tables.
2. Restore the file folder to the location `FILE_STORAGE_ROOT` will point to, from a copy taken **at or after** the time of the dump.
3. Point a copy of the configuration at the restored database (`DATABASE_URL`) and the restored files (`FILE_STORAGE_ROOT`).
4. **Verify it (verified by automated tests):**

        npm run db:verify                   # everything, including the files
        npm run db:verify -- --no-files     # database only, when the files are not back yet

   It reads and never changes anything, prints PASS / WARN / FAIL for each check and exits with code 1 if anything failed. It checks that every table exists; that the audit log and ledger still refuse edits; that every ledger entry balances and has lines; that every company's audit chain is intact; that every paid payroll run, disbursed salary advance and reimbursed expense claim has its ledger entry; and that every stored file is present. A WARN is something to read (for example, audit events from before the chain existed). **A FAIL means do not put this database into use.**
5. Start the application against it, sign in, open a company, and look at System Health: the scheduler should be running and nothing should be failing.
6. Only then switch real traffic over.
7. If the verification reports missing files, the file copy is older than the database dump; restore the files from a copy taken at or after the dump. If no matching pair exists, escalate before using it.

### Restore drill log

Keep one line per drill in `IMPLEMENTATION_LOG.md`: date, which backup, how long the restore took, the `db:verify` result, who did it. **A backup that has never been restored is unproven.**

## 3. Environment

Required in production: `DATABASE_URL`, `AUTH_SECRET` (32+ random characters), `ALLOWED_ORIGINS`. Keep `ALLOW_DEV_HEADER_AUTH` unset or `false` (it is ignored in production anyway). In production the server refuses to start without a database.

### Private deliverable files

The initial storage adapter writes company-retained files to a private filesystem directory. It does not serve this directory as static content. In production, set `FILE_STORAGE_ROOT` to a durable, private volume shared by all application instances; production startup rejects an unset path, and the application refuses paths inside its public `uploads` or `dist` directories. Back up this volume separately from PostgreSQL and restrict OS access to the service account. Never point it at a client-owned drive.

Optional controls:

| Variable | Default | Meaning |
|---|---:|---|
| `DELIVERABLE_MAX_FILE_BYTES` | 536870912 (512 MiB) | Maximum size of one upload |
| `DELIVERABLE_WORKSPACE_QUOTA_BYTES` | 5368709120 (5 GiB) | Per-workspace retained-file quota |
| `DELIVERABLE_ALLOWED_EXTENSIONS` | Built-in engineering/business allowlist | Comma-separated extensions including the leading dot, e.g. `.pdf,.dwg,.ifc` |

The API streams uploads to disk, computes SHA-256, rejects zero-byte, disallowed-extension and over-limit files, and serves downloads only after checking project access. Client downloads are limited to the exact version currently handed over. There is no virus-scanning integration, resumable upload protocol, external-drive OAuth, R2 adapter, automated orphan reconciliation, or storage-volume backup verification yet. The extension allowlist is not malware detection; do not treat it as such.

Cloudflare R2 pricing was checked on 2026-10-19 against [Cloudflare's pricing page](https://developers.cloudflare.com/r2/pricing/): Standard storage is listed at $0.015/GB-month, with a monthly free tier of 10 GB-month, 1 million Class A requests and 10 million Class B requests; egress is listed as free. Charges apply beyond included usage, and free usage is not guaranteed forever. No cloud provider is configured or paid service introduced by this increment. Before selecting a production bucket, choose an approved data-residency location and retention policy, then verify current provider terms and estimate expected storage and request volume.

## 4. Continuous integration

`.github/workflows/ci.yml` runs type check, unit tests, integration tests (on a disposable PostgreSQL) and the build on every push. It has not yet run on GitHub.

## 5. Health check

`GET /api/health` returns `{ ok: true }` when the server is up and does not test the database. `GET /api/health/ready` also tests the database and answers 503 when it cannot be reached; use that one to decide whether a server should receive traffic. See section 6.

## Scheduler and email (added 2026-10-19)

The server runs a background scheduler (reminders, deadline warnings, job retries). It needs nothing but the database. Turn it off on a server with `SCHEDULER_ENABLED=false` (for example a second web node when you want exactly one worker).

Email is optional. Set `SMTP_HOST`, `SMTP_FROM` and, if your provider needs a login, `SMTP_USER` and `SMTP_PASS` (port 587 STARTTLS by default; `SMTP_SECURE=true` for port 465). Then open the company workspace > System Health and press **Send me a test email**. Email is reported "verified" only after that succeeds. Without SMTP, emails wait as blocked jobs and in-app notifications work as normal; after configuring, press **Send waiting messages**.

Watch System Health after deployment: "Background scheduler: running" should be green within a minute of start, and "Nothing is failing" under background jobs. Existing databases need the new tables: run `database/leads_telephony_upgrade.sql` (idempotent) after a backup.

## Virus scanning of uploads

Every uploaded file (deliverables, receipts, HR and legal documents, profile photos) is checked by ClamAV before it is kept. In production the server will not start without `CLAMAV_HOST` (set `VIRUS_SCAN=off` to accept the risk).

Run a daemon next to the app, reachable only from it (never from the internet):

```
docker run -d --name clamav --restart unless-stopped -p 127.0.0.1:3310:3310 clamav/clamav:stable
```

- Set `CLAMAV_HOST=127.0.0.1` (or the container's private name) and `CLAMAV_PORT=3310`.
- Raise `StreamMaxLength` in clamd.conf to at least `DELIVERABLE_MAX_FILE_BYTES`; larger files are otherwise refused as "could not be checked".
- Let it update its signatures (the image runs freshclam). Give it about 2 GB of memory.
- If the scanner is down, uploads are refused with a clear message rather than saved unchecked. Watch for that in monitoring.

## 6. Deployment and rollback

### Build and start

| Step | Command | Status |
|---|---|---|
| Install exactly what the lock file says | `npm ci` | standard |
| Build the web app and the server | `npm run build` (the web app goes to `dist/`, which is served to the public; the server and its source map go to `server-build/`, which is never served) | **verified** |
| Start in production | `NODE_ENV=production node server-build/server.cjs` (or `npm start`) | **verified** in a rehearsal: the built server started against a fresh disposable database, answered `/api/health/ready`, served the page with its security headers, refused signed-out API calls, and ignored the legacy `x-user-id` header |

The server serves the built web app itself. Put a reverse proxy in front for HTTPS. It must pass the `Host` header through and send `X-Forwarded-For`. Set `TRUST_PROXY=1` (the number of proxies in front of the server) so the sign-in rate limits and logs see each visitor's address instead of the proxy's; leave it unset when nothing sits in front. Set it correctly: with too large a number a visitor could forge their address, and with none every visitor shares one rate-limit bucket. This setting has not been tried behind a real proxy. Run **one** instance with the scheduler on (`SCHEDULER_ENABLED=true`); extra web instances should set `SCHEDULER_ENABLED=false`, and note that the rate limits are counted per instance.

### Health checks

| Endpoint | Meaning | Use it for |
|---|---|---|
| `GET /api/health` | the process is running | liveness: restart if it stops answering |
| `GET /api/health/ready` | the process is running **and the database answers** (503 otherwise) | readiness: hold traffic back and gate a deployment on it |

Both are public and reveal only up or down. **Verified** by automated tests.

### Changing the database as part of a release

1. **Take and verify a backup first.** Every schema change below assumes you can go back.
2. Apply changes with the matching script, then check:
   - existing install, newer release: `database/leads_telephony_upgrade.sql` (idempotent: it can be run twice) and, for older releases, the other `database/*_upgrade.sql` files named in section 1; or review `npm run db:push`;
   - brand-new install: `npm run db:init`.
3. Start the new build and wait for `/api/health/ready` to answer 200.
4. Run `npm run db:verify`.
5. Sign in, open System Health ("Background scheduler: running", "Nothing is failing"), and open one company.

The upgrade script is **tested** against a database built to look like an older release (`server/testing/upgradeScript.int.test.ts`); it has not been run against a copy of a real production database, so do that on a restored copy first.

### Rolling back

There are no "down" migrations. Choose by what changed:

| What went wrong | Roll back by | Data lost |
|---|---|---|
| The new **code** misbehaves, schema unchanged | redeploy the previous build (`dist/` from the previous tag) | none |
| The new code misbehaves **and the schema changed** | redeploy the previous build **first**. The upgrade scripts are written to be additive (new tables, new columns with defaults, wider allowed values), so the previous build should normally still run against the new schema. That is **not tested**: try it on a restored copy before relying on it, and leave the schema alone unless something is actually broken | none |
| Data was damaged (a bad import, a wrong bulk change) | restore the pre-release backup into a **new** database (section 2), run `npm run db:verify`, switch to it | everything entered since the backup. If the new database must be reconciled with what happened after, export those records from the old one before abandoning it |
| The database or disk is lost | restore the latest backup and files (section 2) | up to one backup interval |

Never roll back by editing rows by hand. The audit log and ledger refuse changes at the database level on purpose; correct a mistake with a reversing entry.

### Release checklist

1. Tests green: `npm run lint`, `npm test`, `npm run test:int`, `npm run test:browser`.
2. A verified backup exists from just before the release, and the previous build is kept.
3. `.env` has `DATABASE_URL`, `AUTH_SECRET` (32+ random characters), `ALLOWED_ORIGINS`, `APP_URL`, `FILE_STORAGE_ROOT` (a durable private volume, not inside `dist/` or `uploads/`) and `INTEGRATION_ENCRYPTION_KEY`; `ALLOW_DEV_HEADER_AUTH` is unset.
4. Database changes applied as above; `/api/health/ready` answers 200; `npm run db:verify` passes.
5. System Health is green; send the test email if email is used; confirm the payment provider's webhook still reaches `/api/stripe/webhook`.
6. Note the release (tag, date, who) in `IMPLEMENTATION_LOG.md`.

## Platform operators (who runs Refay Management itself)

A platform role belongs to a person, not to a company, and is never given from a screen or an API. After the person has registered, from the server:

```
npm run platform:grant -- you@example.com                      # platform_admin
npm run platform:grant -- you@example.com platform_support
npm run platform:revoke -- you@example.com
npm run platform:list
```

The role does nothing until that person has set up two-step sign-in (Profile, Security); this is required regardless of MFA_ENFORCEMENT. The last platform administrator cannot be removed. Every grant, revoke and refused attempt is written to an append-only, hash-chained trail (`app_platform_audit_logs`, read it at `GET /api/platform/audit-logs`, check it at `/audit-logs/verify`). On an existing database run `database/platform_upgrade.sql` and then `database/audit_immutability.sql` once.

### Approving new companies

By default a company that registers is **pending**. It can sign in and set itself up, but it cannot invite clients, send email or texts, or connect a bank until a platform administrator approves it (`GET /api/platform/companies?status=pending`, then `POST /api/platform/companies/:id/approve` or `/reject` with a reason). Emails and texts queued while it waited are held (shown as blocked) and sent after approval. The owner is told the decision in the app, and both the platform trail and the company trail record it. Switch to open registration with `PUT /api/platform/settings/registration-mode` {"mode":"open"} (or REGISTRATION_MODE=open before any setting is saved). Companies that existed before this feature stay active. On an existing database run the new part of `database/platform_upgrade.sql` (safe to repeat).

### The super admin portal

People with a platform role land in a separate **Platform console** after signing in (everyone else goes to the company portal as before; platform staff can switch with "My own companies" and back with the "Platform console" button). Sections: Overview (companies, people, usage, subscription revenue per currency, sign-ups, what companies invoiced and collected), Waiting for approval, Companies (list + one company in detail with its subscription), People, Plans & revenue, Audit trail (administrators only), Settings (registration mode). It shows counts and totals only, never anything from inside a company. Plans and subscriptions record what each company has agreed to pay Refay Management; no card is charged from here. A subscription keeps its own price, so changing a plan later never changes what existing companies pay. Set up with `database/platform_upgrade.sql` (also creates app_platform_plans and app_company_subscriptions).

### Suspending companies and helping people (platform administrators)

- **Suspend a company** (Companies, open one, Access): needs a reason, which the owner sees. Everyone in it is shut out of every company route at once (they can still sign in, and the company portal shows them why), and nothing is sent on its behalf; emails and texts queued meanwhile are held and sent after **Reactivate**. Nothing is deleted. A company that is only waiting or was rejected is not locked out of its own data, but cannot invite clients, send email or connect a bank.
- **People, Help**: *Sign out everywhere* (ends web and phone sign-ins), *Reset two-step sign-in* (for someone who lost their authenticator and recovery codes; reason required, so write how you checked it is really them; they sign in with their password and set it up again), *Suspend / Reactivate account*. These refuse platform accounts and your own: those are managed only with `npm run platform:grant|revoke`. Every action is written to the platform audit trail.
- A person with a forgotten password uses the normal "forgot password" email; the console never sets or shows passwords.

### What the owners are told

When a company is approved, rejected, suspended or reactivated, its owners get an in-app notice and an email. The email is queued as a platform email (no company attached), because a company's own email is held while it is waiting, rejected or suspended and a message about exactly that must still leave. It needs the normal mail settings (SMTP_HOST, SMTP_FROM, APP_URL); if mail is not set up the job waits and the in-app notice has still been delivered. The phone app also shows a company's status on the Today tab (taken from `GET /api/workspace/memberships`, which now carries `companyName`, `companyStatus` and `companyStatusReason`), and does not load a suspended company's screens.

### Platform activity, numbers by plan, who is in a company, password help

- **Activity** (platform console): a feed of what happens across companies: a company registered, a person joined (with their role), was hired, or left. Each staff member has their own unread count; leaving the screen marks it read. Names, companies and roles only: pay and other HR details never appear. A new company registration is also emailed to every platform administrator (queued as a platform email; needs the mail settings).
- **Overview** shows registered companies, **paying companies** (an active subscription with a real price; a free deal is not paying), what they pay per month per currency, a **Companies by plan** table (paying, on trial, overdue, cancelled, monthly total per plan) and the latest activity. A company's page lists the **people with an account in it** with their roles and when they joined.
- **Passwords can never be seen by anyone.** To help someone who forgot theirs, People, Help, *Send password reset link* emails them a link (valid one hour, replaces any earlier link). The link goes only to the person's own address and is never returned to the console, so it cannot be used to take over the account. It needs the mail settings; without them the console says so and changes nothing. Platform accounts and your own cannot be targeted.
- Upgrade: `database/platform_upgrade.sql` now also creates `app_platform_feed` and `app_platform_staff_state`.

### Quiet companies and the daily summary email

- **Last active / Quiet.** Every company shows when somebody in it last did something (a real person's action in its audit trail; the platform's own actions and automatic jobs do not count), or the day it registered if nobody has yet. A *live* company with nothing done for 30 days is **Quiet**: it appears under the "Quiet" filter on Companies, as a "Gone quiet" number on the Overview, and on its own page. Suspended or waiting companies are never called quiet.
- **Daily summary email.** Once a day, after 07:00 UTC (change with `PLATFORM_SUMMARY_HOUR_UTC`, 0 to 23), every platform administrator is emailed what happened in the last 24 hours (new companies, companies waiting for approval with the true totals and the first ten names, people joining, hired or leaving) and where things stand (paying companies and monthly revenue per currency, overdue subscriptions, quiet companies). It is only sent when there is something to report, once per administrator per day however often the scheduler runs, and queued as a platform email with no company attached. Turn it off or on under Settings in the platform console (administrators only, recorded in the audit trail). Needs the server's mail settings (SMTP_HOST, SMTP_FROM, APP_URL).

### If "Start setup" for two-step sign-in says it cannot be set up

Two-step sign-in stores each person's secret encrypted, which needs `INTEGRATION_ENCRYPTION_KEY` in the server's settings (`.env`). Without it the screen now says so (it used to say only "Internal server error"). Make a key once and keep it safe, since without it already-stored secrets cannot be read again (people would have to set two-step up afresh):

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Put the result after `INTEGRATION_ENCRYPTION_KEY=` in `.env`, restart the server, and use the same key on every server and in every backup of the settings.

### Looking at the console before two-step sign-in is finished (development only)

On a developer's own machine, `PLATFORM_ALLOW_NO_TWO_STEP=true` in `.env` lets a platform account open the console with just its password, so the screens can be looked at early. It is **ignored when NODE_ENV is "production" and in the automated tests**, so it cannot weaken a real server or hide a failing test. Remove the line (or set it to false) before going live, and the console again insists on an authenticator app.

## Monthly statements (a copy of the books outside the portal)

On the chosen day of each month (default the 1st, any day 1 to 28), every live company that has a ledger gets last month frozen as a **statement** and emailed to its owners and to up to five extra addresses it added (an accountant, a personal mailbox). The email text holds the totals per currency (cash at start and end, revenue, expenses, net result, money received and paid out by purpose such as payroll, expense claims, loan repayments and owner distributions, invoiced and still owed, and the emergency fund's additions, withdrawals and closing balance). A PDF (summary plus every ledger line, capped at 1,500 lines) and a CSV (every line) are attached. If the company set a PDF password, the PDF is encrypted and the plain CSV is not attached.

Each statement stores its figures and a SHA-256 fingerprint (also printed in the email, PDF and CSV), so a copy in a mailbox can be matched against the portal. Figures are frozen: sending again re-sends the same statement, and entries back-dated afterwards are not part of it. Companies waiting for approval or suspended are held until active. Owners manage it in Studio > Reports > Monthly statements (and on the phone under More > Monthly statements); downloads are audited.

Needs `SMTP_HOST` and `SMTP_FROM` (until then the emails wait and are sent once email is set up) and, only for the PDF password, `INTEGRATION_ENCRYPTION_KEY`. On an existing database run `database/monthly_statements_upgrade.sql` once (safe to repeat). API: `/api/statements` (list + settings, `PUT /settings`, `POST /send {period}`, `GET /:id`, `/:id/pdf`, `/:id/csv`).

### Personal monthly statements

The same saved, emailed record for a person's own money (Personal Wealth Hub). On the chosen day each month, every active person with a personal account gets last month frozen (figures + SHA-256) and emailed to their own address plus up to five extra addresses they added, with a PDF and CSV (or only a password-protected PDF if they set a password). Cash at the start and end, money in and out by category (moves between their own accounts are not counted), what their companies paid them or they put in, and what they own and owe. Accounts and flows are exact for the month; assets, property, debts and company stakes have no history, so they are as recorded on the day the statement is made. Only that person can see them (`/api/personal-finance/statements`: list + settings, `PUT /settings`, `POST /send {period}`, `GET /:id`, `/:id/pdf`, `/:id/csv`); a company never sees them. Switch off or change in the Personal Finance hub (Cash flow tab) or on the phone (Personal finance > Monthly statements). Uses the same upgrade script (`database/monthly_statements_upgrade.sql`) and mail settings.

### Invitations grant the role the owner picked, and Sales can request leave

An employee invited as Sales, HR or Finance receives that role when they accept, but only if the person who sent the invitation holds every permission of that role (otherwise they join as a plain Employee, who can be given the role afterwards). Services, manager, no function, or a privileged name such as owner or admin always give a plain Employee. The Sales role now includes the four self-service permissions (clock in and request leave) that Employee, HR and Finance already had. On an existing database run `database/sales_self_service_upgrade.sql` once (safe to repeat) so companies that already exist get it too; new companies have it from the start.

## More in the platform console: problems, announcements, usage and limits, billing

Four more sections in the Platform console. On an existing database run `database/platform_announcements_upgrade.sql`, `database/platform_usage_limits_upgrade.sql` and `database/platform_billing_upgrade.sql` once each (safe to repeat). Like the rest of the console they show counts and plain reasons only, never what is inside a company.

- **Problems and deliveries** (`GET /api/platform/problems`, retry `POST /api/platform/problems/retry`, administrators): background jobs that are blocked, failed or stuck across every company, grouped into plain kinds (email not set up, bad address, mail server refused, held for an unapproved company, other), per company, plus whether the scheduler is running. Raw error text and message contents are never returned. "Retry" puts a kind or one company back in line; it never retries bad addresses or jobs held for an unapproved company.
- **Announcements** (`/api/platform/announcements`, sending is for administrators): a notice to every active company or one, to owners and admins or all staff (never clients), as a notification in the bell and optionally by email. The reach is counted before sending; each notice and who sent it is kept in the platform trail.
- **Usage and limits** (`GET /api/platform/usage`, `PUT /api/platform/settings/enforce-limits`): employees against the plan's seat limit and stored files against the plan's storage limit (new "stored files, MB" on a plan). Shown always, with warnings at 80%. Off by default; turned on, a company at its seat limit cannot invite another employee (counting invitations still waiting) and uploads are held to the plan's file limit. Companies with no plan or no limit are never blocked.
- **Billing** (`GET /api/platform/billing`, create/pay/void/send under `/companies/:id/invoices` and `/invoices/:id/...`): invoices to companies for their plan, one per period (the first covers the current period; nothing is billed for the past), due 14 days after issue, marked paid with a date, method and reference, or cancelled with a reason (kept, never deleted; a cancelled period can be invoiced again), and emailed to the owners (a reminder when overdue). It records what is owed and received; it does not charge a card. Automatic billing is off by default; on, a daily pass creates invoices due within a week, turns an invoiced trial into a paying subscription, and marks a subscription past due when an invoice is a week overdue. Every step is written to the platform trail.

### Automatic backups

`server/backups/backup.ts`. Off unless `BACKUP_DIR` is set (the Docker kit sets it). Daily at `BACKUP_HOUR_UTC` (default 2) and on request (`POST /api/platform/backups/run`, administrators): `pg_dump` (custom format), read back with `pg_restore --list`, `tar` archives of `FILE_STORAGE_ROOT` and `uploads/`, AES-256-GCM encryption with `BACKUP_ENCRYPTION_KEY`, retention (`BACKUP_KEEP_DAYS`, default 14; the three newest good ones are never removed), and an optional `BACKUP_AFTER_COMMAND` to copy off the server. One backup runs at a time; failures are recorded (a database password is never shown) and retried up to three times a day. Status is `GET /api/platform/backups` and the Backups page; Problems shows a tile. Needs the PostgreSQL client tools (`pg_dump`, `pg_restore`, same major version as the database) and `tar` on the server (the Docker image installs them; elsewhere set `PG_DUMP_PATH` / `PG_RESTORE_PATH`). Decrypt with `npm run backup:decrypt`. On an existing database run `database/backups_upgrade.sql` once. Tested with real PostgreSQL tools (`server/backups/backup.int.test.ts`); a restore into a scratch database should still be rehearsed by hand.

### What companies see: their plan and invoices, and Help and support

- **Plan and billing** (company Settings, owners and admins only; phone: More, Plan and billing): `GET /api/billing` and `GET /api/billing/invoices/:id/pdf`. Shows the plan, employees and stored files against its limits, the invoices (never a cancelled one) with what is owed and overdue, a PDF of each, and the "How to pay" text the platform writes under Billing (also on invoice PDFs and in invoice emails). The owners and admins get a notification when an invoice is issued. Read-only: paying is recorded by the platform.
- **Support requests** (company Settings > Help and support, and on the phone under More; any employee may ask, owners and admins see all the company's, others their own; clients cannot): `/api/support-requests`. Platform staff answer under **Support requests** in the console (any platform role); the company sees the reply as "Refay Management support" (never a staff name), in its notification bell and by email to the person who asked. Statuses: open (waiting for the platform), answered, closed; a reply to a closed request reopens it. Ten new requests an hour per person. Only what the person writes is in a request. On an existing database run `database/support_requests_upgrade.sql` once.

## Company data export and deletion

A company's owner can take a complete copy of its data and can have the company erased. Settings > **Your data** on the website, More > Your data on the phone; platform staff see requests under **Data requests** in the console. On an existing database run `database/data_rights_upgrade.sql` once (it also lets a company have the status `deleted`).

**Copy** (`/api/data-rights/exports`, owner only, password asked again): a ZIP made in the background with every company table as a spreadsheet file (found from the database itself: every table with a `workspace_id`, so new tables are covered automatically), every stored file under its readable name, `files/index.csv`, `manifest.json` (rows per table, files, and what was left out) and a README. Secrets are never included (columns named like tokens, keys, encrypted credentials, invitation and webhook tokens); the list is in the manifest. Kept `EXPORT_KEEP_DAYS` (default 7) in `EXPORT_DIR` (default `private-exports/`; a volume in the Docker kit), then removed. Every request and download is written to the company's audit trail.

**Deletion** (`/api/data-rights/deletion`, owner only, password and the typed company name): a waiting period of `DELETION_GRACE_DAYS` (default 14) during which the company works normally and the owner can cancel (password again). Everyone who owns or administers the company is told when it is scheduled, cancelled, one day before it runs, and when it is done. Platform staff can place a **hold** with a reason (a legal matter, a bill in dispute) and release it; they cannot start or hurry a deletion. When it runs (the scheduler, once the date has passed and no hold): the company is stopped, then in one all-or-nothing transaction every row of every company table is removed, the company's folder in private storage is deleted, its exports are removed, and a second sweep checks nothing is left. The audit log and the ledger refuse changes at the database level; the deletion lifts that protection on those four tables for the length of its own transaction only (it returns by itself, also if the deletion fails; checked by tests). A failed deletion removes nothing and puts the company back as it was.

**What stays after a deletion, and why:** the company's row with its name and details wiped (marked deleted), its subscription ended, and the invoices the platform sent it (the platform's own accounting records); the record that the deletion happened (who asked, when, how many records of each kind were removed; no company data); the platform's audit trail; people's sign-in accounts (a person may belong to other companies; their own personal records stay, with the link to the company cut). **Backups** made before the deletion still hold the data until they age out (`BACKUP_KEEP_DAYS`); a deleted company is never restored from them, and the owner is told so.

