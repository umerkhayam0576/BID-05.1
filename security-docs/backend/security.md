# Backend / API Security

**Applies to:** Any backend API — Node.js/Express, Django, FastAPI, Rails, Spring Boot, Laravel, etc.  
**Layer:** Application / Business Logic  

---

## Key Principle

> The API is the **last line of defence** between the internet and your data.  
> Every input must be validated. Every route must check identity and permission.  
> Never trust the client.

---

## Threats & Mitigations

### B-1 · Authentication Token Forgery / Weak Secret
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing |
| **Severity** | Critical |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | No JWT to forge. Sessions are random 32-byte tokens stored only as SHA-256 hashes, revocable server-side. The phone uses single-use refresh tokens. `AUTH_SECRET` of at least 32 characters is required and checked. Secrets come from the environment; none are in the repository (history scanned). |
| **Threat** | A weak or leaked JWT / session secret lets an attacker forge a token and authenticate as any user. |
| **Mitigation** | Store signing secrets in a **secrets manager** (Vault, AWS Secrets Manager, etc.) — never in source code or `.env` committed to Git. Verify signature and `alg` on every request. Use short expiry (15 min access token; 7-day refresh). Rotate secrets immediately on suspected compromise. |

---

### B-2 · Brute-Force / Credential Stuffing
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Passwords are hashed with scrypt. Sign-in is limited three ways: 60 per 15 min per address, 20 per 15 min per account across all addresses, 10 per 15 min per address and account; then 429 with `Retry-After` (tested). An unknown address does the same hashing work as a wrong password, so timing does not reveal accounts. Limits are held in memory per server instance: use a platform/WAF limit or a shared store before running several instances. |
| **Threat** | An attacker tries thousands of passwords or credential pairs against login endpoints. |
| **Mitigation** | Rate limit login endpoints. Enforce account lockout after N failed attempts. Hash passwords with **bcrypt/argon2**. Offer or require MFA for privileged accounts. |

---

### B-3 · IDOR — Insecure Direct Object Reference
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | Critical |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Every workspace route resolves the caller's membership and permission from the database. The route sweep, `isolation.int.test.ts` and `denials.int.test.ts` prove another company's member gets nothing, with the victim's id in the path, query and body. |
| **Threat** | Changing a resource ID in the URL (`/api/orders/456`) returns another user's data. |
| **Mitigation** | On every request, verify the requested resource belongs to the authenticated user (or their permitted scope). Never trust IDs in URLs or request bodies without an ownership check against the database. |

---

### B-4 · Broken Access Control / Role Escalation
| Field | Detail |
|-------|--------|
| **STRIDE** | Elevation of Privilege |
| **Severity** | Critical |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Named permissions per route (RBAC), role read from the database. Role tests across modules, for example HR can manage people but not set pay and Finance can set pay but not manage people (`directory.int.test.ts`). FOUND AND FIXED: `/api/stripe/checkout` needed only a login, so any self-registered stranger could create payment pages on the company's Stripe account. It now needs `finance.manage` in a named company and is audited (tested). |
| **Threat** | A low-privilege user calls admin-only or other-role API routes directly. |
| **Mitigation** | RBAC or ABAC middleware on every route. Read role from verified token or database — never from the request body. Test each role against all routes in CI (authorization matrix tests). |

---

### B-5 · SQL / NoSQL / Command Injection
| Field | Detail |
|-------|--------|
| **STRIDE** | Tampering |
| **Severity** | Critical |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Queries go through Drizzle (parameterised). The only hand-written SQL is fixed text in the database verification script. No shell, `exec`, `eval` or `new Function` in server or front end (searched). Injection strings in sign-in and query parameters return 400/401, never 500 (tested). |
| **Threat** | Malicious user input is executed as a database query or shell command, leaking or destroying data. |
| **Mitigation** | Use **parameterized queries / prepared statements** exclusively — never concatenate user input into queries. Use an ORM with safe query building. Validate and sanitize all inputs server-side. |

---

### B-6 · Mass Assignment
| Field | Detail |
|-------|--------|
| **STRIDE** | Elevation of Privilege |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Handlers read named fields only. A sign-up carrying `id`, `role`, `isAdmin`, `permissions` creates an ordinary account with no company access (tested). |
| **Threat** | A user sends extra fields in a request (e.g. `"role": "admin"`) that are blindly bound to a model, overwriting protected attributes. |
| **Mitigation** | Use an explicit allowlist of fields accepted per endpoint. Strip or ignore any unexpected fields in request bodies. Never pass raw request bodies directly to database models. |

---

### B-7 · Malicious File Upload
| Field | Detail |
|-------|--------|
| **STRIDE** | Elevation of Privilege |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | Deliverables: per-company extension allow-list plus a blocked list (`.html`, `.svg`, `.js`, `.exe`…), names must not contain a path, 512 MB per-file cap, workspace quota, random UUID storage keys under a private root outside the web root, SHA-256 at upload. Profile photos: the first bytes must really be a JPEG, PNG or WebP (new, tested). Not yet: byte-signature checks for deliverables (CAD/ZIP/Office types) and antivirus scanning. |
| **Threat** | An uploaded file is actually a script or malware that executes on the server or is served to other users. |
| **Mitigation** | Validate file type by **magic bytes**, not just extension. Enforce size limits. Scan with antivirus (ClamAV). Store files outside the web root. Serve via signed URLs only. Rename files on upload — never use the original filename. |

---

