import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { agreements, bidRfis, bids } from '../db/app-schema'

/** The bid tracker: bids being estimated, and the RFIs raised while estimating them. Both are addressed by their per-company number. */
export const bidTrackerRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BID_STATUSES = ['active', 'submitted', 'under_review', 'awarded', 'lost']
const OPEN_BID_STATUSES = ['active', 'submitted', 'under_review']
const RFI_STATUSES = ['awaiting_response', 'draft_ready', 'under_review', 'resolved']
const PRIORITIES = ['critical', 'high', 'medium', 'low']

class BidError extends Error { constructor(public status: number, message: string) { super(message) } }

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new BidError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new BidError(403, 'Active workspace membership required')
  return { workspaceId, ctx: await resolveAuthorizationContext(req, workspaceId) }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof BidError) return res.status(error.status).json({ error: error.message })
  if (error instanceof Error && error.message === 'Authentication required') return res.status(401).json({ error: error.message })
  if (error instanceof Error && (error.message.startsWith('Permission denied') || error.message === 'Active workspace membership required')) return res.status(403).json({ error: error.message })
  console.error('[bid-tracker]', fallback, error instanceof Error ? error.message : error)
  return res.status(500).json({ error: fallback })
}

function text(value: unknown, label: string, max: number, required = false): string | null {
  if (value == null || value === '') {
    if (required) throw new BidError(400, `${label} is required`)
    return null
  }
  if (typeof value !== 'string') throw new BidError(400, `${label} must be text`)
  const trimmed = value.trim()
  if (required && !trimmed) throw new BidError(400, `${label} is required`)
  if (trimmed.length > max) throw new BidError(400, `${label} is too long`)
  return trimmed || null
}

function amount(value: unknown, label: string, { allowZero = true } = {}): string {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || (!allowZero && number === 0) || number > 1e11) throw new BidError(400, `${label} must be a valid amount`)
  return number.toFixed(2)
}

function percent(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) throw new BidError(400, `${label} must be a whole number from 0 to 100`)
  return value
}

function date(value: unknown, label: string): string | null {
  if (value == null || value === '') return null
  const day = typeof value === 'string' ? value.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw new BidError(400, `${label} must be a valid YYYY-MM-DD date`)
  return day
}

function currency(value: unknown): string {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (!/^[A-Z]{3}$/.test(code)) throw new BidError(400, 'currency must be a 3-letter code')
  return code
}

function number(value: unknown, label: string): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) throw new BidError(404, `${label} not found`)
  return n
}

function oneOf(value: unknown, allowed: string[], label: string): string {
  if (typeof value !== 'string' || !allowed.includes(value)) throw new BidError(400, `Invalid ${label}`)
  return value
}

type Bid = typeof bids.$inferSelect
type Rfi = typeof bidRfis.$inferSelect

const bidView = (b: Bid) => ({
  number: b.bidNumber, title: b.title, divisionScope: b.divisionScope, clientName: b.clientName, amount: b.amount, currency: b.currency,
  dueDate: b.dueDate, status: b.status, winPercent: b.winPercent, takeoffProgress: b.takeoffProgress, rfiBlocker: b.rfiBlocker,
  specValidated: b.specValidated, estimator: b.estimator, notes: b.notes, createdAt: b.createdAt,
})

const rfiView = (r: Rfi, bidNumbers: Map<string, number>) => ({
  number: r.rfiNumber, year: r.createdAt.getUTCFullYear(), title: r.title, description: r.description, clientName: r.clientName, projectName: r.projectName,
  assignedTo: r.assignedTo, priority: r.priority, status: r.status, csiDivision: r.csiDivision, deltaCost: r.deltaCost, deltaTonnage: r.deltaTonnage,
  dueDate: r.dueDate, linkedBidNumber: r.linkedBidId ? bidNumbers.get(r.linkedBidId) ?? null : null, resolvedNote: r.resolvedNote,
  resolvedAt: r.resolvedAt, deltaApplied: !!r.deltaAppliedAt, createdAt: r.createdAt,
})

/** Numbers come from the company's own sequence, taken under a lock so two people adding at once never get the same number. */
async function nextNumber(tx: typeof db, workspaceId: string, kind: 'bid' | 'rfi'): Promise<number> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${kind}:${workspaceId}`}))`)
  const column = kind === 'bid' ? bids.bidNumber : bidRfis.rfiNumber
  const table = kind === 'bid' ? bids : bidRfis
  const [row] = await tx.select({ next: sql<number>`coalesce(max(${column}), 0) + 1` }).from(table).where(eq(table.workspaceId, workspaceId))
  return Number(row.next)
}

