# Test Strategy

Framework: Vitest 5 (`npm test`) with Supertest for HTTP-level checks. Type check: `npm run lint` (`tsc --noEmit`). Build: `npm run build`.

## Current tests (29)
| File | Covers |
|---|---|
| `server/auth/middleware.test.ts` | legacy header auth is opt-in and never in production |
| `server/middleware/tenantAuth.test.ts` | tenant guard ignores client user ids, 400/401/403/500 mapping, permission check, no internal error leakage |
| `server/portal/routes.test.ts` | demo reset refused in production |
| `src/components/employee/portalStore.test.ts` | policy scanner, flag/block modes, owner-only policy, alert review rights, job visibility and approval workflow, reminder tagging rules, private chats |

Note: vitest 5's `vi.fn().mockRejectedValue` leaves rejected promises unhandled; tests that need rejections use plain functions.

## Gaps (in priority order)
1. **Test database harness**: disposable PostgreSQL (or pg-mem) and a helper that applies `drizzle/*.sql` and seeds two tenants. Required for everything below.
2. **Cross-tenant isolation**: for every `/api/workspace` and `/api/finance/company` route, call it as a member of tenant A with tenant B's workspace and resource ids and expect 403/404.
3. **RBAC enforcement**: each permission code denied and allowed on its routes; role preview cannot mutate.
4. **HR workflows**: attendance uniqueness, leave approval transitions, payroll draft to approved to paid (illegal transitions, concurrent changes), clock-in/out rules.
5. **Finance maths**: loan schedules, rounding, duplicate payment protection.
6. **End-to-end**: Playwright for login, invitation acceptance, and the portal flows.
7. **CI**: run typecheck, tests and build on every push.
