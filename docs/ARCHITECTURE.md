# Architecture (as found, 2026-10-19)

## Stack
React 19 + Vite frontend (`src/`), Express + TypeScript backend (`server.ts`, `server/`), PostgreSQL through Drizzle ORM (`server/db`, `drizzle/`). Development without a real `DATABASE_URL` falls back to an in-memory mock store (`server/db/index.ts`). Production refuses to start without a database.

## Request pipeline
`server.ts` mounts routers under `/api`:
`/auth` (public), `/stripe`, and `/entities`, `/personal-finance`, `/ownership-legal`, `/portal`, `/workspace`, `/finance`, `/comms`, `/groups`, `/projects`, `/sales`, all behind `requireAuthentication`.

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
| Projects, tasks, deliverables, client portal | `projects/routes.ts` | `projects/LiveProjects.tsx`, `projects/ClientProjectsPortal.tsx` |
| Sales leads, activities, quotations and approval | `sales/routes.ts` | `employee/live/LiveSales.tsx` |
| Group command center | `groups/routes.ts` | `wealth/GroupCommandCenter.tsx` |
| Employee-facing portals | HR self-service only | `views/EmployeePortalView.tsx`, `EmployeeRolePortal.tsx`, `employee/*` |

## Projects and client delivery
`server/projects/routes.ts` at `/api/projects`. Visibility is decided by `app_project_access` rows: `manager` and `member` for staff, `client` for client accounts (membership role `client`). Clients are served a different, smaller payload from the same endpoints, so internal data cannot leak by omission in the browser. State changes are explicit transitions with their own rules (who may do them, from which states) and are audited; conflicting concurrent changes resolve to one winner.

Sales leads and quotations are workspace scoped at `/api/sales`. `sales.manage` manages the pipeline and drafts quotations; every quotation requires `sales.quotes.approve` before it can be marked sent. Owner and Admin roles receive this permission by default; the legacy Manager membership maps to Admin permissions. Custom Manager roles must be granted the permission explicitly. Currency is selected per quotation and tax is not calculated.
Company finance can issue one manual invoice per accepted deliverable. The endpoint verifies workspace, project, active-client and acceptance scope; staff enter the amount, and the invoice uses the project quotation currency when available. `source_deliverable_id` and a workspace-scoped unique constraint prevent duplicate billing.

Deliverable version bytes are streamed to the private filesystem adapter in `server/projects/fileStorage.ts`; PostgreSQL stores opaque references, size, media type and SHA-256. Downloads repeat workspace/project authorization, and client users are restricted to the precise version handed over. `StorageProvider` is the seam for a future object-storage adapter; only the private filesystem adapter is implemented now. Its configured production volume must be durable, private, shared by app instances and backed up independently.

## Groups (multi-company owner)
`server/groups/routes.ts` at `/api/groups`. A group is a separate tenant-like entity with its own members; `app_group_companies` records each company's consent (pending, active, revoked). The overview reads each company's tables directly by workspace id but returns aggregates only, per currency. Group membership never creates workspace membership, so the existing workspace authorization is unchanged.

## Employee portal communications
Live: `server/communications/routes.ts` (mounted at `/api/comms`) provides reminders, notifications, team chat, the message policy and security alerts, all checked against the caller's membership of the requested workspace. UI: `src/components/employee/live/*` (polling every 5-20 s). The scanner is shared in `src/shared/messagePolicy.ts`.

Demo: `src/components/employee/portalStore.ts` is a browser-only store used by the read-only role preview and by client job threads, which are not yet on the server.

## Database
Schema: `server/db/app-schema.ts`. Historical migrations: `drizzle/0000`-`0007`; additive upgrades for deliverable storage, sales quotations and deliverable invoicing are in `database/deliverable_file_storage_upgrade.sql`, `database/sales_quotes_upgrade.sql` and `database/invoice_deliverable_upgrade.sql`. HR tables carry `workspace_id` and composite foreign keys `(id, workspace_id)` so a record cannot reference another tenant's employee.
