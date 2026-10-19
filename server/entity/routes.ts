import { Router } from 'express'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { createHash, randomBytes } from 'node:crypto'
import { db } from '../db'
import { initializeWorkspaceRbac, syncMembershipToRbac } from '../auth/workspaceRbac'
import { getAuthenticatedUserId, getMembership, requireWorkspaceRole } from '../auth/middleware'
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
        country: workspaces.country,
        currency: workspaces.currency,
        createdByUserId: workspaces.createdByUserId,
        status: workspaces.status,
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
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))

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

    const result = await db.transaction(async (tx: any) => {
      const [entity] = await tx.insert(workspaces).values({
        name,
        slug,
        legalStructure,
        industryType,
        country: country || null,
        taxId: taxId || null,
        currency,
        createdByUserId: userId,
        status: 'active',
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

      return { id: entity.id, name: entity.name }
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

entityRoutes.post('/:workspaceId/invitations', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    await requireWorkspaceRole(req, req.params.workspaceId, ['owner', 'admin'])

    const body = req.body && typeof req.body === 'object'
      ? req.body as Record<string, unknown>
      : {}
    const email = body.email
    const role = body.role === undefined ? 'member' : body.role
    const ownershipPercent = body.ownershipPercent ?? 0
    const profitSharePercent = body.profitSharePercent ?? 0
    if (typeof email !== 'string' || !email.trim()) return res.status(400).json({ error: 'Email is required' })
    const normalizedEmail = email.trim().toLowerCase()
    if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'A valid email address is required' })
    }
    if (typeof role !== 'string' || !allowedRoles.includes(role)) {
      return res.status(400).json({ error: 'Role must be admin or member' })
    }

    const parsePercentage = (value: unknown, fieldName: string) => {
      const parsed = value == null ? 0 : Number(value)
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
        throw new Error(`${fieldName} must be a number between 0 and 100`)
      }
      return parsed.toFixed(4)
    }
    let parsedOwnership: string
    let parsedProfitShare: string
    try {
      parsedOwnership = parsePercentage(ownershipPercent, 'ownershipPercent')
      parsedProfitShare = parsePercentage(profitSharePercent, 'profitSharePercent')
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid invitation percentages' })
    }

    const token = invitationToken()
    const [invite] = await db.insert(entityInvitations).values({
      workspaceId: req.params.workspaceId,
      invitedByUserId: userId,
      email: normalizedEmail,
      role,
      ownershipPercent: parsedOwnership,
      profitSharePercent: parsedProfitShare,
      tokenHash: hashInvitationToken(token),
      status: 'pending',
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    }).returning()

    return res.status(201).json({
      invitation: {
        id: invite.id,
        workspaceId: invite.workspaceId,
        email: invite.email,
        role: invite.role,
        ownershipPercent: invite.ownershipPercent,
        profitSharePercent: invite.profitSharePercent,
        expiresAt: invite.expiresAt,
        token,
      },
    })
  } catch (error: any) {
    const status = error?.status === 403 ? 403 : 500
    return res.status(status).json({ error: error.message || 'Failed to create invitation' })
  }
})

entityRoutes.post('/invitations/:token/accept', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const token = req.params.token
    const [invite] = await db.select().from(entityInvitations).where(and(
      eq(entityInvitations.tokenHash, hashInvitationToken(token)),
      eq(entityInvitations.status, 'pending'),
    )).limit(1)

    if (!invite || invite.expiresAt <= new Date()) return res.status(400).json({ error: 'Invitation is invalid or expired' })

    const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
    if (!user || user.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()) {
      return res.status(403).json({ error: 'Invitation email does not match signed-in user' })
    }

    await db.transaction(async (tx: any) => {
      const [existing] = await tx.select({
        role: memberships.role,
        status: memberships.status,
      }).from(memberships).where(and(
        eq(memberships.workspaceId, invite.workspaceId),
        eq(memberships.userId, userId),
      )).limit(1)
      const effectiveRole = existing?.status === 'active' ? existing.role : invite.role

      if (!existing) {
        await tx.insert(memberships).values({
          workspaceId: invite.workspaceId,
          userId,
          role: invite.role,
          status: 'active',
        })
      } else if (existing.status !== 'active') {
        await tx.update(memberships)
          .set({ role: invite.role, status: 'active' })
          .where(and(
            eq(memberships.workspaceId, invite.workspaceId),
            eq(memberships.userId, userId),
          ))
      }

      const assignment = await syncMembershipToRbac(tx, invite.workspaceId, userId, effectiveRole)
      if (!assignment) throw new Error(`No RBAC role is configured for membership role ${effectiveRole}`)

      await tx.insert(entityOwnerships).values({
        workspaceId: invite.workspaceId,
        userId,
        ownershipPercent: invite.ownershipPercent,
        profitSharePercent: invite.profitSharePercent,
        entityRole: effectiveRole,
        status: 'active',
      }).onConflictDoUpdate({
        target: [entityOwnerships.workspaceId, entityOwnerships.userId],
        set: {
          ownershipPercent: invite.ownershipPercent,
          profitSharePercent: invite.profitSharePercent,
          entityRole: effectiveRole,
          status: 'active',
        },
      })

      const [accepted] = await tx.update(entityInvitations)
        .set({ status: 'accepted', acceptedByUserId: userId, acceptedAt: new Date() })
        .where(and(eq(entityInvitations.id, invite.id), eq(entityInvitations.status, 'pending')))
        .returning({ id: entityInvitations.id })
      if (!accepted) throw new Error('Invitation is no longer pending')
    })

    return res.json({ accepted: true, workspaceId: invite.workspaceId })
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to accept invitation' })
  }
})
