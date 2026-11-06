# Frontend Security

**Applies to:** Any SPA or server-rendered web UI (React, Vue, Angular, Next.js, Svelte, etc.)  
**Layer:** Presentation / Client  

---

## Key Principle

> The frontend is **untrusted client code**.  
> Every security decision must be enforced on the backend API.  
> Hiding a button or a route in the UI is UX, not security.

---

## Threats & Mitigations

### F-1 · Cross-Site Scripting (XSS)
| Field | Detail |
|-------|--------|
| **STRIDE** | Tampering / Info Disclosure |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | React escapes output by default. The one `dangerouslySetInnerHTML` (loan alert e-mail preview) was fed unescaped loan data: fixed, every value from a loan record is now HTML-escaped (`loanNotificationService.ts`, test `loanNotificationService.test.ts`). The print window for reports escapes every value. The page CSP allows only own scripts plus the page's own inline script by hash, no `eval`, `object-src 'none'` (test `securityAudit.int.test.ts`). `style-src` keeps `'unsafe-inline'` because the UI library writes style attributes. |
| **Threat** | A malicious script injected into the page runs in a user's browser, stealing their session token or performing actions on their behalf. |
| **Mitigation** | Never use `dangerouslySetInnerHTML` (React) or `v-html` (Vue) with user-supplied data. Sanitize all dynamic HTML with **DOMPurify**. Enforce a strict **Content-Security-Policy (CSP)** header. |

---

### F-2 · Auth Token Stored in localStorage / sessionStorage
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | The session is an HttpOnly, SameSite=Lax cookie (Secure in production) and the token is never in a response body (tested). FOUND AND FIXED: the "Payment & API Keys" panel saved Stripe secret and webhook keys in `localStorage`. It is now a read-only status view and clears the old browser key on load. The phone app keeps tokens in the device secure store (`secureTokenStore.ts`). |
| **Threat** | Any XSS vulnerability can read a JWT or session token stored in `localStorage`, leading to full account takeover. |
| **Mitigation** | Store all auth tokens in **HttpOnly, Secure, SameSite=Strict cookies** only. Never store secrets in `localStorage` or `sessionStorage`. |

---

### F-3 · Clickjacking
| Field | Detail |
|-------|--------|
| **STRIDE** | Tampering |
| **Severity** | Medium |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | `X-Frame-Options: DENY` on every response and CSP `frame-ancestors 'none'` on the page (tested). |
| **Threat** | The app is loaded in a hidden `<iframe>` on an attacker-controlled page. Users are tricked into clicking UI elements that perform unintended actions. |
| **Mitigation** | Set `X-Frame-Options: DENY` on all responses, or `Content-Security-Policy: frame-ancestors 'none'`. |

---

### F-4 · Secrets / API Keys in Frontend Bundle
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | No `VITE_*` secret and no key defined into the bundle. FOUND AND FIXED: the key-entry panel and its demo `sk_test_…` / `whsec_…` sample strings were in the browser bundle; removed. A scan of the production build finds no secret-shaped string. Gitleaks now runs in CI over the whole history. |
| **Threat** | API keys, internal endpoint URLs, or environment secrets are visible to anyone who inspects the compiled JS bundle. |
| **Mitigation** | No secrets in frontend source code or public environment variables (e.g. `VITE_*`, `NEXT_PUBLIC_*`, `REACT_APP_*`). All secrets stay on the backend. Run **Gitleaks** in CI to prevent accidental commits. |

---

### F-5 · Client-Side-Only Access Control
| Field | Detail |
|-------|--------|
| **STRIDE** | Elevation of Privilege |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Every API route is checked on the server. `routeSweep.int.test.ts` calls every registered route signed out (must be 401) and as a member of another company aimed at the victim company (must never succeed). Roles and permissions come from the database (`resolveAuthorizationContext`), never from the request. |
| **Threat** | Hiding admin-only UI elements does not stop a user from calling those API routes directly with `curl` or browser DevTools. |
| **Mitigation** | Enforce all permissions on the **backend API** (RBAC/ABAC middleware on every route). Frontend UI hiding is for UX only. |

---

### F-6 · Third-Party Script Supply-Chain Attack
| Field | Detail |
|-------|--------|
| **STRIDE** | Tampering |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | No third-party script tags. The page loads two Google Fonts stylesheets (CSS only; `script-src` stays own-origin); self-hosting them would remove the last third-party request. `npm audit --omit=dev`: 0 vulnerabilities after removing two unused packages (one critical) and applying `npm audit fix`. 4 moderate advisories remain in the dev-only `drizzle-kit` toolchain (never shipped). The phone app has 3 high and 25 moderate advisories in the Expo/Jest toolchain: review at store build. |
| **Threat** | A compromised CDN or npm package injects malicious code into your frontend that runs for all users. |
| **Mitigation** | Use **Subresource Integrity (SRI)** on CDN scripts. Pin dependency versions. Run **Snyk** or `npm audit` in CI. Prefer self-hosting critical scripts. |

---

### F-7 · Open Redirect
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing |
| **Severity** | Medium |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | No `?next=` / `?redirect=` handling. Phone links from the server are opened only if they are `tel:` links (`src/utils/safeLink.ts`). The bank-link return address is checked by `safeRedirect`; OAuth returns use a fixed `APP_URL` plus a one-time state. |
| **Threat** | A login or redirect flow that follows a user-supplied URL can be abused to redirect users to a phishing site after login. |
| **Mitigation** | Validate redirect targets against an allowlist of your own domains. Never redirect to an arbitrary URL from a `?next=` or `?redirect=` parameter. |

---

## Checklist

- [x] No `dangerouslySetInnerHTML` / `v-html` with unsanitized input — DOMPurify in place — _one use, now escaped at the source; no sanitiser library needed_
- [x] Auth tokens stored in HttpOnly cookies only — not in `localStorage` — _HttpOnly session cookie; nothing secret in browser storage_
- [x] `X-Frame-Options: DENY` or CSP `frame-ancestors 'none'` confirmed — _both present (tested)_
- [x] No API keys or secrets in frontend env variables or source code — _bundle scanned; key-entry panel removed_
- [x] Gitleaks / secret scanning running in CI — _added to CI: Gitleaks over the whole history_
- [x] Backend RBAC enforced on every protected route (see [backend/security.md](../backend/security.md)) — _enforced on the server; sweep test_
- [x] SRI hashes added to all CDN script tags — _no external scripts_
- [x] Redirect targets validated against an allowlist — _no redirect parameters; phone links restricted to `tel:`_

---

## Tools

| Purpose | Tool |
|---------|------|
| XSS sanitization | [DOMPurify](https://github.com/cure53/DOMPurify) |
| Secret scanning | [Gitleaks](https://github.com/gitleaks/gitleaks) |
| Dependency scanning | [Snyk](https://snyk.io/) / `npm audit` |
| DAST / XSS fuzzing | [OWASP ZAP](https://www.zaproxy.org/) |
| Linting security rules | [ESLint security plugin](https://github.com/eslint-community/eslint-plugin-security) |
| CSP generator | [CSP Evaluator](https://csp-evaluator.withgoogle.com/) |
