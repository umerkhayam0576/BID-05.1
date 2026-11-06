# Web Application Security Documentation

**Project:** Northstar Homes — property marketplace (Next.js frontend)  
**Owner:** Northstar engineering  
**Reviewer:** Pending security reviewer  
**Last Updated:** 2026-11-02  
**Issue Tracker Project:** None configured (findings are tracked in [threat-summary.md](threat-summary.md))  

---

## About This Folder

This folder is a **universal, reusable security documentation template** for any web-based system.
It covers every common layer — frontend, backend, database, AI/LLM, infrastructure, user accounts,
audit logs, and file storage — using the **OWASP STRIDE** threat model.

It has been applied to this project: every threat has a status and evidence, every checklist is
resolved as ✅ done, ➖ not applicable (component does not exist) or 🔲 open (needs action outside this repo).
[AUDIT-RESULTS.md](AUDIT-RESULTS.md) records what was verified and how.

---

## System Architecture

| Zone | Components |
|------|-----------|
| Internet | Home buyers, renters and sellers (anonymous visitors) |
| DMZ | Hosting platform edge / CDN (e.g. Vercel) terminating TLS |
| App | Next.js 15 App Router frontend; 3 route handlers: `/api/inquiries`, `/api/newsletter`, `/api/property-assistant`; RTK Query client |
| Data | None today — static listing data in `Frontend/data/`; no database, file storage or user accounts |
| External | None called server-side. Optional Vercel analytics only |

---

## Documentation Index

| File | What it covers |
|------|---------------|
| [frontend/security.md](frontend/security.md) | SPA / web UI threats: XSS, token storage, clickjacking, access control |
| [backend/security.md](backend/security.md) | API threats: auth, IDOR, RBAC, injection, file upload, rate limiting |
| [database/security.md](database/security.md) | Database credentials, backups, audit, encryption, least-privilege |
| [ai-llm/security.md](ai-llm/security.md) | AI / LLM threats: prompt injection, excessive agency, data leakage |
| [infra/security.md](infra/security.md) | Load balancer, reverse proxy, TLS, DDoS, security headers |
| [user-access/security.md](user-access/security.md) | Account security, MFA, session management, role definitions |
| [audit-logs/security.md](audit-logs/security.md) | Log integrity, completeness, PII masking, retention |
| [file-storage/security.md](file-storage/security.md) | File / object storage access control, tamper protection |
| [threat-summary.md](threat-summary.md) | Full STRIDE threat register with status and evidence |
| [AUDIT-RESULTS.md](AUDIT-RESULTS.md) | What was tested on 2026-11-02 and the known limits |

---

## Threat Severity Totals

Severity of the 68 threats in the register (before applicability is considered):

| Severity | Count |
|----------|-------|
| Critical | 14 |
| High | 36 |
| Medium | 14 |
| Low | 4 |
| **Total** | **68** |

### Status after this review

| Status | Count | Meaning |
|--------|-------|---------|
| ✅ Mitigated | 18 | Control exists in code and was verified |
| ➖ N/A | 37 | Component does not exist in this project (no DB, auth, uploads, LLM) |
| ⚠️ Partial | 6 | Control exists but needs follow-up (see register) |
| 🔲 Open (host) | 7 | Configured at the hosting layer, not in this repo |

If a database, accounts, uploads or an LLM are added later, re-open every ➖ N/A row for that layer.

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

## How to Use This Template

1. **Copy** this folder into your project repository.
2. **Fill in** all placeholder fields with your actual project details.
3. **Run a threat model** (OWASP Threat Dragon recommended) and record new threats in [threat-summary.md](threat-summary.md).
4. Each layer file lists: **Threat → Ticket → Status → Evidence → Mitigation → Checklist item**.
5. **Link** each checklist item to your issue tracker ticket (e.g. PROJ-42).
6. **Mark** checklist items ✅ when the corresponding ticket reaches Done.
7. **Re-run** the threat model after any major architecture change.
