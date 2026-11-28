# User Access & Account Security

**Applies to:** All web applications with user accounts — consumer apps, dashboards, admin panels, SaaS, internal tools  
**Layer:** Identity / Access Management  

---

## Key Principle

> The weakest link in most breaches is the user account.  
> Strong authentication, minimal permissions, and complete audit trails are non-negotiable.

---

## Define Your Roles

Refay Management's roles. Each company gets these system roles, and the permission codes behind them (for example `finance.manage`, `hr.salary.manage`) are checked on the server for every request. A company can adjust them under Team and access.

| Role | Typical Access |
|------|---------------|
| Guest / Unauthenticated | Sign-in, sign-up, password reset, the preview of an invitation link, and signed provider webhooks. Nothing else (the route sweep test enforces this) |
| `CLIENT` | Own projects and delivered files only; invoices and Pay now for their own client record |
| `EMPLOYEE` | Own tasks, time, leave and expenses; projects they are assigned to |
| `SALES` | Clients, leads, quotations and their own commissions |
| `HR` | People records, leave, attendance, offboarding. Cannot set pay |
| `FINANCE` | Accounts, invoices, payroll runs, payments, ledger, reports. Can set pay and pay payroll. Cannot manage people records |
| `ADMIN` | Day-to-day administration of the company, including inviting people and roles |
| `OWNER` | Everything in the company, including ownership, distributions and governance |
| Platform support | Time-limited, company-approved read access for diagnostics (`/api/support-access`); every grant is visible and revocable |
| Provider connections | Stripe, Plaid, mailboxes and payment feeds act through stored, encrypted connections, never through a person's login |

> **Principle of Least Privilege:** every role gets only the permissions it strictly needs to do its job.

---

## Threats & Mitigations

### U-1 · Account Takeover via Weak / Reused Password
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | Minimum 10 characters; the most common passwords, trivial patterns and a password containing the account's own e-mail name are refused (new, tested); scrypt hashing. No breached-password (HaveIBeenPwned) check yet. |
| **Threat** | A stolen or weak password (from this site or a credential breach elsewhere) lets someone log in as another user. |
| **Mitigation** | Enforce minimum password strength. Check new passwords against **HaveIBeenPwned** breached-password list. Offer or require MFA for all accounts. |

---

### U-2 · Admin / High-Privilege Account Takeover
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing |
| **Severity** | Critical |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | Two-step sign-in (authenticator-app code or one-time recovery code) is built for web and phone and is required for owner, admin and finance roles; in production the API refuses those users until it is set up (MFA_ENFORCEMENT, on by default in production). Remaining: restricting the admin area to a VPN/known IPs, new-device alerts, and hardware keys (WebAuthn). |
| **Threat** | An attacker who compromises an admin account can control all users, data, and settings. |
| **Mitigation** | **Mandatory MFA** for all admin / high-privilege accounts. Restrict admin panel to VPN or known internal IPs. Use separate, dedicated admin accounts — not the same account used for daily tasks. Alert on admin login from a new device or IP. |

---

### U-3 · Shared / Generic Accounts
| Field | Detail |
|-------|--------|
| **STRIDE** | Repudiation / Spoofing |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Every person has their own account, created through an invitation; integrations use provider connections, not people's logins. |
| **Threat** | Multiple people share one account, so no action can be attributed to an individual and audit trails are useless. |
| **Mitigation** | Every person gets their own individual account. Enforce this in the onboarding flow. Service-to-service calls use dedicated service accounts, not human accounts. Auto-logout on shared devices. |

---

### U-4 · No MFA / Weak Second Factor
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | TOTP (RFC 6238, tested against the published vectors) with 10 single-use recovery codes. Secrets are encrypted at rest, a code works once, 5 wrong codes lock the account for 15 minutes, and setup, failures, recovery use and changes are audited. WebAuthn is a possible later addition. |
| **Threat** | Password-only authentication is insufficient — passwords are routinely leaked, phished, or guessed. |
| **Mitigation** | Offer TOTP (Authenticator app) or hardware key (FIDO2/WebAuthn) as second factors. Prefer TOTP or WebAuthn over SMS (SMS is vulnerable to SIM-swap). Mandate MFA for admin, financial, or other high-risk roles. |

---

