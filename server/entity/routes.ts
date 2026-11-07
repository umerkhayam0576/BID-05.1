import { Router } from 'express'
import { and, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm'
import { createHash, randomBytes } from 'node:crypto'
import { db } from '../db'
import { recordAudit, recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { enqueue } from '../jobs/queue'
import { encryptSecret, secretStorageAvailable } from '../telephony/crypto'
import { initializeWorkspaceRbac, syncMembershipToRbac } from '../auth/workspaceRbac'
import { getAuthenticatedUserId, getMembership, requireWorkspaceRole } from '../auth/middleware'
import { statusForNewCompany } from '../platform/companyStatus'
import { recordFeed } from '../platform/feed'
import { companyLoanEligibilityPolicies, departments, entityInvitations, entityOwnerships, memberships, permissions, rolePermissions, roles, userRoles, users, workspaces } from '../db/app-schema'

export const entityRoutes = Router()

const allowedIndustries = ['services', 'construction_management', 'agriculture', 'logistics', 'manufacturing', 'other']
const allowedLegalStructures = ['llc', 'corporation', 'partnership', 'sole_proprietorship', 'other']
const allowedRoles = ['admin', 'member']
const supportedCountries: Record<string, string> = {
  Pakistan: 'PKR',
  'United States': 'USD',
  Canada: 'CAD',
  'United Kingdom': 'GBP',
  'United Arab Emirates': 'AED',
  'Saudi Arabia': 'SAR',
  Qatar: 'QAR',
  Kuwait: 'KWD',
  Australia: 'AUD',
  India: 'INR',
  Germany: 'EUR',
  France: 'EUR',
}

function slugify(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
}

function invitationToken() {
  return randomBytes(32).toString('base64url')
}

function hashInvitationToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

entityRoutes.get('/', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const rows = await db.select({
      entity: {
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        legalStructure: workspaces.legalStructure,
        industryType: workspaces.industryType,
        industryLabel: workspaces.industryLabel,
        country: workspaces.country,
        currency: workspaces.currency,
        createdByUserId: workspaces.createdByUserId,
        status: workspaces.status,
        statusReason: workspaces.statusReason,
        createdAt: workspaces.createdAt,
        updatedAt: workspaces.updatedAt,
      },
      membership: memberships,
      ownership: entityOwnerships,
    })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .leftJoin(entityOwnerships, and(
        eq(entityOwnerships.workspaceId, memberships.workspaceId),
        eq(entityOwnerships.userId, userId),
        eq(entityOwnerships.status, 'active'),
      ))
      .where(and(
        eq(memberships.userId, userId),
        eq(memberships.status, 'active'),
        ...(req.query.scope === 'owned' ? [eq(workspaces.createdByUserId, userId)] : []),
      ))

    return res.json({
      entities: rows.map((row: any) => ({
        ...row.entity,
        membershipRole: row.membership.role,
        ownershipPercent: row.ownership?.ownershipPercent || '0',
        profitSharePercent: row.ownership?.profitSharePercent || '0',
        entityRole: row.ownership?.entityRole || row.membership.role,
      })),
    })
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to fetch entities' })
  }
})

