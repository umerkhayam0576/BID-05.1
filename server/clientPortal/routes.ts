import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { cleanLine, GOOGLE_ATTACHMENT_LIMIT, MICROSOFT_ATTACHMENT_LIMIT, parseMessage, sendEmail as sendFromConnectedAccount } from '../connectedApps/actions'
import { ConnectError } from '../connectedApps/service'
import { auditLogs, connectedAccounts, deliverableVersions, financeInvoices, financePayments, invoicePaymentLinks, projectAccess, projectDeliverables, projects, users, workspaces } from '../db/app-schema'
import { emailConfigured, MAX_EMAIL_ATTACHMENT_BYTES, sendEmail as sendFromCompany } from '../jobs/email'
import { rateLimit } from '../middleware/rateLimit'
import { mediaTypeForFileName, openStoredFile } from '../projects/fileStorage'

/**
 * What a client contact sees and does in their own portal, beyond the project screens: every file delivered to them in one place, sending a
 * delivered file on to their own people by email, and their own money (invoices, what is paid, what is still owed). Mounted at /api/client-portal.
 *
 * A client sees only what belongs to the projects they were given access to, only deliverables that were handed over, and only the version that
 * was handed over. Internal notes, costs and staff details never appear here.
 */
export const clientAreaRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DELIVERED = ['submitted', 'revision_requested', 'accepted']

class PortalError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof PortalError || error instanceof ConnectError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  console.error('[client-portal]', fallback, message)
  return res.status(500).json({ error: fallback })
}

/** Who is asking, and which of the company's projects they were given access to. Staff are not clients and are turned away. */
async function scope(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new PortalError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new PortalError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole !== 'client') throw new PortalError(403, 'Permission denied: this area is for client contacts')
  const rows = await db.select({ id: projects.id, name: projects.name, number: projects.projectNumber, clientId: projects.clientId })
    .from(projectAccess).innerJoin(projects, eq(projects.id, projectAccess.projectId))
    .where(and(eq(projectAccess.userId, ctx.userId), eq(projectAccess.accessRole, 'client'), eq(projects.workspaceId, workspaceId)))
  return { workspaceId, ctx, projects: rows as Array<{ id: string; name: string; number: string | null; clientId: string | null }> }
}

const cents = (value: string | null | undefined) => Math.round(Number(value ?? 0) * 100)
const money = (c: number) => (c / 100).toFixed(2)

/** Every file handed to this client, newest first, with where it came from and whether it can be sent on by email. */
clientAreaRoutes.get('/files', async (req, res) => {
  try {
    const { workspaceId, projects: mine } = await scope(req)
    if (!mine.length) return res.json({ files: [], companyMail: emailConfigured() })
    const byId = new Map(mine.map((p) => [p.id, p]))
    const rows = await db.select({
      deliverableId: projectDeliverables.id, title: projectDeliverables.title, projectId: projectDeliverables.projectId, status: projectDeliverables.status,
      version: projectDeliverables.clientVisibleVersion, deliveredAt: projectDeliverables.submittedAt,
      fileName: deliverableVersions.fileName, size: deliverableVersions.fileSizeBytes, mediaType: deliverableVersions.mediaType, stored: deliverableVersions.storageRef,
    }).from(projectDeliverables)
      .innerJoin(deliverableVersions, and(eq(deliverableVersions.deliverableId, projectDeliverables.id), eq(deliverableVersions.version, projectDeliverables.clientVisibleVersion)))
      .where(and(eq(projectDeliverables.workspaceId, workspaceId), inArray(projectDeliverables.projectId, mine.map((p) => p.id)), inArray(projectDeliverables.status, DELIVERED), isNotNull(deliverableVersions.storageRef)))
      .orderBy(desc(projectDeliverables.submittedAt))
    return res.json({
      companyMail: emailConfigured(),
      files: rows.map((r: (typeof rows)[number]) => ({
        deliverableId: r.deliverableId, title: r.title, status: r.status, version: r.version, deliveredAt: r.deliveredAt,
        projectId: r.projectId, projectName: byId.get(r.projectId)?.name ?? '', projectNumber: byId.get(r.projectId)?.number ?? null,
        fileName: r.fileName, sizeBytes: r.size, mediaType: r.mediaType ?? mediaTypeForFileName(r.fileName),
        downloadPath: `/api/projects/deliverables/${r.deliverableId}/versions/${r.version}/download`,
        canEmail: (r.size ?? 0) <= MAX_EMAIL_ATTACHMENT_BYTES,
      })),
    })
  } catch (error) { return fail(res, error, 'Could not load your files') }
})

/**
 * Sends a delivered file to people the client chooses: from their own connected Gmail or Outlook (so it comes from them), or, if they have none,
 * from the company's mail with their address as the reply address. Only a file that was delivered to them can be sent, and only as delivered.
 */
