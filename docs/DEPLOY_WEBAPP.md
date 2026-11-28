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
| **Back up (do this every day)** | `docker compose exec -T db pg_dump -U app_user -Fc refay > refay-$(date +%F).dump`, and copy the `files` and `uploads` volumes. Keep the copies on a different machine. See `docs/OPERATIONS.md` section 2. |
| Update to a new version | `git pull`, `docker compose up -d --build`. If the release added database changes, run the matching `database/*_upgrade.sql` first (the release notes name them; see `docs/OPERATIONS.md` section 6). |
| Restart | `docker compose restart app` |

## Before real customers

- A backup that you have **restored once** onto a spare database (`docs/OPERATIONS.md` section 2).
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

