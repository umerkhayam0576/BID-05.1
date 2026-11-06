# Threat Summary — Full STRIDE Register

**Project:** Northstar Homes — property marketplace (Next.js frontend)  
**Last Threat Model Run:** 2026-11-02  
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

> **Add one row per threat.** Copy the template row and fill in the fields.  
> Severity: Critical / High / Medium / Low  
> STRIDE: S (Spoofing) · T (Tampering) · R (Repudiation) · I (Info Disclosure) · D (DoS) · E (Elevation of Privilege)

### Frontend

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| F-1 | Cross-site scripting (XSS) | T | High | — | Done ✅ | No `dangerouslySetInnerHTML`; blog bodies render through `components/rich-text.tsx` (allow-list, tests inject `<script>`/`onerror`); strict CSP in `next.config.mjs` |
| F-2 | Auth token stored in localStorage | I | High | — | Done ✅ | No auth tokens exist |
| F-3 | Clickjacking | T | Medium | — | Done ✅ | `X-Frame-Options: DENY` and CSP `frame-ancestors 'none'` sent on every route (verified in browser) |
| F-4 | Secrets / API keys in frontend bundle | I | High | — | Done ✅ | No `process.env` / `NEXT_PUBLIC_*` usage in source; no `.env` files in the project; nothing secret in the bundle |
| F-5 | Client-side-only access control | E | High | — | In progress ⚠️ | No protected routes exist today |
| F-6 | Third-party script supply-chain attack | T | High | — | In progress ⚠️ | No third-party `<script>` tags (SRI not needed) |
| F-7 | Open redirect | S | Medium | — | Done ✅ | No `?next=` / `?redirect=` handling |

### Backend / API

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| B-1 | Auth token forgery / weak secret | S | Critical | — | N/A | No authentication or tokens in this app |
| B-2 | Brute-force / credential stuffing | S | High | — | N/A | No login endpoint |
| B-3 | IDOR — insecure direct object reference | I | Critical | — | N/A | No per-user resources or object IDs on the server; listing data is public |
| B-4 | Broken access control / role escalation | E | Critical | — | N/A | No roles or privileged API routes |
| B-5 | SQL / NoSQL / command injection | T | Critical | — | Done ✅ | No database or shell |
| B-6 | Mass assignment | E | High | — | Done ✅ | zod objects strip unknown keys (test `strips unknown fields`); only whitelisted fields are read |
| B-7 | Malicious file upload | E | High | — | N/A | No file upload endpoint |
| B-8 | API rate limiting / DoS | D | Medium | — | Done ✅ | `lib/security/request-guard.ts`: 5 per 10 min (inquiries, newsletter), 20 per min (assistant) per IP; 16 KB body cap; 429 + `Retry-After` (tested) |
| B-9 | Verbose error messages | I | Medium | — | Done ✅ | Routes return generic messages; internals are never serialised (tested) |
| B-10 | No audit trail for sensitive actions | R | High | — | In progress ⚠️ | No sensitive actions today |
| B-11 | Vulnerable dependencies | T | High | — | In progress ⚠️ | Next.js upgraded to 15.5.28 and zod to 4.x, clearing all Critical/High advisories in runtime code |
| B-12 | Server-side request forgery (SSRF) | I/E | High | — | Done ✅ | The server makes no outbound requests, so there is no SSRF surface |

### AI / LLM

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| AI-1 | Direct prompt injection | E | Critical | — | N/A | The concierge is deterministic keyword search (`lib/assistant.ts`), not an LLM |
| AI-2 | Indirect prompt injection | T | High | — | N/A | No LLM and no external content is ingested |
| AI-3 | Excessive agency / autonomous destructive actions | E | Critical | — | N/A | The assistant has no tools and takes no actions; it only returns listing IDs from static data |
| AI-4 | Sensitive data sent to external LLM provider | I | Critical | — | N/A | No data leaves the server; no LLM provider is called |
| AI-5 | Sensitive data leaked in LLM responses | I | High | — | N/A | Replies are built only from public listing data |
| AI-6 | Hallucinated or harmful output | T | High | — | Done ✅ | Replies are templates over real listing data; returned IDs are validated against the catalogue (tested) |
| AI-7 | No audit trail for agent actions | R | High | — | N/A | No agent actions to audit |
| AI-8 | API cost abuse / agent flooding | D | Medium | — | Done ✅ | 20 requests per minute per IP, 2000-char messages, 20-turn cap |
| AI-9 | Fake / compromised LLM endpoint | S | Medium | — | N/A | No external LLM endpoint |
| AI-10 | LLM provider outage | D | Low | — | Done ✅ | No provider dependency; the UI shows a friendly message if `/api/property-assistant` fails |
| AI-11 | Training data poisoning | T | High | — | N/A | No fine-tuning |