clientAreaRoutes.post('/files/share', rateLimit({ name: 'client-share', windowMs: 3_600_000, max: 30 }), async (req, res) => {
  try {
    const { workspaceId, ctx, projects: mine } = await scope(req)
    const deliverableId = typeof req.body?.deliverableId === 'string' ? req.body.deliverableId : ''
    if (!UUID.test(deliverableId)) throw new PortalError(404, 'File not found')
    const [row] = await db.select({
      title: projectDeliverables.title, projectId: projectDeliverables.projectId, status: projectDeliverables.status, version: projectDeliverables.clientVisibleVersion,
      fileName: deliverableVersions.fileName, size: deliverableVersions.fileSizeBytes, mediaType: deliverableVersions.mediaType, stored: deliverableVersions.storageRef,
    }).from(projectDeliverables)
      .innerJoin(deliverableVersions, and(eq(deliverableVersions.deliverableId, projectDeliverables.id), eq(deliverableVersions.version, projectDeliverables.clientVisibleVersion)))
      .where(and(eq(projectDeliverables.id, deliverableId), eq(projectDeliverables.workspaceId, workspaceId))).limit(1)
    // A file from a project they cannot see, or one not handed over yet, looks like it does not exist.
    if (!row || !row.stored || !DELIVERED.includes(row.status) || !mine.some((p) => p.id === row.projectId)) throw new PortalError(404, 'File not found')
    if ((row.size ?? 0) > MAX_EMAIL_ATTACHMENT_BYTES) throw new PortalError(413, `This file is larger than ${Math.round(MAX_EMAIL_ATTACHMENT_BYTES / 1048576)} MB, which is too big to send by email. Download it from the portal instead.`, 'too_large')

    const subject = cleanLine(req.body?.subject, 200) || `${row.title} (${row.fileName})`
    const text = typeof req.body?.message === 'string' && req.body.message.trim() ? req.body.message : `Please find the attached file: ${row.fileName}`
    const message = parseMessage({ to: req.body?.to, subject, text })

    const chunks: Buffer[] = []
    for await (const chunk of await openStoredFile(row.stored)) chunks.push(Buffer.from(chunk))
    const content = Buffer.concat(chunks)
    const attachment = { name: row.fileName, contentType: row.mediaType ?? mediaTypeForFileName(row.fileName), content }

    const via = typeof req.body?.accountId === 'string' && req.body.accountId ? req.body.accountId : 'company'
    let sentFrom: string
    if (via !== 'company') {
      if (!UUID.test(via)) throw new PortalError(404, 'Account not found')
      const [account] = await db.select().from(connectedAccounts).where(and(eq(connectedAccounts.id, via), eq(connectedAccounts.workspaceId, workspaceId), eq(connectedAccounts.userId, ctx.userId))).limit(1)
      if (!account || account.status === 'disconnected') throw new PortalError(404, 'Account not found')
      await sendFromConnectedAccount(account, { ...message, attachments: [attachment] })
      await db.update(connectedAccounts).set({ lastUsedAt: new Date() }).where(eq(connectedAccounts.id, account.id))
      sentFrom = account.accountEmail
    } else {
      if (!emailConfigured()) throw new PortalError(409, 'The company mail is not set up. Connect your own Gmail or Outlook to send this file.', 'no_mail')
      const [me] = await db.select({ name: users.displayName, email: users.email }).from(users).where(eq(users.id, ctx.userId)).limit(1)
      const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
      // It is sent in the client's name, but from the company's address, so the real sender is stated in the text and replies go to the client.
      const body = `${message.text}\n\n— Sent by ${me?.name ?? 'a client contact'}${me?.email ? ` <${me.email}>` : ''} through the ${company?.name ?? 'project'} portal.`
      for (const to of message.to) await sendFromCompany({ to, subject: message.subject, text: body, replyTo: me?.email ?? undefined, attachments: [{ filename: attachment.name, content, contentType: attachment.contentType }] })
      sentFrom = 'the company mail'
    }
    // The audit trail records who it went to and what file, never the text of the message.
    await recordAudit(req, { workspaceId, action: 'client.file_shared', entityType: 'deliverable', entityId: deliverableId, after: { file: row.fileName, version: row.version, to: message.to, via: via === 'company' ? 'company' : 'own account' } })
    return res.json({ ok: true, from: sentFrom, to: message.to })
  } catch (error) { return fail(res, error, 'Could not send the file') }
})

/** What this person has sent on from the portal, newest first: the file, who it went to and when. Never the text of the messages. */
clientAreaRoutes.get('/files/sent', async (req, res) => {
  try {
    const { workspaceId, ctx } = await scope(req)
    const rows = await db.select({ id: auditLogs.id, at: auditLogs.createdAt, deliverableId: auditLogs.entityId, after: auditLogs.afterData }).from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.actorUserId, ctx.userId), eq(auditLogs.action, 'client.file_shared')))
      .orderBy(desc(auditLogs.createdAt)).limit(100)
    return res.json({
      sent: rows.map((r: (typeof rows)[number]) => {
        const a = (r.after ?? {}) as { file?: string; version?: number; to?: string[]; via?: string }
        return { id: r.id, sentAt: r.at, deliverableId: r.deliverableId, fileName: a.file ?? '', version: a.version ?? null, to: Array.isArray(a.to) ? a.to : [], via: a.via ?? '' }
      }),
    })
  } catch (error) { return fail(res, error, 'Could not load what you sent') }
})

