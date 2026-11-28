# Threat Summary — Full STRIDE Register

**Project:** Refay Management — construction pre-con business platform (website, API and phone app)
**Last Threat Model Run:** 2026-11-06
**Tool:** [OWASP Threat Dragon](https://owasp.org/www-project-threat-dragon/) (recommended)
**Issue Tracker:** None configured (findings tracked in this file)

---

## How to Use This Table

1. Run a threat modelling session (OWASP Threat Dragon, whiteboard, or structured brainstorm).
2. Add each threat you find as a row below.
3. Create a ticket for each threat and paste the ticket key in the **Ticket** column.
4. Update **Status** as work progresses: `Open → In Progress → Done`.
5. Mark the row ✅ when the ticket reaches Done and the control is verified.
6. Re-run the threat model after any major architecture change.

---

## Threat Register

> Severity: Critical / High / Medium / Low
> STRIDE: S (Spoofing) · T (Tampering) · R (Repudiation) · I (Info Disclosure) · D (DoS) · E (Elevation of Privilege)
> Status: **Done ✅** control exists and was verified · **In progress ⚠️** control exists but needs follow-up · **Open (host)** a hosting/infrastructure setting outside this repository · **Open (code)** a gap in the application · **N/A** the component does not exist

### Frontend

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| F-1 | Cross-Site Scripting (XSS) | T/Info Disclosure | High | — | Done ✅ | React escapes output by default. The one `dangerouslySetInnerHTML` (loan alert e-mail preview) was fed unescaped loan data: fixed, every value from a loan record is now HTML-escaped (`loanNotificationService.ts`, test `loanNotificationService.test.ts`). The print window for reports escapes every value. The page CSP allows only own scripts plus the page's own inline script by hash, no `eval`, `object-src 'none'` (test `securityAudit.int.test.ts`). `style-src` keeps `'unsafe-inline'` because the UI library writes style attributes. |
| F-2 | Auth Token Stored in localStorage / sessionStorage | I | High | — | Done ✅ | The session is an HttpOnly, SameSite=Lax cookie (Secure in production) and the token is never in a response body (tested). FOUND AND FIXED: the "Payment & API Keys" panel saved Stripe secret and webhook keys in `localStorage`. It is now a read-only status view and clears the old browser key on load. The phone app keeps tokens in the device secure store (`secureTokenStore.ts`). |
| F-3 | Clickjacking | T | Medium | — | Done ✅ | `X-Frame-Options: DENY` on every response and CSP `frame-ancestors 'none'` on the page (tested). |
| F-4 | Secrets / API Keys in Frontend Bundle | I | High | — | Done ✅ | No `VITE_*` secret and no key defined into the bundle. FOUND AND FIXED: the key-entry panel and its demo `sk_test_…` / `whsec_…` sample strings were in the browser bundle; removed. A scan of the production build finds no secret-shaped string. Gitleaks now runs in CI over the whole history. |
| F-5 | Client-Side-Only Access Control | E | High | — | Done ✅ | Every API route is checked on the server. `routeSweep.int.test.ts` calls every registered route signed out (must be 401) and as a member of another company aimed at the victim company (must never succeed). Roles and permissions come from the database (`resolveAuthorizationContext`), never from the request. |
| F-6 | Third-Party Script Supply-Chain Attack | T | High | — | In progress ⚠️ | No third-party script tags. The page loads two Google Fonts stylesheets (CSS only; `script-src` stays own-origin); self-hosting them would remove the last third-party request. `npm audit --omit=dev`: 0 vulnerabilities after removing two unused packages (one critical) and applying `npm audit fix`. 4 moderate advisories remain in the dev-only `drizzle-kit` toolchain (never shipped). The phone app has 3 high and 25 moderate advisories in the Expo/Jest toolchain: review at store build. |
| F-7 | Open Redirect | S | Medium | — | Done ✅ | No `?next=` / `?redirect=` handling. Phone links from the server are opened only if they are `tel:` links (`src/utils/safeLink.ts`). The bank-link return address is checked by `safeRedirect`; OAuth returns use a fixed `APP_URL` plus a one-time state. |

### Backend / API

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| B-1 | Authentication Token Forgery / Weak Secret | S | Critical | — | Done ✅ | No JWT to forge. Sessions are random 32-byte tokens stored only as SHA-256 hashes, revocable server-side. The phone uses single-use refresh tokens. `AUTH_SECRET` of at least 32 characters is required and checked. Secrets come from the environment; none are in the repository (history scanned). |
| B-2 | Brute-Force / Credential Stuffing | S | High | — | Done ✅ | Passwords are hashed with scrypt. Sign-in is limited three ways: 60 per 15 min per address, 20 per 15 min per account across all addresses, 10 per 15 min per address and account; then 429 with `Retry-After` (tested). An unknown address does the same hashing work as a wrong password, so timing does not reveal accounts. Limits are held in memory per server instance: use a platform/WAF limit or a shared store before running several instances. |
| B-3 | IDOR — Insecure Direct Object Reference | I | Critical | — | Done ✅ | Every workspace route resolves the caller's membership and permission from the database. The route sweep, `isolation.int.test.ts` and `denials.int.test.ts` prove another company's member gets nothing, with the victim's id in the path, query and body. |
| B-4 | Broken Access Control / Role Escalation | E | Critical | — | Done ✅ | Named permissions per route (RBAC), role read from the database. Role tests across modules, for example HR can manage people but not set pay and Finance can set pay but not manage people (`directory.int.test.ts`). FOUND AND FIXED: `/api/stripe/checkout` needed only a login, so any self-registered stranger could create payment pages on the company's Stripe account. It now needs `finance.manage` in a named company and is audited (tested). |
| B-5 | SQL / NoSQL / Command Injection | T | Critical | — | Done ✅ | Queries go through Drizzle (parameterised). The only hand-written SQL is fixed text in the database verification script. No shell, `exec`, `eval` or `new Function` in server or front end (searched). Injection strings in sign-in and query parameters return 400/401, never 500 (tested). |
| B-6 | Mass Assignment | E | High | — | Done ✅ | Handlers read named fields only. A sign-up carrying `id`, `role`, `isAdmin`, `permissions` creates an ordinary account with no company access (tested). |
| B-7 | Malicious File Upload | E | High | — | In progress ⚠️ | Deliverables: per-company extension allow-list plus a blocked list (`.html`, `.svg`, `.js`, `.exe`…), names must not contain a path, 512 MB per-file cap, workspace quota, random UUID storage keys under a private root outside the web root, SHA-256 at upload. Profile photos: the first bytes must really be a JPEG, PNG or WebP (new, tested). Not yet: byte-signature checks for deliverables (CAD/ZIP/Office types) and antivirus scanning. |
| B-8 | API Rate Limiting / DoS | D | Medium | — | In progress ⚠️ | Limits on sign-in, sign-up, password reset, bank link, file share, OAuth callback and webhooks; 8 MB request cap (413, tested). Other signed-in routes have no per-user limit, and counters are in memory per instance. Add a platform/WAF limit before scaling out. |
| B-9 | Verbose Error Messages | I | Medium | — | Done ✅ | `sanitizeServerErrors` and the final error handler return short generic messages. Broken or oversized JSON returns a short message with no stack, file path or library name (tested). Details go to the server log only. |
| B-10 | No Audit Trail for Sensitive Actions | R | High | — | Done ✅ | Sensitive writes call `recordAudit` (who, what, before/after, source). The audit log is hash-chained per company and append-only in the database; secrets and bank details are redacted. Web sign-ins and failed attempts on known accounts are now recorded too (tested). See the audit-log layer. |
| B-11 | Vulnerable Dependencies | T | High | — | In progress ⚠️ | Production dependencies: 0 advisories. Removed two unused packages (`better-auth`, which carried a critical advisory, and `@google/genai`); applied `npm audit fix` for `vite`, `body-parser`, `qs`. CI now fails on high/critical production advisories. Open: phone app toolchain advisories (see F-6) and 4 dev-only moderate advisories. |
| B-12 | Server-Side Request Forgery (SSRF) | Info Disclosure/E | High | — | Done ✅ | No server request uses an address typed by a user. Outbound calls go to fixed provider hosts (Stripe, Plaid, Google, Microsoft, Expo push, SMTP). `PLAID_BASE_URL` and `CONNECTED_APPS_FAKE_BASE` are test/sandbox settings: never set them in production. |

### AI / LLM

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| AI-1 | Direct Prompt Injection | E | Critical | — | N/A | No LLM is called anywhere. The only AI package in the project (`@google/genai`) was never imported and has been removed, along with `GEMINI_API_KEY` from `.env.example`. Re-open every AI row before adding a model. |
| AI-2 | Indirect Prompt Injection | T | High | — | N/A | No LLM and no retrieved content fed to one. |
| AI-3 | Excessive Agency / Autonomous Destructive Actions | E | Critical | — | N/A | No agent, no tools. |
| AI-4 | Sensitive Data Sent to External LLM Provider | I | Critical | — | N/A | No data is sent to an LLM provider. |
| AI-5 | Sensitive Data Leaked in LLM Responses | I | High | — | N/A | No LLM output. |
| AI-6 | Hallucinated or Harmful Output | T | High | — | N/A | No generated output. Numbers shown as estimates (payroll tax, commission what-ifs) are labelled "Estimate" on screen. |
| AI-7 | No Audit Trail for Agent Actions | R | High | — | N/A | No agent actions to audit. |
| AI-8 | API Cost Abuse / Agent Flooding | D | Medium | — | N/A | No paid model API to abuse. |
| AI-9 | Fake / Compromised LLM Endpoint | S | Medium | — | N/A | No external LLM endpoint. |
| AI-10 | LLM Provider Outage | D | Low | — | N/A | No provider dependency. |
| AI-11 | Training Data Poisoning (for fine-tuned models) | T | High | — | N/A | No fine-tuning. |

### Database

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| D-1 | Database Breach / Exposed Port | I | Critical | — | Open (host) | Configuration, not code: the PostgreSQL port must accept connections only from the app server. The app never exposes it. Confirm with the host before go-live. |
| D-2 | Hardcoded / Leaked Credentials | I | Critical | — | Done ✅ | `.env` is git-ignored and was never committed (history checked). `.env.example` holds placeholders only. A secret-pattern scan of tracked files finds none. Production refuses to start with a placeholder `DATABASE_URL`. Gitleaks added to CI. |
| D-3 | Superuser / Overly Privileged Application Account | T/E | High | — | In progress ⚠️ | Depends on the account in `DATABASE_URL`, which the repository cannot prove. `npm run db:verify` now warns if the application connects as a superuser. Before go-live create an ordinary `app_user` and a separate migration account. |
| D-4 | Unencrypted Backups | I | High | — | Open (host) | Backups belong to the host: encrypt them, keep them in a separate private location, and test a restore monthly. `npm run db:verify` proves a restored database (tables, balanced ledger, audit chains, files present). |
| D-5 | No Database-Level Audit | R | Medium | — | In progress ⚠️ | The application audit log and the ledger refuse UPDATE, DELETE and TRUNCATE through database triggers (`audit_immutability.sql`). Database-level auditing of other roles (`pgaudit`) is not configured: host setting. |
| D-6 | Unencrypted Database Connections | I | High | — | Done ✅ | Production start-up now refuses a `DATABASE_URL` for another machine unless it asks for TLS (`sslmode=require`, `verify-ca` or `verify-full`). Enforcing it on the database server too is a host setting. |
| D-7 | Resource Exhaustion | D | Medium | — | Done ✅ | Connection pool capped (`DB_POOL_MAX`, default 20), 2 s connect timeout, 30 s idle timeout and a per-statement time limit (`DB_STATEMENT_TIMEOUT_MS`, default 60 s) — all new. |
| D-8 | Unencrypted Sensitive Columns | I | High | — | In progress ⚠️ | Provider secrets, bank-link tokens and webhook signing keys are encrypted with AES-256-GCM under `INTEGRATION_ENCRYPTION_KEY` and never stored in plaintext; passwords use scrypt; session tokens are SHA-256 hashes. Other personal and financial data (phone, tax ids, salaries) is protected by access control and disk/database encryption, not column encryption. |

### File / Object Storage

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| FS-1 | Public / Guessable File URLs | I | Critical | — | Done ✅ | Deliverables are stored under random `uuid/uuid` references in a private root checked at start-up to be outside any public folder. There is no public URL: every download goes through an authorised API call. Profile photos under `/uploads` are public by design (file name is the account's random id). |
| FS-2 | Malicious File Upload (RCE / Stored XSS) | E/T | Critical | — | In progress ⚠️ | Same controls as B-7. Downloads are sent as `attachment` with a locked content type and `nosniff`, so a stored file cannot run in the browser. Byte-signature checks and antivirus for deliverables are still open. |
| FS-3 | File Content Tampering | T | High | — | In progress ⚠️ | SHA-256 is stored at upload and used to detect duplicate versions; every version is kept. The hash is not re-checked at download, and `db:verify` checks that each referenced file exists, not that it is unchanged. Add hash verification to the verify job. |
| FS-4 | No Access Control on File Downloads | I | High | — | Done ✅ | Each download checks membership and project access first. Clients can fetch only the version delivered to them. `Cache-Control: private, no-store` (tested in the projects suite). |
| FS-5 | Storage Exhaustion / Disk Filling | D | Medium | — | Done ✅ | Per-file size cap and per-workspace quota enforced before writing; a usage endpoint shows consumption; request bodies are capped. |
| FS-6 | No Audit of File Access | R | Medium | — | Done ✅ | Uploads and downloads are written to the audit trail (`deliverable.version_uploaded`, `deliverable.file_downloaded`) with who, which file and whether it was a client. |
| FS-7 | Malware in Uploaded Files | T | High | — | In progress ⚠️ | Every upload (deliverable versions, expense receipts, HR and legal documents, profile photos) is streamed to a ClamAV daemon while still a temporary file; an infected file is refused and nothing is kept. If the scanner cannot be reached the upload is refused (fails closed). Production refuses to start without CLAMAV_HOST unless VIRUS_SCAN=off. Tested against a stand-in scanner (clean, infected, unreachable, silent, confused). Remaining: the host must run ClamAV (with StreamMaxLength at least as large as the biggest upload), and quarantine/re-scan of old files. |

### Infrastructure / Network

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| I-1 | DDoS / Volumetric Flood | D | High | — | Open (host) | Put a CDN/WAF with DDoS protection in front. In the app: request size cap, rate limits on sign-in and webhooks. |
| I-2 | Weak or Outdated TLS | I | High | — | Open (host) | TLS is terminated by the host or reverse proxy. Require TLS 1.2+ and confirm with SSL Labs after deploy. |
| I-3 | SSL / TLS Private Key Compromise | S | Critical | — | Open (host) | Certificates and private keys are the host's. None are in the repository. |
| I-4 | Missing Security Headers | T/Info Disclosure | High | — | Done ✅ | Every response: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, COOP. The page also gets a strict CSP. `Strict-Transport-Security` is one year with subdomains in production (raised from 180 days). All tested. |
| I-5 | Server / Version Disclosure | I | Low | — | Done ✅ | `X-Powered-By` removed (found sending "Express"; fixed and tested). |
| I-6 | Directory Listing Enabled | I | Low | — | Done ✅ | No directory listing; only the built `dist/` is served. |
| I-7 | Hidden / Dotfiles Exposed | I | Critical | — | Done ✅ | Dotfiles, `package.json`, source and traversal attempts never return file contents (tested). FOUND AND FIXED: the build wrote the backend bundle and its full source map into the public `dist/` folder. They now go to `server-build/`, and the static server also refuses `*.map` and `server.cjs*`. |
| I-8 | Backend Port Directly Accessible | S/E | High | — | Open (host) | New `HOST` setting binds the app to a private address (for example `127.0.0.1` behind a proxy). Firewalling the app port is the host's job. |
| I-9 | Reverse Proxy Running as Root | E | High | — | Open (host) | No container or proxy configuration in the repository. Run the process as a non-root user. |
| I-10 | Header / Request Smuggling | T | Medium | — | Open (host) | Handled by the proxy/edge. `body-parser` raised to 1.20.9 (denial-of-service advisory). Keep Node and the proxy patched. |

### User Access & Accounts

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| U-1 | Account Takeover via Weak / Reused Password | S | High | — | In progress ⚠️ | Minimum 10 characters; the most common passwords, trivial patterns and a password containing the account's own e-mail name are refused (new, tested); scrypt hashing. No breached-password (HaveIBeenPwned) check yet. |
| U-2 | Admin / High-Privilege Account Takeover | S | Critical | — | Partial | Two-step sign-in (authenticator-app code or one-time recovery code) is built for web and phone and is required for owner, admin and finance roles; in production the API refuses those users until it is set up (MFA_ENFORCEMENT, on by default in production). Remaining: restricting the admin area to a VPN/known IPs, new-device alerts, and hardware keys (WebAuthn). |
| U-3 | Shared / Generic Accounts | R/S | High | — | Done ✅ | Every person has their own account, created through an invitation; integrations use provider connections, not people's logins. |
| U-4 | No MFA / Weak Second Factor | S | High | — | Done ✅ | TOTP (RFC 6238, tested against the published vectors) with 10 single-use recovery codes. Secrets are encrypted at rest, a code works once, 5 wrong codes lock the account for 15 minutes, and setup, failures, recovery use and changes are audited. WebAuthn is a possible later addition. |
| U-5 | No Session Expiry / Session Fixation | S/Info Disclosure | Medium | — | In progress ⚠️ | Server-side sessions, stored hashed, ended on logout, password change and reset; new "Sign out of all devices" (web and phone, tested). Lifetime is 7 days with no idle timeout, longer than the 15-minute access token the template suggests. The phone uses short access tokens with single-use refresh. |
| U-6 | Permissive Role Assignment | E | High | — | In progress ⚠️ | New accounts have no company access until invited with a role. Duties are split (HR cannot set pay; Finance cannot manage people). Quarterly access reviews and removal on leaving are process steps, not enforced by the app. |
| U-7 | No Audit of Account / Permission Changes | R | High | — | Done ✅ | Invitations, role creation/changes, employee and pay changes and sign-ins are written to the audit trail with the acting user (`invitation.*`, `role.*`, `employee.created`, `compensation.recorded`, `auth.signed_in`). |
| U-8 | Account Enumeration | I | Medium | — | In progress ⚠️ | Sign-in and password-reset answers are identical for known and unknown addresses and take equal time (tested). Sign-up answers "An account with that email already exists", which reveals registered addresses (limited to 20 per hour per address). Revisit with e-mail verification. |

### Audit Logs

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| AL-1 | Logs Deleted or Tampered With | T | High | — | In progress ⚠️ | Database triggers refuse UPDATE, DELETE and TRUNCATE on the audit and ledger tables, and each company's log is a SHA-256 hash chain checked on screen (Audit → Verify now) and by `db:verify`. A database superuser could still switch the triggers off: also copy the log to an external write-once store. |
| AL-2 | Incomplete Logging | R | High | — | In progress ⚠️ | Recorded: money movements, payroll, approvals, access and role changes, deliveries, file downloads, exports, sign-ins and failed attempts on known accounts, denied access. Not recorded: reads of every sensitive screen, and failed sign-ins for unknown addresses. Review against the "What to Log" table below. |
| AL-3 | PII / Secrets in Logs | I | High | — | Done ✅ | Audit entries pass through `redactForAudit` (passwords, tokens, secrets, API keys, bank and routing details become "[redacted]"). Server log lines contain no passwords, tokens or cookies (searched). |
| AL-4 | Log Storage Full / Disk Exhaustion | D | Low | — | Open (host) | Application log output goes to the process's stdout; rotation and disk alerts are the host's. The audit log itself lives in the database. |
| AL-5 | Insufficient Log Retention | R | Medium | — | Open (host) | Audit rows cannot be deleted by the app and so are kept indefinitely. Set retention for the host's log output to meet your legal requirements. |

---

## Severity Totals

| Severity | Count |
|----------|-------|
| Critical | 18 |
| High | 42 |
| Medium | 15 |
| Low | 4 |
| **Total** | **79** |

---

## Custom / Project-Specific Threats

Threats found in Refay Management itself, beyond the standard list. All of the "Done" rows below were found during this review and fixed in the same pass.

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| C-1 | Payment secrets typed into the browser and kept in localStorage | I | Critical | — | Done ✅ | Found in the "Payment & API Keys" panel (three screens). Replaced by a read-only status view that never accepts a key and clears the old browser copy. Keys live only in the server environment or secrets manager. If any key was ever pasted into a web page, roll it. |
| C-2 | Payment pages creatable by any signed-in user | E/T | High | — | Done ✅ | `/api/stripe/checkout` needed only a login. Now requires `finance.manage` in a named company, is audited, and is tested. Nothing in the app called it any more. |
| C-3 | Stored XSS through the loan alert e-mail preview | T | High | — | Done ✅ | Loan and borrower names were placed unescaped into HTML shown with `dangerouslySetInnerHTML`. Every value is now escaped (unit test). |
| C-4 | Vulnerable packages that the app never used | T | Critical | — | Done ✅ | `better-auth` (critical advisory) and `@google/genai` were installed but never imported. Removed; the production audit went from 10 advisories (1 critical) to 0. |
| C-5 | Backend code and source map in the public folder | I | High | — | Done ✅ | The build wrote `server.cjs` and `server.cjs.map` (full backend source) into `dist/`, which is served to visitors. Moved to `server-build/`; the static server also refuses `*.map` and `server.cjs*` (tested). |
| C-6 | Sign-in throttle bypass (many accounts, or many addresses) | S | High | — | Done ✅ | The old limit was per address and account together, so one address could try 10 passwords on every account. Added per-address and per-account limits (tested). |
| C-7 | One company reading or changing another company's data | I/E | Critical | — | Done ✅ | Route sweep over every route with a member of another company, plus isolation and denial suites. |
| C-8 | Ledger or audit history rewritten | T/R | High | — | In progress ⚠️ | Database triggers, balanced-entry checks and a hash chain, verified by `db:verify` and on screen. An external write-once copy is still to do (see AL-1). |
| C-9 | Forged or replayed payment and webhook messages | S/T | Critical | — | Done ✅ | Stripe messages are verified with the signing secret over the exact bytes; payment-feed messages use an unguessable address plus HMAC with a timestamp window and a duplicate guard; unsigned messages are refused (tested). |
| C-10 | One person moving money alone | E | High | — | Done ✅ | Reserve drawdowns, distributions and similar go through the approval engine; nobody approves their own time or work; paying payroll needs finance rights and a chosen account with a confirm step. |
| C-11 | Demo screens mistaken for real records, or starting real actions | R/I | Medium | — | Done ✅ | Every remaining sample screen is labelled on screen. The client-portal preview could open a real Stripe Checkout for a made-up amount; it now only shows a demo message. |