### B-8 · API Rate Limiting / DoS
| Field | Detail |
|-------|--------|
| **STRIDE** | Denial of Service |
| **Severity** | Medium |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | Limits on sign-in, sign-up, password reset, bank link, file share, OAuth callback and webhooks; 8 MB request cap (413, tested). Other signed-in routes have no per-user limit, and counters are in memory per instance. Add a platform/WAF limit before scaling out. |
| **Threat** | Too many requests overload the API, making it unavailable to legitimate users. |
| **Mitigation** | Per-user and per-IP rate limiting. Request size limits. Enforce timeouts on all I/O operations. Use a load balancer with connection throttling. |

---

### B-9 · Verbose Error Messages
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | Medium |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | `sanitizeServerErrors` and the final error handler return short generic messages. Broken or oversized JSON returns a short message with no stack, file path or library name (tested). Details go to the server log only. |
| **Threat** | Stack traces reveal file paths, framework versions, database schema, or library details that help attackers plan attacks. |
| **Mitigation** | Return generic error messages in production API responses. Write detailed errors only to server-side logs. Disable stack traces in production mode. |

---

### B-10 · No Audit Trail for Sensitive Actions
| Field | Detail |
|-------|--------|
| **STRIDE** | Repudiation |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Sensitive writes call `recordAudit` (who, what, before/after, source). The audit log is hash-chained per company and append-only in the database; secrets and bank details are redacted. Web sign-ins and failed attempts on known accounts are now recorded too (tested). See the audit-log layer. |
| **Threat** | A user denies performing an action and there is no record to prove otherwise. |
| **Mitigation** | Log every sensitive read, write, and delete with user ID, timestamp, IP, and resource ID. Ship logs to an append-only audit store or SIEM. |

---

### B-11 · Vulnerable Dependencies
| Field | Detail |
|-------|--------|
| **STRIDE** | Tampering |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | Production dependencies: 0 advisories. Removed two unused packages (`better-auth`, which carried a critical advisory, and `@google/genai`); applied `npm audit fix` for `vite`, `body-parser`, `qs`. CI now fails on high/critical production advisories. Open: phone app toolchain advisories (see F-6) and 4 dev-only moderate advisories. |
| **Threat** | A known CVE in a library gives an attacker a foothold in the application. |
| **Mitigation** | Run `npm audit` / `pip audit` / `bundle audit` and Snyk in CI. Pin dependency versions. Block deployments on Critical CVEs. Review and update dependencies regularly. |

---

### B-12 · Server-Side Request Forgery (SSRF)
| Field | Detail |
|-------|--------|
| **STRIDE** | Info Disclosure / Elevation of Privilege |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | No server request uses an address typed by a user. Outbound calls go to fixed provider hosts (Stripe, Plaid, Google, Microsoft, Expo push, SMTP). `PLAID_BASE_URL` and `CONNECTED_APPS_FAKE_BASE` are test/sandbox settings: never set them in production. |
| **Threat** | The API fetches a URL supplied by the user, allowing an attacker to probe internal services, cloud metadata endpoints, or other backend systems. |
| **Mitigation** | Validate and allowlist all URLs the server is permitted to fetch. Block requests to private IP ranges (10.x, 172.16.x, 192.168.x, 169.254.x). Disable redirects or validate the final destination. |

---

## Checklist

- [ ] Auth secret stored in secrets manager — not in source code or committed `.env` — _open: use the host's secrets manager in production; today the secret is an environment variable_
- [x] Login endpoint rate-limited; account lockout after N failures — _three sign-in limits; a throttle, not a permanent lock_
- [x] Every resource fetch includes an ownership / permission check — _route sweep tests every route_
- [x] RBAC/ABAC middleware on every protected route (authorization matrix tested in CI) — _permission middleware on every protected route; sweep and per-role tests in CI_
- [x] All DB queries use parameterized statements — zero string concatenation — _Drizzle parameterised queries; no string-built SQL_
- [x] Request body allowlists defined — no raw pass-through to DB models — _named fields only_
- [ ] File upload: magic-byte check, size limit, antivirus scan, stored outside web root — _partial: size cap, extension allow-list, private storage done; byte signatures only for photos; no antivirus_
- [x] API responses in production contain no stack traces or internal details — _generic errors, no stack traces (tested)_
- [x] All sensitive actions written to append-only audit log — _append-only in the database, hash-chained_
- [x] Dependency scanner running in CI with Critical CVE block — _added to CI: `npm audit --omit=dev --audit-level=high`_
- [x] SSRF: URL fetches validated against allowlist; private IP ranges blocked — _no user-supplied addresses are fetched_

---

## Tools

| Purpose | Tool |
|---------|------|
| Input validation | [express-validator](https://express-validator.github.io/) / [Joi](https://joi.dev/) / [Pydantic](https://docs.pydantic.dev/) |
| Rate limiting | [express-rate-limit](https://github.com/express-rate-limit/express-rate-limit) / framework equivalent |
| Password hashing | [bcrypt](https://github.com/kelektiv/node.bcrypt.js) / [argon2](https://github.com/ranisalt/node-argon2) |
| Secret management | [HashiCorp Vault](https://www.vaultproject.io/) / AWS Secrets Manager / GCP Secret Manager |
| File scanning | [ClamAV](https://www.clamav.net/) |
| Dependency scanning | [Snyk](https://snyk.io/) / `npm audit` / `pip audit` |
| DAST | [OWASP ZAP](https://www.zaproxy.org/) |