async function loadBid(workspaceId: string, bidNumber: number): Promise<Bid> {
  const [bid] = await db.select().from(bids).where(and(eq(bids.workspaceId, workspaceId), eq(bids.bidNumber, bidNumber))).limit(1)
  if (!bid) throw new BidError(404, 'Bid not found')
  return bid
}

bidTrackerRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'sales.view')
    const bidRows: Bid[] = await db.select().from(bids).where(eq(bids.workspaceId, workspaceId)).orderBy(desc(bids.bidNumber)).limit(1000)
    const rfiRows: Rfi[] = await db.select().from(bidRfis).where(eq(bidRfis.workspaceId, workspaceId)).orderBy(desc(bidRfis.rfiNumber)).limit(1000)
    const bidNumbers = new Map<string, number>(bidRows.map((b) => [b.id, b.bidNumber]))
    const today = new Date().toISOString().slice(0, 10)

    const pipeline = new Map<string, number>()
    for (const b of bidRows) if (OPEN_BID_STATUSES.includes(b.status)) pipeline.set(b.currency, (pipeline.get(b.currency) ?? 0) + Number(b.amount))
    const open = rfiRows.filter((r) => r.status !== 'resolved')
    const turns = rfiRows.filter((r) => r.resolvedAt).map((r) => (r.resolvedAt!.getTime() - r.createdAt.getTime()) / 3_600_000)
    const won = bidRows.filter((b) => b.status === 'awarded').length
    const monthKey = (d: Date) => `${d.getUTCFullYear()}-${d.getUTCMonth()}`
    const now = new Date()
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    const addedIn = (key: string) => bidRows.filter((b) => monthKey(b.createdAt) === key).reduce((sum, b) => sum + Number(b.amount), 0)
    const addedThisMonth = addedIn(monthKey(now))
    const addedLastMonth = addedIn(monthKey(lastMonth))
    const agreementRows = await db.select({ title: agreements.title, agreementType: agreements.agreementType, status: agreements.status }).from(agreements).where(eq(agreements.workspaceId, workspaceId))
    const masterContracts = agreementRows.filter((a: { title: string; agreementType: string; status: string }) => ['signed', 'active'].includes(a.status) && /master|msa/i.test(`${a.agreementType} ${a.title}`)).length
    const lost = bidRows.filter((b) => b.status === 'lost').length

    res.json({
      canManage: ctx.permissions.includes('sales.manage'),
      bids: bidRows.map(bidView),
      rfis: rfiRows.map((r) => rfiView(r, bidNumbers)),
      summary: {
        pipeline: [...pipeline.entries()].map(([currencyCode, total]) => ({ currency: currencyCode, total })),
        submittedCount: bidRows.filter((b) => b.status === 'submitted' || b.status === 'under_review').length,
        bidsTracked: bidRows.length,
        openRfis: open.length,
        overdueRfis: open.filter((r) => r.dueDate && r.dueDate < today).length,
        averageRfiTurnHours: turns.length ? Math.round((turns.reduce((a, b) => a + b, 0) / turns.length) * 10) / 10 : null,
        winRatePercent: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : null,
        pipelineMomPercent: addedLastMonth > 0 ? Math.round(((addedThisMonth - addedLastMonth) / addedLastMonth) * 1000) / 10 : null,
        activeClients: new Set(bidRows.filter((b) => OPEN_BID_STATUSES.includes(b.status)).map((b) => b.clientName.trim().toLowerCase())).size,
        masterContracts,
      },
    })
  } catch (error) {
    fail(res, error, 'Could not load the bid tracker')
  }
})

bidTrackerRoutes.post('/bids', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'sales.manage')
    const body = req.body ?? {}
    const status = body.status == null ? 'active' : oneOf(body.status, BID_STATUSES, 'status')
    const values = {
      workspaceId,
      title: text(body.title, 'Title', 200, true)!,
      divisionScope: text(body.divisionScope, 'Scope', 200),
      clientName: text(body.clientName, 'Client', 160, true)!,
      amount: amount(body.amount, 'Amount'),
      currency: currency(body.currency ?? 'USD'),
      dueDate: date(body.dueDate, 'Due date'),
      status,
      winPercent: body.winPercent == null ? 50 : percent(body.winPercent, 'Win chance'),
      estimator: text(body.estimator, 'Estimator', 120),
      notes: text(body.notes, 'Notes', 2000),
      createdByUserId: ctx.userId,
    }
    const created = await db.transaction(async (tx: typeof db) => {
      const bidNumber = await nextNumber(tx, workspaceId, 'bid')
      const [row] = await tx.insert(bids).values({ ...values, bidNumber }).returning()
      return row as Bid
    })
    await recordAudit(req, { workspaceId, action: 'bid.created', entityType: 'bid', entityId: created.id, after: { number: created.bidNumber, title: created.title, amount: created.amount, currency: created.currency } })
    res.status(201).json(bidView(created))
  } catch (error) {
    fail(res, error, 'Could not add the bid')
  }
})