entityRoutes.post('/', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const body = req.body && typeof req.body === 'object'
      ? req.body as Record<string, unknown>
      : {}
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const legalStructure = typeof body.legalStructure === 'string' ? body.legalStructure : 'other'
    const industryType = typeof body.industryType === 'string' ? body.industryType : 'services'
    const industryLabel = typeof body.industryLabel === 'string' ? body.industryLabel.trim() : ''
    const country = typeof body.country === 'string' ? body.country.trim() : ''
    const taxId = typeof body.taxId === 'string' ? body.taxId.trim() : ''
    const parsePercentage = (value: unknown, fieldName: string, fallback: number) => {
      const parsed = value == null ? fallback : Number(value)
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
        throw new Error(`${fieldName} must be a number between 0 and 100`)
      }
      return parsed.toFixed(4)
    }

    if (!name) return res.status(400).json({ error: 'Entity name is required' })
    if (name.length > 160) return res.status(400).json({ error: 'Entity name must be 160 characters or fewer' })
    if (!allowedLegalStructures.includes(legalStructure)) return res.status(400).json({ error: 'Invalid legalStructure' })
    if (!allowedIndustries.includes(industryType)) return res.status(400).json({ error: 'Invalid industryType' })
    if (industryLabel.length > 80) return res.status(400).json({ error: 'Describe the business in 80 characters or fewer' })
    if (industryType === 'other' && !industryLabel) return res.status(400).json({ error: 'Tell us what kind of business this is' })
    if (!Object.prototype.hasOwnProperty.call(supportedCountries, country)) {
      return res.status(400).json({ error: 'Select a supported country of registration' })
    }
    if (taxId.length > 100) return res.status(400).json({ error: 'Tax identifier must be 100 characters or fewer' })
    const currency = supportedCountries[country]

    let ownershipPercent: string
    let profitSharePercent: string
    try {
      ownershipPercent = parsePercentage(body.ownershipPercent, 'ownershipPercent', 100)
      profitSharePercent = parsePercentage(body.profitSharePercent, 'profitSharePercent', 100)
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid ownership percentages' })
    }

    const baseSlug = slugify(name)
    if (!baseSlug) return res.status(400).json({ error: 'Entity name must contain letters or numbers' })

    const slug = `${baseSlug}-${randomBytes(4).toString('hex')}`

    const startingStatus = await statusForNewCompany()
    const result = await db.transaction(async (tx: any) => {
      const [entity] = await tx.insert(workspaces).values({
        name,
        slug,
        legalStructure,
        industryType,
        industryLabel: industryLabel || null,
        country: country || null,
        taxId: taxId || null,
        currency,
        createdByUserId: userId,
        // Waits for the platform to approve it, unless the platform has opened registration.
        status: startingStatus,
      }).returning()

      await tx.insert(memberships).values({
        workspaceId: entity.id,
        userId,
        role: 'owner',
        status: 'active',
      })

      await tx.insert(entityOwnerships).values({
        workspaceId: entity.id,
        userId,
        ownershipPercent,
        profitSharePercent,
        entityRole: 'owner',
        status: 'active',
      })

      await initializeWorkspaceRbac(tx, entity.id, userId)

      await tx.insert(companyLoanEligibilityPolicies).values([
        {
          workspaceId: entity.id,
          personType: 'employee',
          minimumTenureDays: 180,
          maximumLoanAmount: '3000',
          salaryMultiple: '3',
          maximumActiveLoans: 1,
          minimumGapDays: 90,
          allowProbation: false,
          requireActiveStatus: true,
          allowAdminOverride: true,
          status: 'active',
          metadata: { source: 'workspace-default' },
        },
        {
          workspaceId: entity.id,
          personType: 'partner',
          minimumTenureDays: 90,
          maximumLoanAmount: '10000',
          salaryMultiple: null,
          maximumActiveLoans: 2,
          minimumGapDays: 60,
          allowProbation: true,
          requireActiveStatus: true,
          allowAdminOverride: true,
          status: 'active',
          metadata: { source: 'workspace-default' },
        },
      ])

      return { id: entity.id, name: entity.name, status: entity.status }
    })

    // Platform staff are told a company registered (and emailed, if it is waiting for approval). Never affects the registration itself.
    const [founder] = await db.select({ name: users.displayName, email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
    await recordFeed({
      kind: 'company_registered', workspaceId: result.id, title: (company) => `${company} registered${result.status === 'pending' ? ' and is waiting for approval' : ''}`,
      body: `Owner: ${founder?.name ?? 'unknown'}${founder?.email ? ` (${founder.email})` : ''} · ${country} · ${currency}`, details: { status: result.status, country, currency },
    })
    return res.status(201).json({ entity: result })
  } catch (error: any) {
    const status = Number(error?.status) || 500
    return res.status(status).json({ error: error?.message || 'Failed to create entity' })
  }
})

entityRoutes.get('/:workspaceId', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const membership = await getMembership(userId, req.params.workspaceId)
    if (!membership) return res.status(403).json({ error: 'Entity access denied' })

    const [entity] = await db.select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      legalStructure: workspaces.legalStructure,
      industryType: workspaces.industryType,
      country: workspaces.country,
      taxId: workspaces.taxId,
      currency: workspaces.currency,
      createdByUserId: workspaces.createdByUserId,
      status: workspaces.status,
      createdAt: workspaces.createdAt,
      updatedAt: workspaces.updatedAt,
    }).from(workspaces).where(eq(workspaces.id, req.params.workspaceId)).limit(1)
    if (!entity) return res.status(404).json({ error: 'Entity not found' })

    return res.json({
      entity: {
        ...entity,
        taxId: ['owner', 'admin'].includes(String(membership.role).toLowerCase()) ? entity.taxId : null,
      },
      membership,
    })
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to fetch entity' })
  }
})

