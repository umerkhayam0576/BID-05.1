# Audit Results — Northstar Homes (property marketplace frontend)

**Date:** 2026-11-02 · **Stack:** Next.js 15.5.28 (App Router), React 19, RTK Query, 3 route handlers (`/api/inquiries`, `/api/newsletter`, `/api/property-assistant`). No database, no accounts, no uploads, no LLM.

> The previous contents of this file described a different project and were replaced.

## How this was verified
- Production build (`next build`, type-checking enforced) served with `next start`, driven by a real browser.
- 55 automated tests (`npm test`): security helpers, API routes, validation, rich-text sanitising, hooks.
- Header, file-exposure and CSRF probes against the running build.
- `npm audit --omit=dev` and a source scan for `dangerouslySetInnerHTML`, `eval`, `process.env`, storage and cookie use.

## Applicable threats

| ID | Threat | Status | Evidence |
|----|--------|--------|----------|
| F-1 | XSS | ✅ | No `dangerouslySetInnerHTML` (the blog used it before; now `components/rich-text.tsx` renders an allow-list). Tests inject `<script>`, `<img onerror>` and `onclick`: none reach the DOM. CSP set. |
| F-2 | Token in localStorage | ✅ | No tokens. Only saved listing IDs (`northstar:saved`) and a popup-dismissed flag are stored. |
| F-3 | Clickjacking | ✅ | `X-Frame-Options: DENY` + CSP `frame-ancestors 'none'` present. |
| F-4 | Secrets in bundle | ✅ | No `process.env`/`NEXT_PUBLIC_*` in source; no `.env` files. |
| F-5 | Client-only access control | ⚠️ | No protected routes today. `/workspace` is a demo dashboard (fake data), `noindex`, disallowed in `robots.txt`. Needs server-side auth before real data. |
| F-6 / B-11 | Supply chain / dependencies | ⚠️ | Upgraded Next 15.5.9 → 15.5.28 and zod 3 → 4 to clear 1 Critical and 3 High advisories. 2 remain (`postcss` nested in Next, build-time; `sharp`, used only for our own local images — no `remotePatterns`). No CI scanner yet. |
| F-7 | Open redirect | ✅ | No redirect parameters. Hero search always navigates to internal `/properties`. |
| B-5 / B-6 | Injection / mass assignment | ✅ | zod validation on every route; unknown keys stripped; fields length-capped and sanitised (`lib/security/sanitize.ts`). |
| B-8 | Rate limiting / DoS | ✅ | 5 per 10 min (inquiries, newsletter), 20 per min (assistant) per IP; 16 KB body cap (413); 429 with `Retry-After`. All tested. |
| B-9 | Verbose errors | ✅ | Generic messages only; internals never serialised; PII not logged. |
| B-12 | SSRF | ✅ | No outbound requests from the server. |
| AI-1…AI-11 | LLM threats | ➖ | The concierge is deterministic keyword search. A previous version called an external model with raw user text; that was removed. System-role injection returns 400 (tested). Re-assess before adding an LLM. |
| I-4 | Security headers | ✅ | CSP, HSTS, XFO, nosniff, Referrer-Policy, Permissions-Policy, COOP verified. |
| I-5 | Version disclosure | ✅ | `X-Powered-By` removed. |
| I-7 | Dotfiles exposed | ✅ | `/.env`, `/.git/config`, `/package.json`, `/next.config.mjs`, `/app/page.tsx` → 404. |
| CSRF | Cross-site POST | ✅ | Foreign `Origin` → 403 on every route (browser-verified and tested). |
| Credential leakage | Login form | ✅ | The old form had no handler and would have submitted the password in the URL via GET. It now blocks submission and sends nothing (tested). |
| Spam | Form abuse | ✅ | Honeypot field on all forms plus rate limits. |

Not applicable: database, file storage, user-access, audit-log store (components do not exist). See each layer file for per-item notes.

## Known limits / follow-ups
- Rate-limit counters are per server instance. Add platform-level rate limiting (e.g. Vercel Firewall) for a hard guarantee.
- CSP keeps `'unsafe-inline'` for scripts and styles because Next.js needs it without per-request nonces.
- Inquiry/newsletter routes validate and acknowledge but do not yet deliver anywhere; wire a mail/CRM provider and revisit B-10 and the audit-log layer at that point.
- Add `npm audit` and Gitleaks to CI.
- Host-layer items (TLS version, DDoS shield, non-root runtime) are marked open in `infra/security.md`.