bidTrackerRoutes.patch('/bids/:number', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'sales.manage')
    const existing = await loadBid(workspaceId, number(req.params.number, 'Bid'))
    const body = req.body ?? {}
    const patch: Partial<typeof bids.$inferInsert> = { updatedAt: new Date() }
    if ('title' in body) patch.title = text(body.title, 'Title', 200, true)!
    if ('divisionScope' in body) patch.divisionScope = text(body.divisionScope, 'Scope', 200)
    if ('clientName' in body) patch.clientName = text(body.clientName, 'Client', 160, true)!
    if ('amount' in body) patch.amount = amount(body.amount, 'Amount')
    if ('currency' in body) patch.currency = currency(body.currency)
    if ('dueDate' in body) patch.dueDate = date(body.dueDate, 'Due date')
    if ('status' in body) patch.status = oneOf(body.status, BID_STATUSES, 'status')
    if ('winPercent' in body) patch.winPercent = percent(body.winPercent, 'Win chance')
    if ('takeoffProgress' in body) patch.takeoffProgress = percent(body.takeoffProgress, 'Takeoff progress')
    if ('specValidated' in body) {
      if (typeof body.specValidated !== 'boolean') throw new BidError(400, 'specValidated must be true or false')
      patch.specValidated = body.specValidated
    }
    if ('rfiBlocker' in body) patch.rfiBlocker = text(body.rfiBlocker, 'RFI blocker', 300)
    if ('estimator' in body) patch.estimator = text(body.estimator, 'Estimator', 120)
    if ('notes' in body) patch.notes = text(body.notes, 'Notes', 2000)
    const [updated] = await db.update(bids).set(patch).where(eq(bids.id, existing.id)).returning()
    await recordAudit(req, { workspaceId, action: 'bid.updated', entityType: 'bid', entityId: existing.id, before: { status: existing.status, amount: existing.amount }, after: { status: updated.status, amount: updated.amount } })
    res.json(bidView(updated as Bid))
  } catch (error) {
    fail(res, error, 'Could not update the bid')
  }
})

bidTrackerRoutes.post('/rfis', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'sales.manage')
    const body = req.body ?? {}
    let linkedBidId: string | null = null
    const linkedNumbers = new Map<string, number>()
    if (body.linkedBidNumber != null && body.linkedBidNumber !== '') {
      const linked = await loadBid(workspaceId, number(body.linkedBidNumber, 'Bid'))
      linkedBidId = linked.id
      linkedNumbers.set(linked.id, linked.bidNumber)
    }
    const values = {
      workspaceId,
      title: text(body.title, 'Subject', 200, true)!,
      description: text(body.description, 'Description', 5000) ?? '',
      clientName: text(body.clientName, 'Client', 160, true)!,
      projectName: text(body.projectName, 'Project', 200, true)!,
      assignedTo: text(body.assignedTo, 'Assigned to', 120),
      priority: body.priority == null ? 'medium' : oneOf(body.priority, PRIORITIES, 'priority'),
      csiDivision: text(body.csiDivision, 'CSI division', 120),
      deltaCost: body.deltaCost == null || body.deltaCost === '' ? '0.00' : amount(body.deltaCost, 'Cost impact'),
      deltaTonnage: body.deltaTonnage == null || body.deltaTonnage === '' ? '0.00' : amount(body.deltaTonnage, 'Steel tonnage change'),
      dueDate: date(body.dueDate, 'Due date'),
      linkedBidId,
      createdByUserId: ctx.userId,
    }
    const created = await db.transaction(async (tx: typeof db) => {
      const rfiNumber = await nextNumber(tx, workspaceId, 'rfi')
      const [row] = await tx.insert(bidRfis).values({ ...values, rfiNumber }).returning()
      return row as Rfi
    })
    await recordAudit(req, { workspaceId, action: 'bid_rfi.created', entityType: 'bid_rfi', entityId: created.id, after: { number: created.rfiNumber, title: created.title, priority: created.priority } })
    res.status(201).json(rfiView(created, linkedNumbers))
  } catch (error) {
    fail(res, error, 'Could not add the RFI')
  }
})