entityRoutes.get('/:workspaceId/members', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const membership = await getMembership(userId, req.params.workspaceId)
    if (!membership) return res.status(403).json({ error: 'Entity access denied' })
    // Clients are external: they must not see the company's people, emails or ownership.
    if (String(membership.role).toLowerCase() === 'client') return res.status(403).json({ error: 'Entity access denied' })
    const seesOwnership = ['owner', 'admin'].includes(String(membership.role).toLowerCase())

    const rows = await db.select({
      userId: memberships.userId,
      email: users.email,
      displayName: users.displayName,
      membershipRole: memberships.role,
      ownershipPercent: entityOwnerships.ownershipPercent,
      profitSharePercent: entityOwnerships.profitSharePercent,
      entityRole: entityOwnerships.entityRole,
    })
      .from(memberships)
      .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
      .leftJoin(entityOwnerships, and(
        eq(entityOwnerships.workspaceId, memberships.workspaceId),
        eq(entityOwnerships.userId, memberships.userId),
        eq(entityOwnerships.status, 'active'),
      ))
      .where(and(eq(memberships.workspaceId, req.params.workspaceId), eq(memberships.status, 'active')))

    return res.json({
      members: seesOwnership
        ? rows
        : rows.map((row: typeof rows[number]) => ({ ...row, ownershipPercent: null, profitSharePercent: null, entityRole: null })),
    })
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to fetch entity members' })
  }
})

const INVITE_DAYS = 7
const percentUnits = (value: unknown, label: string) => {
  const text = value == null || value === '' ? '0' : String(value).trim()
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(text) || Number(text) > 100) throw Object.assign(new Error(`${label} must be a number between 0 and 100 with at most four decimals`), { status: 400 })
  return Number(text).toFixed(4)
}

function publicInvitation(invite: typeof entityInvitations.$inferSelect, now = new Date()) {
  const expiredNow = invite.status === 'pending' && invite.expiresAt <= now
  return {
    id: invite.id, workspaceId: invite.workspaceId, email: invite.email, role: invite.role, ownershipPercent: invite.ownershipPercent, profitSharePercent: invite.profitSharePercent,
    status: expiredNow ? 'expired' : invite.status, message: invite.message, expiresAt: invite.expiresAt, createdAt: invite.createdAt, lastSentAt: invite.lastSentAt, resendCount: invite.resendCount,
    respondedAt: invite.respondedAt, declineReason: invite.declineReason, acceptedAt: invite.acceptedAt,
  }
}

async function queueInvitationEmail(executor: any, invite: typeof entityInvitations.$inferSelect, token: string) {
  if (!secretStorageAvailable()) return { queued: false, note: 'The server has no INTEGRATION_ENCRYPTION_KEY, so the invitation email cannot be queued safely. Share the link yourself.' }
  const queued = await enqueue({ workspaceId: invite.workspaceId, kind: 'partner_invitation_email', dedupeKey: `partner-invite-email:${invite.id}:${invite.resendCount}`, payload: { invitationId: invite.id, tokenEnc: encryptSecret(token) } }, executor)
  return { queued, note: null as string | null }
}

entityRoutes.get('/:workspaceId/invitations', async (req, res) => {
  try {
    await requireWorkspaceRole(req, req.params.workspaceId, ['owner', 'admin'])
    const rows = await db.select().from(entityInvitations).where(eq(entityInvitations.workspaceId, req.params.workspaceId)).orderBy(desc(entityInvitations.createdAt)).limit(200)
    return res.json({ invitations: rows.map((r: typeof entityInvitations.$inferSelect) => publicInvitation(r)) })
  } catch (error: any) {
    return res.status(error?.status === 403 ? 403 : 500).json({ error: error.message || 'Failed to load invitations' })
  }
})

