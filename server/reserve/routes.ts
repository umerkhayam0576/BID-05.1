import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { financeAccounts, reserveDrawdowns } from '../db/app-schema'
import { ApprovalError } from '../approvals/engine'
import { configureReserve, depositToReserve, recentReserveMovements, requestDrawdown, reserveStatus } from './service'

/** The emergency (reserve) fund. Mounted at /api/reserve. */
export const reserveRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ApprovalError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ApprovalError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new ApprovalError(403, 'Permission denied: staff only')
  return { workspaceId, ctx, actor: { userId: ctx.userId, role: ctx.role.code, req } }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

const mayView = (permissions: string[]) => ['finance.view', 'finance.manage'].some((p) => permissions.includes(p))

reserveRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!mayView(ctx.permissions)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const canManage = ctx.permissions.includes('finance.manage')
    const accounts = await db.select({ id: financeAccounts.id, name: financeAccounts.name, currency: financeAccounts.currency, currentBalance: financeAccounts.currentBalance })
      .from(financeAccounts).where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
    const status = await reserveStatus(workspaceId)
    if (!status) return res.json({ configured: false, canManage, accounts })
    const drawdowns = await db.select().from(reserveDrawdowns).where(eq(reserveDrawdowns.workspaceId, workspaceId)).orderBy(desc(reserveDrawdowns.createdAt)).limit(20)
    const movements = status.account ? await recentReserveMovements(workspaceId, status.account.id) : []
    return res.json({
      configured: true, canManage, accounts, band: status.band,
      account: status.account ? { id: status.account.id, name: status.account.name, currency: status.account.currency, balance: status.account.currentBalance } : null,
      targetMonths: status.fund.targetMonths, minimumMonths: status.fund.minimumMonths, monthlyCostOverride: status.fund.monthlyCostOverride,
      ...('monthlyCost' in status ? { monthlyCost: status.monthlyCost, costSource: status.costSource, computedMonthlyCost: status.computedMonthlyCost, targetAmount: status.targetAmount, minimumAmount: status.minimumAmount, shortfall: status.shortfall, coverageMonths: status.coverageMonths } : {}),
      drawdowns, movements,
    })
  } catch (error) { return fail(res, error, 'Could not load the reserve fund') }
})

reserveRoutes.put('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const { before, after, account } = await configureReserve({ workspaceId, userId: ctx.userId, body: req.body ?? {} })
    await recordAudit(req, { workspaceId, action: 'reserve.configured', entityType: 'reserve_fund', before: before ? { accountId: before.accountId, targetMonths: before.targetMonths, minimumMonths: before.minimumMonths } : undefined, after: { accountId: after.accountId, accountName: account.name, targetMonths: after.targetMonths, minimumMonths: after.minimumMonths, monthlyCostOverride: after.monthlyCostOverride } })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not save the reserve fund') }
})

reserveRoutes.post('/deposit', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    return res.status(201).json(await depositToReserve({ workspaceId, userId: ctx.userId, body: req.body ?? {} }))
  } catch (error) { return fail(res, error, 'Could not add to the reserve fund') }
})

reserveRoutes.post('/drawdowns', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    return res.status(201).json(await requestDrawdown({ workspaceId, actor, body: req.body ?? {} }))
  } catch (error) { return fail(res, error, 'Could not submit the request') }
})