async function loadRfi(workspaceId: string, rfiNumber: number): Promise<Rfi> {
  const [rfi] = await db.select().from(bidRfis).where(and(eq(bidRfis.workspaceId, workspaceId), eq(bidRfis.rfiNumber, rfiNumber))).limit(1)
  if (!rfi) throw new BidError(404, 'RFI not found')
  return rfi as Rfi
}

bidTrackerRoutes.patch('/rfis/:number', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'sales.manage')
    const existing = await loadRfi(workspaceId, number(req.params.number, 'RFI'))
    const body = req.body ?? {}
    const patch: Partial<typeof bidRfis.$inferInsert> = { updatedAt: new Date() }
    if ('status' in body) {
      patch.status = oneOf(body.status, RFI_STATUSES, 'status')
      patch.resolvedAt = patch.status === 'resolved' ? existing.resolvedAt ?? new Date() : null
      if (patch.status !== 'resolved' && !('resolvedNote' in body)) patch.resolvedNote = null
    }
    if ('resolvedNote' in body) patch.resolvedNote = text(body.resolvedNote, 'Note', 1000)
    if ('priority' in body) patch.priority = oneOf(body.priority, PRIORITIES, 'priority')
    if ('assignedTo' in body) patch.assignedTo = text(body.assignedTo, 'Assigned to', 120)
    if ('title' in body) patch.title = text(body.title, 'Subject', 200, true)!
    if ('description' in body) patch.description = text(body.description, 'Description', 5000) ?? ''
    if ('csiDivision' in body) patch.csiDivision = text(body.csiDivision, 'CSI division', 120)
    if ('deltaCost' in body) {
      if (existing.deltaAppliedAt) throw new BidError(409, 'The cost impact was already applied to the bid and cannot be changed')
      patch.deltaCost = amount(body.deltaCost, 'Cost impact')
    }
    if ('deltaTonnage' in body) {
      if (existing.deltaAppliedAt) throw new BidError(409, 'The cost impact was already applied to the bid and cannot be changed')
      patch.deltaTonnage = amount(body.deltaTonnage, 'Steel tonnage change')
    }
    if ('dueDate' in body) patch.dueDate = date(body.dueDate, 'Due date')
    const [updated] = await db.update(bidRfis).set(patch).where(eq(bidRfis.id, existing.id)).returning()
    await recordAudit(req, { workspaceId, action: 'bid_rfi.updated', entityType: 'bid_rfi', entityId: existing.id, before: { status: existing.status }, after: { status: updated.status } })
    res.json(rfiView(updated as Rfi, new Map()))
  } catch (error) {
    fail(res, error, 'Could not update the RFI')
  }
})

/** Adds the RFI's cost impact to the bid it is linked to and marks the RFI resolved. It can only happen once per RFI. */
bidTrackerRoutes.post('/rfis/:number/apply-to-bid', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'sales.manage')
    const existing = await loadRfi(workspaceId, number(req.params.number, 'RFI'))
    if (!existing.linkedBidId) throw new BidError(409, 'This RFI is not linked to a bid')
    const result = await db.transaction(async (tx: typeof db) => {
      const [claimed] = await tx.update(bidRfis).set({ deltaAppliedAt: new Date(), status: 'resolved', resolvedAt: existing.resolvedAt ?? new Date(), resolvedNote: text(req.body?.note, 'Note', 1000) ?? 'Cost impact applied to the bid', updatedAt: new Date() })
        .where(and(eq(bidRfis.id, existing.id), sql`${bidRfis.deltaAppliedAt} is null`)).returning()
      if (!claimed) throw new BidError(409, 'This RFI was already applied to the bid')
      const [stillBlocking] = await tx.select({ id: bidRfis.id }).from(bidRfis)
        .where(and(eq(bidRfis.linkedBidId, existing.linkedBidId!), sql`${bidRfis.status} <> 'resolved'`)).limit(1)
      const [bid] = await tx.update(bids)
        .set({ amount: sql`${bids.amount} + ${existing.deltaCost}::numeric`, ...(stillBlocking ? {} : { rfiBlocker: null }), updatedAt: new Date() })
        .where(eq(bids.id, existing.linkedBidId!)).returning()
      return { bid: bid as Bid, rfi: claimed as Rfi }
    })
    await recordAudit(req, { workspaceId, action: 'bid_rfi.applied_to_bid', entityType: 'bid_rfi', entityId: existing.id, after: { rfi: existing.rfiNumber, bid: result.bid.bidNumber, deltaCost: existing.deltaCost, newAmount: result.bid.amount } })
    res.json({ bid: bidView(result.bid), rfi: rfiView(result.rfi, new Map([[result.bid.id, result.bid.bidNumber]])) })
  } catch (error) {
    fail(res, error, 'Could not apply the RFI to the bid')
  }
})