entityRoutes.post('/:workspaceId/invitations', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    await requireWorkspaceRole(req, req.params.workspaceId, ['owner', 'admin'])
    const workspaceId = req.params.workspaceId
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {}
    const role = body.role === undefined ? 'member' : body.role
    if (typeof body.email !== 'string' || !body.email.trim()) return res.status(400).json({ error: 'Email is required' })
    const email = body.email.trim().toLowerCase()
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'A valid email address is required' })
    if (typeof role !== 'string' || !allowedRoles.includes(role)) return res.status(400).json({ error: 'Role must be admin or member' })
    const ownershipPercent = percentUnits(body.ownershipPercent, 'ownershipPercent')
    const profitSharePercent = percentUnits(body.profitSharePercent, 'profitSharePercent')
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 1000) || null : null

    const existingMember = await db.select({ id: memberships.id }).from(memberships).innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), sql`lower(${users.email}) = ${email}`)).limit(1)
    if (existingMember.length) return res.status(409).json({ error: 'That person is already a member of this company' })

    const token = invitationToken()
    const created = await db.transaction(async (tx: any) => {
      // Retire an old pending invitation to the same address that has lapsed, so a fresh one can be issued.
      await tx.update(entityInvitations).set({ status: 'expired', respondedAt: new Date() }).where(and(eq(entityInvitations.workspaceId, workspaceId), sql`lower(${entityInvitations.email}) = ${email}`, eq(entityInvitations.status, 'pending'), lte(entityInvitations.expiresAt, new Date())))
      const [invite] = await tx.insert(entityInvitations).values({
        workspaceId, invitedByUserId: userId, email, role, ownershipPercent, profitSharePercent, message, tokenHash: hashInvitationToken(token), status: 'pending',
        expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000), lastSentAt: new Date(),
      }).returning()
      const mail = await queueInvitationEmail(tx, invite, token)
      return { invite, mail }
    })
    await recordAudit(req, { workspaceId, action: 'partner_invitation.created', entityType: 'partner_invitation', entityId: created.invite.id, after: { email, role, offeredOwnershipPercent: ownershipPercent, offeredProfitSharePercent: profitSharePercent } })
    return res.status(201).json({
      invitation: { ...publicInvitation(created.invite), token },
      emailQueued: created.mail.queued, emailNote: created.mail.note,
      note: 'Accepting gives membership only. Any ownership offered here takes effect only through an approved ownership change.',
    })
  } catch (error: any) {
    if (error?.code === '23505' || error?.cause?.code === '23505') return res.status(409).json({ error: 'There is already a pending invitation for that email address. Resend or revoke it instead.' })
    const status = error?.status === 403 ? 403 : error?.status === 400 ? 400 : 500
    return res.status(status).json({ error: error.message || 'Failed to create invitation' })
  }
})

entityRoutes.post('/:workspaceId/invitations/:id/revoke', async (req, res) => {
  try {
    await requireWorkspaceRole(req, req.params.workspaceId, ['owner', 'admin'])
    const [row] = await db.update(entityInvitations).set({ status: 'revoked', respondedAt: new Date() })
      .where(and(eq(entityInvitations.id, req.params.id), eq(entityInvitations.workspaceId, req.params.workspaceId), eq(entityInvitations.status, 'pending'))).returning()
    if (!row) return res.status(404).json({ error: 'Pending invitation not found' })
    await recordAudit(req, { workspaceId: req.params.workspaceId, action: 'partner_invitation.revoked', entityType: 'partner_invitation', entityId: row.id, after: { email: row.email } })
    return res.json({ invitation: publicInvitation(row) })
  } catch (error: any) {
    return res.status(error?.status === 403 ? 403 : 500).json({ error: error.message || 'Failed to revoke invitation' })
  }
})

// Resend = a new one-time link and a new expiry. The old link stops working at once.
entityRoutes.post('/:workspaceId/invitations/:id/resend', async (req, res) => {
  try {
    await requireWorkspaceRole(req, req.params.workspaceId, ['owner', 'admin'])
    const token = invitationToken()
    const result = await db.transaction(async (tx: any) => {
      const [row] = await tx.update(entityInvitations).set({
        tokenHash: hashInvitationToken(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000), status: 'pending', respondedAt: null, lastSentAt: new Date(), resendCount: sql`${entityInvitations.resendCount} + 1`,
      }).where(and(eq(entityInvitations.id, req.params.id), eq(entityInvitations.workspaceId, req.params.workspaceId), inArray(entityInvitations.status, ['pending', 'expired']))).returning()
      if (!row) return null
      return { row, mail: await queueInvitationEmail(tx, row, token) }
    })
    if (!result) return res.status(404).json({ error: 'Only a pending or expired invitation can be sent again' })
    await recordAudit(req, { workspaceId: req.params.workspaceId, action: 'partner_invitation.resent', entityType: 'partner_invitation', entityId: result.row.id, after: { email: result.row.email, resendCount: result.row.resendCount } })
    return res.json({ invitation: { ...publicInvitation(result.row), token }, emailQueued: result.mail.queued, emailNote: result.mail.note })
  } catch (error: any) {
    if (error?.code === '23505' || error?.cause?.code === '23505') return res.status(409).json({ error: 'Another pending invitation already exists for that address' })
    return res.status(error?.status === 403 ? 403 : 500).json({ error: error.message || 'Failed to resend invitation' })
  }
})