/** The client's own money: what they were invoiced, what they paid, what is still owed and what is late, per currency. */
clientAreaRoutes.get('/finance', async (req, res) => {
  try {
    const { workspaceId, projects: mine } = await scope(req)
    const clientIds = [...new Set(mine.map((p) => p.clientId).filter((c): c is string => !!c))]
    if (!clientIds.length) return res.json({ summary: [], invoices: [], payments: [] })
    const nameOf = new Map(mine.map((p) => [p.id, p.name]))
    const invoices = await db.select({
      id: financeInvoices.id, number: financeInvoices.invoiceNumber, issueDate: financeInvoices.issueDate, dueDate: financeInvoices.dueDate, projectId: financeInvoices.projectId,
      subtotal: financeInvoices.subtotal, tax: financeInvoices.taxAmount, total: financeInvoices.totalAmount, paid: financeInvoices.paidAmount, currency: financeInvoices.currency, status: financeInvoices.status,
    }).from(financeInvoices)
      .where(and(eq(financeInvoices.workspaceId, workspaceId), inArray(financeInvoices.clientId, clientIds), sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled')`))
      .orderBy(desc(financeInvoices.issueDate))
    const ids = invoices.map((i: (typeof invoices)[number]) => i.id)
    const payments = ids.length ? await db.select({
      id: financePayments.id, invoiceId: financePayments.invoiceId, amount: financePayments.amount, currency: financePayments.currency, date: financePayments.paymentDate, method: financePayments.paymentMethod, reference: financePayments.reference, status: financePayments.status,
    }).from(financePayments)
      .where(and(eq(financePayments.workspaceId, workspaceId), inArray(financePayments.invoiceId, ids), sql`${financePayments.status} not in ('failed', 'void', 'cancelled')`))
      .orderBy(desc(financePayments.paymentDate)) : []
    const links = ids.length ? await db.select({ invoiceId: invoicePaymentLinks.invoiceId, id: invoicePaymentLinks.id, label: invoicePaymentLinks.label, url: invoicePaymentLinks.url, amount: invoicePaymentLinks.amount })
      .from(invoicePaymentLinks)
      .where(and(eq(invoicePaymentLinks.workspaceId, workspaceId), inArray(invoicePaymentLinks.invoiceId, ids), eq(invoicePaymentLinks.status, 'active'), sql`${invoicePaymentLinks.url} like 'https://%'`))
      .orderBy(desc(invoicePaymentLinks.createdAt)) : []
    const numberOf = new Map(invoices.map((i: (typeof invoices)[number]) => [i.id, i.number]))
    const today = new Date().toISOString().slice(0, 10)
    const out = invoices.map((i: (typeof invoices)[number]) => {
      const balance = Math.max(0, cents(i.total) - cents(i.paid))
      return {
        id: i.id, number: i.number, issueDate: i.issueDate, dueDate: i.dueDate, projectName: i.projectId ? nameOf.get(i.projectId) ?? null : null, currency: i.currency,
        subtotal: i.subtotal, tax: i.tax, total: i.total, paid: i.paid, balance: money(balance), status: balance === 0 && cents(i.total) > 0 ? 'paid' : i.status,
        overdue: balance > 0 && !!i.dueDate && i.dueDate < today,
        // Where the client pays online: only while something is still owed.
        payLinks: balance > 0 ? links.filter((l: (typeof links)[number]) => l.invoiceId === i.id).map((l: (typeof links)[number]) => ({ id: l.id, label: l.label, url: l.url, amount: l.amount })) : [],
      }
    })
    const totals = new Map<string, { invoiced: number; paid: number; outstanding: number; overdue: number }>()
    for (const i of out) {
      const t = totals.get(i.currency) ?? { invoiced: 0, paid: 0, outstanding: 0, overdue: 0 }
      t.invoiced += cents(i.total); t.paid += cents(i.paid); t.outstanding += cents(i.balance); if (i.overdue) t.overdue += cents(i.balance)
      totals.set(i.currency, t)
    }
    return res.json({
      summary: [...totals.entries()].map(([currency, t]) => ({ currency, invoiced: money(t.invoiced), paid: money(t.paid), outstanding: money(t.outstanding), overdue: money(t.overdue) })),
      invoices: out,
      payments: payments.map((p: (typeof payments)[number]) => ({ id: p.id, invoiceNumber: p.invoiceId ? numberOf.get(p.invoiceId) ?? null : null, amount: p.amount, currency: p.currency, date: p.date, method: p.method, reference: p.reference, status: p.status })),
    })
  } catch (error) { return fail(res, error, 'Could not load your invoices') }
})

export const CLIENT_ATTACHMENT_LIMITS = { company: MAX_EMAIL_ATTACHMENT_BYTES, google: GOOGLE_ATTACHMENT_LIMIT, microsoft: MICROSOFT_ATTACHMENT_LIMIT }