### Database

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| D-1 | Database breach / exposed port | I | Critical | — | N/A | No database |
| D-2 | Hardcoded / leaked credentials | I | Critical | — | N/A | No database credentials exist |
| D-3 | Superuser / over-privileged app account | T/E | High | — | N/A | No database |
| D-4 | Unencrypted backups | I | High | — | N/A | No database |
| D-5 | No database-level audit | R | Medium | — | N/A | No database |
| D-6 | Unencrypted DB connections | I | High | — | N/A | No database |
| D-7 | Resource exhaustion | D | Medium | — | N/A | No database |
| D-8 | Unencrypted sensitive columns | I | High | — | N/A | No database |

### File / Object Storage

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| FS-1 | Public / guessable file URLs | I | Critical | — | N/A | No file storage |
| FS-2 | Malicious file upload (RCE / stored XSS) | E/T | Critical | — | N/A | No uploads |
| FS-3 | File content tampering | T | High | — | N/A | No user files |
| FS-4 | No access control on file downloads | I | High | — | N/A | No downloads of private files |
| FS-5 | Storage exhaustion | D | Medium | — | N/A | No uploads |
| FS-6 | No audit of file access | R | Medium | — | N/A | No file storage |
| FS-7 | Malware in uploaded files | T | High | — | N/A | No uploads |

### Infrastructure / Network

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| I-1 | DDoS / volumetric flood | D | High | — | Open (host) | Rely on the hosting CDN/WAF (e.g |
| I-2 | Weak or outdated TLS | I | High | — | Open (host) | TLS is terminated by the host; confirm TLS 1.2+ with SSL Labs after deploy |
| I-3 | SSL / TLS private key compromise | S | Critical | — | Open (host) | Certificates are managed by the host; no private key is in the repository |
| I-4 | Missing security headers | T/I | High | — | Done ✅ | CSP, HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP set in `next.config.mjs` (verified in browser) |
| I-5 | Server / version disclosure | I | Low | — | Done ✅ | `poweredByHeader: false`; no `X-Powered-By` header (verified) |
| I-6 | Directory listing enabled | I | Low | — | Done ✅ | No directory listing; `/public` serves only intended assets |
| I-7 | Dotfiles / config files exposed | I | Critical | — | Done ✅ | `/.env`, `/.git/config`, `/package.json`, `/next.config.mjs`, `/app/page.tsx` all return 404 (verified) |
| I-8 | Backend port directly accessible | S/E | High | — | Open (host) | Deploy behind the platform router; do not expose the Node port directly |
| I-9 | Reverse proxy running as root | E | High | — | Open (host) | Run the container/process as a non-root user |
| I-10 | Header / request smuggling | T | Medium | — | Open (host) | Handled by the platform edge; keep Next.js patched (15.5.28 resolves the published smuggling advisory) |

### User Access & Accounts

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| U-1 | Account takeover via weak password | S | High | — | N/A | No accounts or passwords |
| U-2 | Admin account takeover | S | Critical | — | N/A | No admin accounts |
| U-3 | Shared / generic accounts | R/S | High | — | N/A | No accounts |
| U-4 | No MFA / weak second factor | S | High | — | N/A | No accounts |
| U-5 | No session expiry / session fixation | S/I | Medium | — | N/A | No sessions |
| U-6 | Permissive role assignment | E | High | — | N/A | No roles |
| U-7 | No audit of account / permission changes | R | High | — | N/A | No accounts |
| U-8 | Account enumeration | I | Medium | — | N/A | No login or reset flow; the newsletter route returns the same response for any address |

### Audit Logs

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| AL-1 | Logs deleted or tampered with | T | High | — | In progress ⚠️ | No log store yet; only stdout events from the platform |
| AL-2 | Incomplete logging | R | High | — | In progress ⚠️ | Only inquiry/newsletter receipt events are logged |
| AL-3 | PII / secrets in logs | I | High | — | Done ✅ | Log lines contain event kind and timestamp only; no names, emails or messages |
| AL-4 | Log storage full | D | Low | — | N/A | Platform-managed log storage |
| AL-5 | Insufficient log retention | R | Medium | — | Open (host) | Set retention in the host's log drain |

---

## Severity Totals

Update after each threat model run:

| Severity | Count |
|----------|-------|
| Critical | 14 |
| High | 36 |
| Medium | 14 |
| Low | 4 |
| **Total** | **68** |

---

## Custom / Project-Specific Threats

Add any threats unique to your system architecture here:

| # | Title | STRIDE | Severity | Ticket | Status | Notes |
|---|-------|--------|----------|--------|--------|-------|
| C-1 | _(your threat)_ | | | | Open | |
