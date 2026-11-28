# Web Application Security Documentation

**Project:** Refay Management — construction pre-con business platform (website, API and phone app)
**Owner:** Refay Management engineering
**Reviewer:** Automated review by Claude, 2026-11-06. An independent human review is recommended before live money is connected.
**Last Updated:** 2026-11-06
**Issue Tracker Project:** None configured (findings are tracked in [threat-summary.md](threat-summary.md))

---

## About This Folder

This folder follows the universal security documentation template (`security-docs-template/`). It covers every layer of the system
— frontend, backend, database, AI/LLM, infrastructure, user accounts, audit logs and file storage — using the **OWASP STRIDE** threat model.

Every threat has a status and evidence, and every checklist line is resolved as ✅ done, ➖ not applicable (component does not exist) or
🔲 open (needs action in the code or at the hosting layer). [AUDIT-RESULTS.md](AUDIT-RESULTS.md) records what was tested, what was found and
fixed, and what must happen before real Stripe, bank and e-mail accounts are connected.

The checks are repeatable: `server/security/securityAudit.int.test.ts` probes the running app the way an outsider would, and
`server/security/routeSweep.int.test.ts` calls every route. Run `npm run test:int` after any change, and again after connecting real accounts.

---

## System Architecture

| Zone | Components |
|------|-----------|
| Internet | Company staff, partners, clients (client portal), phone app users, and the servers of payment and telephony providers sending webhooks |
| DMZ | Reverse proxy / hosting edge terminating TLS (to be chosen at deployment; not in this repository) |
| App | Node.js + Express API (`server.ts`), React web app served from `dist/`, in-process scheduler and e-mail jobs, Expo phone app |
| Data | PostgreSQL (Drizzle ORM); private deliverable storage (`FILE_STORAGE_ROOT`); per-company hash-chained audit log; append-only ledger |
| External | Stripe (checkout and signed webhooks), Plaid (hosted bank sign-in), Google and Microsoft OAuth (connected mailboxes), SMTP, Expo push, telephony and payment-feed providers (signed webhooks) |

---

## Documentation Index

| File | What it covers |
|------|---------------|
| [frontend/security.md](frontend/security.md) | Web UI threats: XSS, token storage, clickjacking, access control |
| [backend/security.md](backend/security.md) | API threats: auth, IDOR, RBAC, injection, file upload, rate limiting |
| [database/security.md](database/security.md) | Database credentials, backups, audit, encryption, least-privilege |
| [ai-llm/security.md](ai-llm/security.md) | AI / LLM threats (not applicable today: no model is used) |
| [infra/security.md](infra/security.md) | Proxy, TLS, DDoS, security headers |
| [user-access/security.md](user-access/security.md) | Account security, MFA, session management, roles |
| [audit-logs/security.md](audit-logs/security.md) | Log integrity, completeness, PII masking, retention |
| [file-storage/security.md](file-storage/security.md) | Deliverable storage access control and tamper protection |
| [threat-summary.md](threat-summary.md) | Full STRIDE threat register with status and evidence |
| [AUDIT-RESULTS.md](AUDIT-RESULTS.md) | What was tested on 2026-11-06, what was fixed, and what is still open |

---

## Threat Severity Totals

Severity of the 79 threats in the register (68 from the template plus 11 specific to Refay Management):

| Severity | Count |
|----------|-------|
| Critical | 18 |
| High | 42 |
| Medium | 15 |
| Low | 4 |
| **Total** | **79** |

### Status after this review

| Status | Count | Meaning |
|--------|-------|---------|
| ✅ Mitigated | 40 | Control exists in code and was verified |
| ➖ N/A | 11 | Component does not exist in this project (AI/LLM) |
| ⚠️ Partial | 18 | Control exists but needs follow-up (see register) |
| 🔲 Open (host) | 10 | Configured at the hosting layer, not in this repo |
| 🔲 Open (code) | 0 | A gap in the application that needs building |

If a language model is added later, re-open every ➖ N/A row.

---

## STRIDE Quick Reference

| Letter | Category | Question to ask |
|--------|----------|----------------|
| **S** | Spoofing | Can someone pretend to be another user or service? |
| **T** | Tampering | Can someone modify data in transit or at rest? |
| **R** | Repudiation | Can someone deny performing an action? |
| **I** | Info Disclosure | Can someone read data they shouldn't? |
| **D** | Denial of Service | Can someone make the system unavailable? |
| **E** | Elevation of Privilege | Can someone gain more access than they should have? |

---

## How to Use This Folder

1. Read [AUDIT-RESULTS.md](AUDIT-RESULTS.md) first: it lists what must be done before connecting real accounts.
2. Each layer file lists: **Threat → Ticket → Status → Evidence → Mitigation → Checklist item**.
3. Link each open item to a ticket when a tracker is chosen, and tick the checklist when it is done and verified.
4. **Re-run** `npm run test:int`, `npm audit --omit=dev` and `npm run db:verify` after any major change, and re-run the threat model after any architecture change.
