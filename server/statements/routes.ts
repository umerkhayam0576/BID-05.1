import { Router } from 'express'
import type { Request, Response } from 'express'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { attachmentsFor, getSettings, getStatement, listStatements, makeStatement, queueDeliveries, recipientsFor, saveSettings, StatementError } from './service'
import type { StatementRow } from './service'
import { monthName } from './figures'
import { emailConfigured } from '../jobs/email'

/** Monthly statements: the frozen record of each month, who it goes to, and a way to send it again. Mounted at /api/statements. */
export const statementRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new StatementError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new StatementError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new StatementError(403, 'Permission denied: staff only')
  return { workspaceId, ctx }
}
const mayView = (p: string[]) => ['finance.view', 'finance.manage'].some((c) => p.includes(c))

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof StatementError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  console.error('[statements]', message)
  return res.status(500).json({ error: fallback })
}

type Totals = { currencies: Array<{ currency: string; revenue: { total: string }; expenses: { total: string }; netResult: string }> }
const summary = (row: StatementRow) => ({
  id: row.id, period: row.period, label: monthName(row.period), hash: row.figuresHash, origin: row.origin, createdAt: row.createdAt, deliveries: row.deliveries,
  totals: (row.figures as Totals).currencies.map((c) => ({ currency: c.currency, revenue: c.revenue.total, expenses: c.expenses.total, netResult: c.netResult })),
})

statementRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!mayView(ctx.permissions)) throw new StatementError(403, 'Permission denied: finance.view')
    const rows = await listStatements(workspaceId)
    res.json({ canManage: ctx.permissions.includes('finance.manage'), emailConfigured: emailConfigured(), settings: await getSettings(workspaceId), recipients: await recipientsFor(workspaceId), statements: rows.map(summary) })
  } catch (error) { fail(res, error, 'Could not load the statements') }
})

statementRoutes.put('/settings', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!ctx.permissions.includes('finance.manage')) throw new StatementError(403, 'Permission denied: finance.manage')
    const { workspaceId: _ignored, ...body } = req.body ?? {}
    res.json({ settings: await saveSettings(workspaceId, ctx.userId, body), recipients: await recipientsFor(workspaceId) })
  } catch (error) { fail(res, error, 'Could not save the settings') }
})

// Make (if it does not exist yet) and send the statement for a finished month. Sending again re-sends the same frozen figures.
statementRoutes.post('/send', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!ctx.permissions.includes('finance.manage')) throw new StatementError(403, 'Permission denied: finance.manage')
    const period = typeof req.body?.period === 'string' ? req.body.period : ''
    const { statement, created } = await makeStatement(workspaceId, period, 'manual', ctx.userId)
    const to = await queueDeliveries(statement, { again: !created })
    await recordAudit(req, { workspaceId, action: 'statements.sent', entityType: 'monthly_statement', entityId: statement.id, after: { period, recipients: to.length, made: created } })
    res.status(created ? 201 : 200).json({ statement: summary(statement), queued: to.length, madeNow: created })
  } catch (error) { fail(res, error, 'Could not send the statement') }
})

statementRoutes.get('/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!mayView(ctx.permissions)) throw new StatementError(403, 'Permission denied: finance.view')
    const row = UUID.test(req.params.id) ? await getStatement(workspaceId, req.params.id) : null
    if (!row) throw new StatementError(404, 'Statement not found')
    res.json({ ...summary(row), figures: row.figures })
  } catch (error) { fail(res, error, 'Could not load the statement') }
})

for (const kind of ['pdf', 'csv'] as const) {
  statementRoutes.get(`/:id/${kind}`, async (req, res) => {
    try {
      const { workspaceId, ctx } = await context(req)
      if (!mayView(ctx.permissions)) throw new StatementError(403, 'Permission denied: finance.view')
      const row = UUID.test(req.params.id) ? await getStatement(workspaceId, req.params.id) : null
      if (!row) throw new StatementError(404, 'Statement not found')
      const files = await attachmentsFor(row)
      await recordAudit(req, { workspaceId, action: 'statements.downloaded', entityType: 'monthly_statement', entityId: row.id, after: { period: row.period, kind } })
      res.setHeader('Content-Type', kind === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8')
      res.setHeader('Content-Disposition', `attachment; filename="statement-${row.period}.${kind}"`)
      res.send(kind === 'pdf' ? files.pdf : files.csv)
    } catch (error) { fail(res, error, 'Could not make the file') }
  })
}
