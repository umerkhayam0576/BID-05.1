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

## 2. Backups (documented only)

`pg_dump` is not installed on the development machine, so these steps have **not** been run here. Run them once on the real server before relying on them.

Create a backup (custom format, compressed):

    pg_dump --format=custom --file=bidexact-YYYYMMDD.dump "%DATABASE_URL%"

Restore into a new, empty database (never over a live one):

    createdb bidexact_restore
    pg_restore --no-owner --dbname=bidexact_restore bidexact-YYYYMMDD.dump

Minimum practice:
1. Daily backup, kept at least 14 days, stored on a different machine or storage account from the database.
2. Test a restore monthly: restore into an empty database, start the app against it, sign in, and open a company.
3. Record the date and result of every restore test in `IMPLEMENTATION_LOG.md`.
4. Keep `.env` secrets out of backups and out of source control.

Until a restore has been tested, treat the backup as unproven.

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

`GET /api/health` returns `{ ok: true }` when the server is up. It does not test the database.

## Scheduler and email (added 2026-10-19)

The server runs a background scheduler (reminders, deadline warnings, job retries). It needs nothing but the database. Turn it off on a server with `SCHEDULER_ENABLED=false` (for example a second web node when you want exactly one worker).

Email is optional. Set `SMTP_HOST`, `SMTP_FROM` and, if your provider needs a login, `SMTP_USER` and `SMTP_PASS` (port 587 STARTTLS by default; `SMTP_SECURE=true` for port 465). Then open the company workspace > System Health and press **Send me a test email**. Email is reported "verified" only after that succeeds. Without SMTP, emails wait as blocked jobs and in-app notifications work as normal; after configuring, press **Send waiting messages**.

Watch System Health after deployment: "Background scheduler: running" should be green within a minute of start, and "Nothing is failing" under background jobs. Existing databases need the new tables: run `database/leads_telephony_upgrade.sql` (idempotent) after a backup.
