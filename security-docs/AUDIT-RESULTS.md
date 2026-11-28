# Audit Results — Refay Management

**Date:** 2026-11-06 · **Stack:** Node.js + Express API, React web app, PostgreSQL (Drizzle), Expo phone app. No AI/LLM. Integrations: Stripe, Plaid, Google/Microsoft OAuth, SMTP, Expo push, telephony and payment-feed webhooks.

> The template folder `security-docs-template/` is an example filled in for a different project (a property marketplace with no database, accounts or uploads). It was used for its structure and checklists only. Nothing in it was carried over as a result for Refay Management: every status in this folder was checked against this code.

## How this was verified

- **Dependencies:** `npm audit` (production and all), root and phone app.
- **Secrets:** pattern scan of every tracked file, search of git history for `.env` and key files, and a scan of the production web bundle.
- **Static review:** server setup, sign-in and sessions, authorisation, file storage, encryption, audit log, database access, webhooks, and a search for dangerous patterns (raw SQL, shell, `eval`, raw HTML, secrets in browser storage).
- **Runtime probes:** `server/security/securityAudit.int.test.ts` (new, 22 checks) drives the running app: headers, CORS, cross-site requests, cookie flags, sign-in abuse, injection strings, broken and oversized bodies, static-file exposure, webhooks, mass assignment, uploads, weak passwords, audit of sign-ins.
- **Existing suites:** the route sweep (every registered route signed out and as another company), isolation and denial suites, audit-chain tests.
- **Final run:** type check (website and phone app), `79` unit tests, `899` server integration tests, `269` browser checks.

## Findings fixed during this review

| ID | What was wrong | Fix |
|----|----------------|-----|
| C-1 | A "Payment & API Keys" panel (on three screens) let people paste a Stripe **secret key** and webhook secret and saved them in the browser in plain text. It also said "Gateway active" because a key started with `sk_`, which was not true. | Replaced by a read-only status view. Old saved keys are cleared on load. Keys belong only in the server environment / secrets manager. |
| C-2 | `/api/stripe/checkout` needed only a login: any self-registered stranger could create payment pages on your Stripe account for any amount. | Needs `finance.manage` in a named company, is audited, and is tested. |
| C-3 | A loan or borrower name containing HTML ran as a page in the loan alert preview (stored XSS). | Every value from a loan record is escaped. Unit test. |
| C-4 | `better-auth` (critical advisory) and `@google/genai` were installed but never used. | Removed. Production audit: 10 advisories (1 critical) → 0. |
| C-5 | The build put the backend bundle and its **full source map** in `dist/`, which is served to visitors. | Moved to `server-build/`; the static server also refuses `*.map` and `server.cjs*`. Tested. |
| C-6 | Sign-in throttle counted address and account together: one address could try 10 passwords on every account, and many addresses could attack one account. | Added per-address (60/15 min) and per-account (20/15 min) limits. Tested. |
| I-5 | `X-Powered-By: Express` was sent. | Removed. Tested. |
| I-4 | HSTS lifetime was 180 days. | One year. |
| U-1 | Passwords needed only 8 characters; `password123` was accepted. | Minimum 10, common passwords and own-name passwords refused. Web forms updated. |
| U-5 | No way to end all sessions at once. | "Sign out of all devices" (web and phone). |
| U-8 | A wrong password took longer than an unknown address, revealing accounts by timing. | Equal work for both. |
| AL-2 | Web sign-ins were not in the audit trail. | Sign-ins, and failed attempts on known accounts (once per 15 min), are recorded. |
| B-7 / FS-2 | Profile photos were accepted on the browser's say-so. | First bytes must really be a JPEG, PNG or WebP. |
| D-6 / D-7 | No connection limits, statement time limit or TLS rule. | Pool cap, 60 s statement limit, and production refuses a remote database without TLS. |
| D-3 | Nothing warned about running as a database superuser. | `npm run db:verify` now warns. |
| F-7 | Phone links from the server were opened without a check. | Only `tel:` links are opened. |
| CI | No dependency or secret scanning. | CI now fails on high/critical production advisories and scans history with Gitleaks. |

## Applicable threats (summary)

