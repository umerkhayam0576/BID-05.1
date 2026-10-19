import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { distributionLines, distributions, financeAccounts, users } from '../db/app-schema'
import { ApprovalError, cancelRequest, runExecution } from '../approvals/engine'
import { buildApprovalRecord, canReadRecord } from '../approvals/record'
import { proposeDistribution } from './service'

/** Partner distributions. Mounted at /api/distributions. */
export const distributionRoutes = Router()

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
const seesAll = (ctx: AuthorizationContext) => ['finance.view', 'finance.manage', 'governance.manage', 'security.audit'].some((p) => ctx.permissions.includes(p))
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

// Partners see the distributions they receive a share of; finance and governance see all.
distributionRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const all = await db.select().from(distributions).where(eq(distributions.workspaceId, workspaceId)).orderBy(desc(distributions.createdAt)).limit(200) as Array<typeof distributions.$inferSelect>
    const lines = all.length ? await db.select().from(distributionLines).where(inArray(distributionLines.distributionId, all.map((d) => d.id))) as Array<typeof distributionLines.$inferSelect> : []
    const visible = all.filter((d) => seesAll(ctx) || d.requesterUserId === ctx.userId || lines.some((l) => l.distributionId === d.id && l.partnerUserId === ctx.userId))
    const names = lines.length ? await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, Array.from(new Set(lines.map((l) => l.partnerUserId))))) as Array<{ id: string; name: string }> : []
    return res.json({ distributions: visible.map((d) => ({ ...d, lines: lines.filter((l) => l.distributionId === d.id).map((l) => ({ ...l, partnerName: names.find((n) => n.id === l.partnerUserId)?.name ?? null })) })) })
  } catch (error) { return fail(res, error, 'Could not load distributions') }
})

distributionRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    if (!(ctx.permissions.includes('finance.manage') || ctx.permissions.includes('governance.manage'))) throw new ApprovalError(403, 'Permission denied: only finance or governance managers can propose a distribution')
    return res.status(201).json(await proposeDistribution({ workspaceId, actor, body: req.body ?? {} }))
  } catch (error) { return fail(res, error, 'Could not submit the distribution') }
})

distributionRoutes.post('/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const [row] = await db.select().from(distributions).where(and(eq(distributions.id, idParam(req.params.id)), eq(distributions.workspaceId, workspaceId))).limit(1)
    if (!row || !row.approvalRequestId) throw new ApprovalError(404, 'Not found')
    if (row.status !== 'pending') throw new ApprovalError(409, `A distribution that is ${row.status} cannot be cancelled`)
    await cancelRequest({ workspaceId, requestId: row.approvalRequestId, actorUserId: ctx.userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel') }
})

distributionRoutes.put('/:id/account', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const [row] = await db.select().from(distributions).where(and(eq(distributions.id, idParam(req.params.id)), eq(distributions.workspaceId, workspaceId))).limit(1)
    if (!row) throw new ApprovalError(404, 'Not found')
    if (row.status === 'paid') throw new ApprovalError(409, 'This distribution has already been paid')
    if (['rejected', 'cancelled', 'needs_revision'].includes(row.status)) throw new ApprovalError(409, `This distribution is ${row.status.replace('_', ' ')}`)
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : ''
    if (!UUID.test(accountId)) throw new ApprovalError(400, 'Choose an account')
    const [account] = await db.select().from(financeAccounts).where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
    if (!account || account.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
    if (account.currency !== row.currency) throw new ApprovalError(400, `That account holds ${account.currency}, but the distribution is in ${row.currency}`)
    await db.update(distributions).set({ accountId, updatedAt: new Date() }).where(eq(distributions.id, row.id))
    await recordAudit(req, { workspaceId, action: 'distribution.account_chosen', entityType: 'distribution', entityId: row.id, actorRole: actor.role, after: { accountId }, correlationId: row.approvalRequestId })
    let paid = false
    if (row.status === 'approved' && row.approvalRequestId) paid = Boolean(await runExecution(row.approvalRequestId, actor).catch(() => null))
    return res.json({ accountId, paid })
  } catch (error) { return fail(res, error, 'Could not set the account') }
})

distributionRoutes.get('/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const [row] = await db.select().from(distributions).where(and(eq(distributions.id, idParam(req.params.id)), eq(distributions.workspaceId, workspaceId))).limit(1)
    const approval = row?.approvalRequestId ? await buildApprovalRecord(workspaceId, row.approvalRequestId) : null
    const lines = row ? await db.select().from(distributionLines).where(eq(distributionLines.distributionId, row.id)) as Array<typeof distributionLines.$inferSelect> : []
    const isPartner = lines.some((l) => l.partnerUserId === ctx.userId)
    if (!row || !approval || !(canReadRecord(approval, ctx.userId, ctx.permissions) || isPartner)) throw new ApprovalError(404, 'Not found')
    return res.json({ distribution: row, lines, approval })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})
