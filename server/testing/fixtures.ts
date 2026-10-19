import jwt from 'jsonwebtoken'
import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { initializeWorkspaceRbac } from '../auth/workspaceRbac'
import { employeeCompensation, employees, memberships, roles, userRoles, users, workspaces } from '../db/app-schema'

/** Refuses to run against anything but the disposable test database. */
export function assertTestDatabase() {
  const url = process.env.DATABASE_URL || ''
  if (!/127\.0\.0\.1:\d+\/bidexact_test$/.test(url)) {
    throw new Error('Refusing to run integration tests: DATABASE_URL is not the disposable test database')
  }
}

export type RoleCode = 'OWNER' | 'ADMIN' | 'HR' | 'FINANCE' | 'EMPLOYEE' | 'SALES' | 'CLIENT'

export interface TestUser { id: string; token: string; role: RoleCode; employeeId?: string }
export interface TestTenant { id: string; users: Record<string, TestUser> }

export function tokenFor(userId: string): string {
  return jwt.sign({ sub: userId }, process.env.AUTH_SECRET as string, { expiresIn: '1h' })
}

let counter = 0
const unique = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++counter}`

async function createUser(label: string) {
  const [user] = await db.insert(users).values({ email: `${unique(label)}@test.local`, displayName: label }).returning({ id: users.id })
  return user.id as string
}

/** Creates a company with RBAC defaults and one user per requested role (the first OWNER owns the workspace). */
export async function createTenant(name: string, members: Record<string, RoleCode>): Promise<TestTenant> {
  assertTestDatabase()
  const ownerEntry = Object.entries(members).find(([, role]) => role === 'OWNER')
  if (!ownerEntry) throw new Error('A tenant needs an OWNER')
  const ownerId = await createUser(ownerEntry[0])

  const [workspace] = await db.insert(workspaces).values({ name, slug: unique(name.toLowerCase().replace(/\W+/g, '-')), createdByUserId: ownerId }).returning({ id: workspaces.id })
  const workspaceId = workspace.id as string
  await db.transaction(async (tx: any) => { await initializeWorkspaceRbac(tx, workspaceId, ownerId) })

  const result: Record<string, TestUser> = {}
  for (const [label, role] of Object.entries(members)) {
    const userId = label === ownerEntry[0] ? ownerId : await createUser(label)
    await db.insert(memberships).values({ workspaceId, userId, role: role.toLowerCase() }).onConflictDoNothing()
    const [roleRow] = await db.select({ id: roles.id }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.code, role))).limit(1)
    if (!roleRow) throw new Error(`Role ${role} was not seeded for ${name}`)
    await db.insert(userRoles).values({ workspaceId, userId, roleId: roleRow.id }).onConflictDoNothing()
    result[label] = { id: userId, token: tokenFor(userId), role }
  }
  return { id: workspaceId, users: result }
}

/** Links a user to an employee record (needed for self-service features). */
export async function createEmployee(tenant: TestTenant, label: string, options: { linkUser?: boolean; name?: string; compensation?: { month: string; amount: string; currency: string } } = {}) {
  const user = tenant.users[label]
  const [employee] = await db.insert(employees).values({
    workspaceId: tenant.id,
    userId: options.linkUser === false ? null : user?.id,
    name: options.name ?? label,
    employeeNumber: unique('E'),
  }).returning({ id: employees.id })
  if (options.compensation) {
    await db.insert(employeeCompensation).values({
      workspaceId: tenant.id,
      employeeId: employee.id,
      effectiveMonth: `${options.compensation.month}-01`,
      grossAmount: options.compensation.amount,
      currency: options.compensation.currency,
      payFrequency: 'monthly',
      createdByUserId: tenant.users[label]?.id ?? 'test',
    })
  }
  if (user) user.employeeId = employee.id as string
  return employee.id as string
}

export const bearer = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` })
