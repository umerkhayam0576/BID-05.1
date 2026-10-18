# Architecture (as found, 2026-10-19)

## Stack
React 19 + Vite frontend (`src/`), Express + TypeScript backend (`server.ts`, `server/`), PostgreSQL through Drizzle ORM (`server/db`, `drizzle/`). Development without a real `DATABASE_URL` falls back to an in-memory mock store (`server/db/index.ts`). Production refuses to start without a database.

## Request pipeline
`server.ts` mounts routers under `/api`:
`/auth` (public), `/stripe`, and `/entities`, `/personal-finance`, `/ownership-legal`, `/portal`, `/workspace`, `/finance`, all behind `requireAuthentication`.

## Authentication
`server/auth/middleware.ts`: session cookie (hashed token in `app_user_sessions`) or signed bearer JWT (`AUTH_SECRET`, at least 32 characters). Legacy `x-user-id` header auth only when `NODE_ENV != production` and `ALLOW_DEV_HEADER_AUTH=true`.

## Authorization and tenancy
- Tenant = workspace (`app_memberships`: user, workspace, role, status).
- `server/auth/authorization.ts` `resolveAuthorizationContext(req, workspaceId)` verifies active membership, resolves the assigned RBAC role (falling back to the legacy membership role) and loads its permission codes. `assertPermission` throws `Permission denied: <code>`.
- Roles and permissions live in `app_roles`, `app_permissions`, `app_role_permissions`, `app_user_roles`; defaults are defined in `server/auth/workspaceRbac.ts`. Role previews pass a `previewRoleId` and are flagged `simulation`.
- `server/middleware/tenantAuth.ts` provides `requireWorkspaceAccess(permission?)` as route middleware (not mounted yet).
- Workspace routes call `resolveAuthorizationContext` + `assertPermission` inline. The workspace id is client-supplied and always re-checked against the caller's membership.

## Modules
| Area | Server | Client |
|---|---|---|
| Auth, invitations | `server/auth/routes.ts`, `workspace/routes.ts` | `src/components/auth` |
| People, departments, roles | `workspace/routes.ts` | `wealth/OrganizationSettings.tsx`, `PeopleManagement.tsx` |
| HR (employees, compensation, attendance, leave, payroll) | `workspace/routes.ts` (`/employees`, `/hr/*`) | `wealth/Workspace*.tsx`, `EmployeeHrSelfService.tsx` |
| Company finance and loans | `finance/routes.ts` | `views/CompanyFinanceGlView.tsx`, `LoanManagementView.tsx` |
| Personal finance | `personal-finance/routes.ts` | `components/finance` |
| Ownership/legal, entities | `ownership-legal`, `entity` | `wealth/*` |
| Employee-facing portals | HR self-service only | `views/EmployeePortalView.tsx`, `EmployeeRolePortal.tsx`, `employee/*` |

## Employee portal communications (demo)
`src/components/employee/portalStore.ts` is a self-contained store (localStorage) for reminders, notifications, job threads, internal chat, the message policy and security alerts. UI components never touch storage directly, so the store can be replaced by API calls. The server has `app_reminders` and `app_notifications` tables but no routes for them yet.

## Database
Schema: `server/db/app-schema.ts`. Migrations: `drizzle/0000`-`0007`. HR tables carry `workspace_id` and composite foreign keys `(id, workspace_id)` so a record cannot reference another tenant's employee.