// The invitee says no. Only the person the invitation was sent to can do this.
entityRoutes.post('/invitations/:token/decline', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const [invite] = await db.select().from(entityInvitations).where(eq(entityInvitations.tokenHash, hashInvitationToken(req.params.token))).limit(1)
    if (!invite) return res.status(404).json({ error: 'Invitation not found' })
    const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
    if (!user || user.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()) return res.status(403).json({ error: 'Invitation email does not match signed-in user' })
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) || null : null
    const [row] = await db.update(entityInvitations).set({ status: 'declined', respondedAt: new Date(), declineReason: reason })
      .where(and(eq(entityInvitations.id, invite.id), eq(entityInvitations.status, 'pending'), gt(entityInvitations.expiresAt, new Date()))).returning()
    if (!row) return res.status(409).json({ error: 'This invitation is no longer pending' })
    await recordSystemAudit({ workspaceId: invite.workspaceId, action: 'partner_invitation.declined', entityType: 'partner_invitation', entityId: invite.id, source: 'human', after: { email: invite.email }, reason })
    await notifyUsers(invite.workspaceId, [invite.invitedByUserId], { type: 'invitation', title: 'A partner invitation was declined', body: invite.email, entityType: 'partner_invitation', entityId: invite.id })
    return res.json({ declined: true })
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to decline invitation' })
  }
})

entityRoutes.post('/invitations/:token/accept', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const [invite] = await db.select().from(entityInvitations).where(eq(entityInvitations.tokenHash, hashInvitationToken(req.params.token))).limit(1)
    if (!invite) return res.status(400).json({ error: 'Invitation is invalid or expired' })
    if (invite.status === 'pending' && invite.expiresAt <= new Date()) {
      await db.update(entityInvitations).set({ status: 'expired', respondedAt: new Date() }).where(and(eq(entityInvitations.id, invite.id), eq(entityInvitations.status, 'pending')))
      return res.status(410).json({ error: 'This invitation has expired. Ask for a new one.' })
    }
    if (invite.status !== 'pending') return res.status(409).json({ error: `This invitation is ${invite.status}` })

    const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
    if (!user || user.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()) {
      return res.status(403).json({ error: 'Invitation email does not match signed-in user' })
    }

    await db.transaction(async (tx: any) => {
      // Claim first: two simultaneous acceptances cannot both succeed.
      const [accepted] = await tx.update(entityInvitations)
        .set({ status: 'accepted', acceptedByUserId: userId, acceptedAt: new Date(), respondedAt: new Date() })
        .where(and(eq(entityInvitations.id, invite.id), eq(entityInvitations.status, 'pending'), gt(entityInvitations.expiresAt, new Date())))
        .returning({ id: entityInvitations.id })
      if (!accepted) throw Object.assign(new Error('Invitation is no longer pending'), { status: 409 })
      const [existing] = await tx.select({ role: memberships.role, status: memberships.status }).from(memberships)
        .where(and(eq(memberships.workspaceId, invite.workspaceId), eq(memberships.userId, userId))).limit(1)
      const effectiveRole = existing?.status === 'active' ? existing.role : invite.role
      if (!existing) await tx.insert(memberships).values({ workspaceId: invite.workspaceId, userId, role: invite.role, status: 'active' })
      else if (existing.status !== 'active') await tx.update(memberships).set({ role: invite.role, status: 'active' }).where(and(eq(memberships.workspaceId, invite.workspaceId), eq(memberships.userId, userId)))
      const assignment = await syncMembershipToRbac(tx, invite.workspaceId, userId, effectiveRole)
      if (!assignment) throw new Error(`No RBAC role is configured for membership role ${effectiveRole}`)
      // Membership only. Ownership and profit share stay at what they are (zero for a newcomer) until an ownership change is approved.
      await tx.insert(entityOwnerships).values({ workspaceId: invite.workspaceId, userId, ownershipPercent: '0', profitSharePercent: '0', entityRole: effectiveRole, status: 'active' })
        .onConflictDoUpdate({ target: [entityOwnerships.workspaceId, entityOwnerships.userId], set: { entityRole: effectiveRole, status: 'active' } })
    })
    await recordSystemAudit({ workspaceId: invite.workspaceId, action: 'partner_invitation.accepted', entityType: 'partner_invitation', entityId: invite.id, source: 'human', after: { email: invite.email, acceptedByUserId: userId, offeredOwnershipPercent: invite.ownershipPercent } })
    await notifyUsers(invite.workspaceId, [invite.invitedByUserId], { type: 'invitation', title: 'A partner invitation was accepted', body: invite.email, entityType: 'partner_invitation', entityId: invite.id })
    const offered = Number(invite.ownershipPercent) > 0 || Number(invite.profitSharePercent) > 0
    return res.json({ accepted: true, workspaceId: invite.workspaceId, ownershipPending: offered })
  } catch (error: any) {
    return res.status(error?.status === 409 ? 409 : 500).json({ error: error.message || 'Failed to accept invitation' })
  }
})