| Layer | Mitigated | Partial | Open (host) | Open (code) | N/A |
|-------|-----------|---------|-------------|-------------|-----|
| Frontend (7) | 6 | 1 | 0 | 0 | 0 |
| Backend (12) | 9 | 3 | 0 | 0 | 0 |
| AI / LLM (11) | 0 | 0 | 0 | 0 | 11 |
| Database (8) | 3 | 3 | 2 | 0 | 0 |
| File storage (7) | 4 | 3 | 0 | 0 | 0 |
| Infrastructure (10) | 4 | 0 | 6 | 0 | 0 |
| User access (8) | 3 | 5 | 0 | 0 | 0 |
| Audit logs (5) | 1 | 2 | 2 | 0 | 0 |
| Refay Management-specific (11) | 10 | 1 | 0 | 0 | 0 |

Full detail: [threat-summary.md](threat-summary.md) and each layer file.

## Before connecting real accounts (Stripe, Plaid, e-mail, bank feeds)

Do these first, in this order:

1. **Turn on two-step sign-in for owners, administrators and finance staff (U-2, U-4).** It is built. Set INTEGRATION_ENCRYPTION_KEY (needed to store the secrets), leave MFA_ENFORCEMENT at its production default (on), and have each of those people set it up on first sign-in and save their recovery codes.
2. **Put secrets in the host's secrets manager, not a file.** Set `AUTH_SECRET` (32+ random characters), `INTEGRATION_ENCRYPTION_KEY` (32 random bytes), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and the Plaid keys there. Use a restricted Stripe key where Stripe allows it. Back up `INTEGRATION_ENCRYPTION_KEY` separately: losing it makes stored provider secrets unreadable.
3. **If any Stripe key was ever pasted into a web page, a chat or an e-mail, roll it** in the Stripe dashboard and update the server.
4. **Stripe:** use test keys first. Point the webhook at `/api/stripe/webhook` over HTTPS and set the signing secret. Confirm in the screen "Payment & API Keys" that both show "Set on the server", then make a test payment and check it appears against the invoice.
5. **Database:** connect as an ordinary account (not a superuser) with `?sslmode=require`; run `npm run db:verify` and confirm every line is green. Set up encrypted backups and test one restore.
6. **Host:** TLS 1.2+ only, run as a non-root user, set `HOST=127.0.0.1` and `TRUST_PROXY=1` behind the proxy, firewall the app and database ports, add a WAF / rate limit and a CDN shield.
7. **Plaid:** test with sandbox credentials first. `PLAID_BASE_URL` and `CONNECTED_APPS_FAKE_BASE` must not be set in production.
8. **Re-run** `npm run test:int` and this audit's probes against the real deployment (headers over HTTPS, a real HSTS check, SSL Labs).

## Known limits / follow-ups

- **Two-step sign-in is authenticator-app only** (U-2, U-4). No hardware keys (WebAuthn), no new-device alerts, and the admin area is not restricted to a VPN.
- **Antivirus on uploads is built (FS-7) but needs a ClamAV daemon on the host**; there is still no byte-signature check for deliverables (B-7).
- **Rate-limit counters are per server instance** (B-2, B-8). Fine for one instance; use a platform limit or a shared store before scaling out.
- **Sessions last 7 days with no idle timeout** (U-5). Consider an idle limit for finance roles.
- **Sign-up reveals registered addresses** (U-8). Revisit with e-mail verification.
- **No breached-password check** (U-1). Optional: HaveIBeenPwned range lookup (sends only a 5-character hash prefix).
- **Audit log has no external copy** (AL-1). A database superuser could disable the triggers; copy the log to a write-once store.
- **File hashes are stored but not re-verified at download** (FS-3). Add to `db:verify`.
- **Phone app toolchain has 3 high and 25 moderate advisories** (Expo/Jest). Review at store build; a forced upgrade would be a breaking Expo downgrade, so it was not applied.
- **Four moderate advisories remain in `drizzle-kit`** (a developer tool that is never shipped).
- **CSP keeps `'unsafe-inline'` for styles** (the UI library writes style attributes). Scripts have no inline allowance except the page's own script, by hash.
- **Google Fonts stylesheets are loaded from Google.** Self-host the fonts to remove the last third-party request.
- **Sample screens remain on purpose** (workflow simulator, takeoff tracker, compliance planner, bank practice hub, payroll and commission calculators, client-portal preview). Each is labelled on screen, stays in the browser and sends nothing.
- **Real-service behaviour is untested here** (Stripe payments, Plaid sign-in, e-mail delivery, push, telephony): it needs real accounts and belongs to the final live-account pass.