### U-5 · No Session Expiry / Session Fixation
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing / Info Disclosure |
| **Severity** | Medium |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | Server-side sessions, stored hashed, ended on logout, password change and reset; new "Sign out of all devices" (web and phone, tested). Lifetime is 7 days with no idle timeout, longer than the 15-minute access token the template suggests. The phone uses short access tokens with single-use refresh. |
| **Threat** | A session that never expires (or a fixed session ID) allows an attacker who obtains the token to use it indefinitely. |
| **Mitigation** | Access token expiry: 15 minutes. Refresh token expiry: 7 days (revocable). Regenerate session ID on login. Invalidate all sessions on password change or logout. Provide a "log out all devices" option. |

---

### U-6 · Permissive Role Assignment
| Field | Detail |
|-------|--------|
| **STRIDE** | Elevation of Privilege |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | New accounts have no company access until invited with a role. Duties are split (HR cannot set pay; Finance cannot manage people). Quarterly access reviews and removal on leaving are process steps, not enforced by the app. |
| **Threat** | Roles are assigned too broadly, or there is no process for removing access when a user's responsibilities change. |
| **Mitigation** | Review and audit role assignments quarterly. Remove access immediately on offboarding. Default new accounts to the lowest privilege role. Require approval for elevated role assignment. |

---

### U-7 · No Audit of Account / Permission Changes
| Field | Detail |
|-------|--------|
| **STRIDE** | Repudiation |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Invitations, role creation/changes, employee and pay changes and sign-ins are written to the audit trail with the acting user (`invitation.*`, `role.*`, `employee.created`, `compensation.recorded`, `auth.signed_in`). |
| **Threat** | Role or permission changes are made with no record of who approved them or when. |
| **Mitigation** | Log every role change, permission grant/revoke, and account create/delete with the acting user ID and timestamp. Send alerts to admin on privilege escalation. |

---

### U-8 · Account Enumeration
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | Medium |
| **Ticket** | — (no tracker configured) |
| **Status** | ⚠️ Partial |
| **Evidence** | Sign-in and password-reset answers are identical for known and unknown addresses and take equal time (tested). Sign-up answers "An account with that email already exists", which reveals registered addresses (limited to 20 per hour per address). Revisit with e-mail verification. |
| **Threat** | Different error messages on login ("user not found" vs "wrong password") or on password reset ("email not registered") allow an attacker to enumerate valid accounts. |
| **Mitigation** | Return the same generic message for all login failures ("Invalid username or password"). For password reset, always say "If this email is registered, a reset link has been sent." Add rate limiting to prevent enumeration via timing attacks. |

---

## Checklist

- [x] Every user has an individual account — no shared logins — _accounts are created through invitations_
- [ ] Passwords checked against HaveIBeenPwned on account creation / password change — _partial: common-password and own-name checks; no breached-password list_
- [ ] MFA available for all users; mandatory for admin / high-privilege roles — _done: authenticator-app codes + recovery codes; required for owner, admin and finance in production_
- [ ] Admin panel restricted to VPN or internal IPs — _open: no IP restriction for administrators_
- [ ] Access tokens expire after 15 min; refresh tokens are revocable — _not as specified: 7-day server-side session, revocable; phone uses short access tokens_
- [x] Session ID regenerated on login; all sessions invalidated on password change — _every sign-in is a fresh random token; all sessions ended on password change_
- [x] "Log out all devices" option available to users — _added: "Sign out of all devices"_
- [ ] Role assignments reviewed quarterly; access removed on offboarding — _process: set a review date and a leaving checklist_
- [x] All account and role changes logged with actor user ID + timestamp — _role and invitation changes are audited with the actor_
- [ ] Login / password-reset responses use identical messages to prevent enumeration — _partial: sign-up reveals registered addresses_

---

## Tools

| Purpose | Tool |
|---------|------|
| MFA (TOTP) | [Speakeasy](https://github.com/speakeasyjs/speakeasy) / [Otpauth](https://github.com/hectorm/otpauth) |
| MFA (WebAuthn) | [SimpleWebAuthn](https://simplewebauthn.dev/) |
| Breached password check | [HaveIBeenPwned API](https://haveibeenpwned.com/API/v3) |
| Identity provider | Auth0 / Keycloak / Cognito / Supabase Auth |
| Session management | `express-session` with Redis store / JWT with refresh token rotation |
