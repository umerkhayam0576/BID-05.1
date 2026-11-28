# Putting the Refay Management web app online (one server)

This puts the website, its database, HTTPS and the file scanner on **one** server with a few commands. It is the web app only; the
desktop and phone apps connect to it later, with no change to the server.

**Status, honestly.** Verified here: the production build starts, the database is created by an ordinary (non-superuser) account with
the audit and ledger safety rules, the site and API answer correctly, and `db:verify` passes (`npx tsx scripts/deployRehearsal.ts`,
7/7). **Not run here:** the Docker files themselves, because Docker is not installed on the development PC. Expect to fix small
things on the first real run, and do it on a throw-away server before real customers.

## What you need

1. A **server**: a Linux VPS (Ubuntu 24.04) with **4 GB memory or more** (2 GB is enough only if you turn the virus scanner off),
   2 CPU cores and 40 GB disk. Hostinger VPS, DigitalOcean, Hetzner and similar all work.
2. The **domain** (refaymanagement.com) with its DNS **A record pointing at the server's IP address**. The HTTPS certificate cannot be
   issued until that is true.
3. An **email service** (SMTP) for invitations, notifications and monthly statements. Without it the site works but emails wait.
4. About an hour for the first time.

## Steps

1. **Prepare the server.** Log in over SSH, then install Docker: `curl -fsSL https://get.docker.com | sh`. Open ports 80 and 443 (and 22 for you)
   in the server's firewall.
2. **Copy the project** to the server (for example `git clone` your repository into `/opt/refay`), then `cd /opt/refay`.
3. **Create the settings file.** `cp deploy/env.production.example .env`, then edit `.env` and fill in every line. Generate the secrets with the
   commands written beside each one. **Save a copy of `.env` somewhere safe and private**: if `INTEGRATION_ENCRYPTION_KEY` is lost, stored
   two-step secrets and PDF passwords cannot be read again.
4. **Start everything.** `docker compose up -d --build`. The first start takes several minutes (building, creating the database, and the
   virus scanner loading its signatures).
5. **Check it.** Open `https://refaymanagement.com`. Then `docker compose ps` should show every service running and `app` healthy. If the
   site does not open, `docker compose logs caddy` (certificate problems almost always mean the DNS record is not pointing at the
   server yet) and `docker compose logs app`.
6. **Create yourself.** On the website, register your own account (this is you, the platform owner, not a company). Then give yourself
   the platform role: `docker compose exec app npx tsx scripts/platformAdmin.ts grant you@example.com`. Sign in again, set up two-step
   sign-in (Profile, Security); the platform console needs it.
7. **Registration mode.** By default a new company waits for you to approve it in the platform console (Waiting for approval). Keep that
   until you are ready for open sign-ups.
8. **Test email.** In the company portal, System Health has "Send me a test email". Do it before inviting anyone.
9. **Check the database once:** `docker compose exec app npx tsx scripts/verifyDatabase.ts`.

## Daily life

| Task | Command |
|---|---|
| See what is running | `docker compose ps` |
| Read the logs | `docker compose logs -f app` |
| Backups | They run by themselves every day (next section). Check the **Backups** page in the Platform console. |
| Update to a new version | `git pull`, `docker compose up -d --build`. If the release added database changes, run the matching `database/*_upgrade.sql` first (the release notes name them; see `docs/OPERATIONS.md` section 6). |
| Restart | `docker compose restart app` |

## Backups (automatic, but you must also keep a copy elsewhere)

Every day at 02:00 UTC the app makes a backup by itself: the database (`pg_dump`), every stored file, and the uploaded photos. It reads the database copy
back to check it, **encrypts everything** with `BACKUP_ENCRYPTION_KEY`, keeps 14 days (the three newest good ones are always kept), and records each attempt.
The Platform console has a **Backups** page (last good backup, size, checked, encrypted, every attempt, and "Back up now"); the Problems page shows a warning when
the newest good backup is more than 36 hours old.

**A backup that lives only on the same server is not a backup against losing that server.** Copy them elsewhere, either:
- **Pull them to another computer** each day (you keep the key separately): `scp -r root@SERVER:/var/lib/docker/volumes/<project>_backups/_data /your/backup/folder`
  (find the exact path with `docker volume inspect <project>_backups`), or run that from a scheduled task on your own PC; or
- **Push them automatically**: set `BACKUP_AFTER_COMMAND` in `.env` to a command that copies the finished backup (it can use `$BACKUP_FOLDER`, `$BACKUP_DB_FILE`,
  `$BACKUP_RUN_ID`). The command runs inside the app container, so the tool it uses (for example `rclone` with a cloud storage account) has to be installed there.
  If it fails, the Backups page says so.

**Keep `BACKUP_ENCRYPTION_KEY` somewhere other than this server.** Without it a backup cannot be opened.

**Restoring** (practise once a month on a spare database; a backup you have never restored is not yet proven):
1. Copy the backup folder to a computer with the project and PostgreSQL tools. Set `BACKUP_ENCRYPTION_KEY` to the key.
2. `npm run backup:decrypt -- database.dump.enc` (and `files.tar.gz.enc`, `uploads.tar.gz.enc`).
3. Make a NEW empty database and load it: `pg_restore --no-owner --dbname "postgresql://user:password@host/newdb" database.dump`. **Never restore over the live database.**
4. Unpack the files into the storage folder (`tar -xzf files.tar.gz -C /data/private-storage`) and photos into `uploads/`.
5. Point the app at the new database and check `npx tsx scripts/verifyDatabase.ts`.

## Before real customers

- A backup that you have **restored once** onto a spare database (see Backups above), and a copy of the backups and the key kept away from this server.
- Card payments: set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, and point Stripe's webhook at `https://refaymanagement.com/api/stripe/webhook`.
- Real-service tests (Stripe, banks, Google and Microsoft sign-in, push) are still outstanding; see `.progress/PROGRESS.md`.
- Only the web app is covered here. The desktop app is pre-pointed at `https://refaymanagement.com`; the phone app is configured separately.

## Trying it on your own Windows PC first (no Docker, no cost)

A separate test copy runs the same production build on this PC at **http://localhost:4000**, with its own empty database (`refay_test`, owned by an
ordinary account `refay_app`) so your development database is never touched. Settings are in `.env.localtest` (never committed).

- Start it: double-click `start-local-test.cmd` (or `npm run start:localtest`). Close the window to stop it.
- Open http://localhost:4000, register your own account, then make yourself the platform owner:
  `npm run platform:grant:localtest -- you@example.com`, sign in again and set up two-step sign-in (Profile, Security).
- Desktop app: File > Change company or server..., type `localhost:4000`.
- Email is not set up here, so invitation and statement emails wait (that is expected). To see an invitation link, copy it from the People screen after inviting.
- Start fresh at any time: stop it, drop the `refay_test` database and delete `local-test-data/`, then run the create step again.
- **Looking around without two-step sign-in:** `start-local-test-relaxed.cmd` (or `npm run start:localtest:relaxed`) starts the same test copy in
  **development mode** (settings in `.env.localtest.relaxed`), where the platform console opens without two-step sign-in. This is impossible in
  production mode on purpose, so it is for your own PC only. Stop one copy before starting the other (both use port 4000).

