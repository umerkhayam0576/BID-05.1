import { Router } from 'express'
import type { Response } from 'express'
import { listPlatformEvents, verifyPlatformChain } from './audit'
import { requirePlatform } from './access'
import { approveCompany, listCompanies, PlatformActionError, reactivateCompany, rejectCompany, setRegistrationMode, suspendCompany } from './companies'
import { resetTwoStep, sendPasswordReset, setAccountStatus, signOutEverywhere } from './people'
import { listFeed, markFeedSeen, unreadCount } from './feed'
import { exportDirectoryCsv, listDirectory, updateCompany, updatePerson } from './directory'
import { getRegistrationMode } from './companyStatus'
import { getDailySummary, setDailySummary } from './summary'
import { companyDetail, listUsers, platformStats } from './overview'
import { createPlan, listPlans, setSubscription, updatePlan } from './subscriptions'

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof PlatformActionError) return res.status(error.status).json({ error: error.message })
  return res.status(500).json({ error: fallback })
}

/** The platform console API. Mounted at /api/platform. Every route needs a platform role and two-step sign-in. */
export const platformRoutes = Router()

// Who am I on the platform? Any platform role. The console uses it to decide whether to show itself at all.
platformRoutes.get('/me', requirePlatform(), (req, res) => {
  const { userId, email, displayName, role } = req.platform!
  res.json({ userId, email, displayName, role })
})

// The operators' own trail. Administrators only.
platformRoutes.get('/audit-logs', requirePlatform(['platform_admin']), async (req, res) => {
  try {
    const before = Number(req.query.before)
    res.json(await listPlatformEvents({ limit: Number(req.query.limit) || 50, beforeSequence: Number.isInteger(before) && before > 0 ? before : undefined }))
  } catch {
    res.status(500).json({ error: 'Could not load the platform audit trail' })
  }
})

platformRoutes.get('/audit-logs/verify', requirePlatform(['platform_admin']), async (_req, res) => {
  try {
    res.json(await verifyPlatformChain())
  } catch {
    res.status(500).json({ error: 'Could not verify the platform audit trail' })
  }
})

// Companies, newest first. ?status=pending is the approval queue. Metadata and counts only. Any platform role may look.
platformRoutes.get('/companies', requirePlatform(), async (req, res) => {
  try {
    res.json(await listCompanies({ status: typeof req.query.status === 'string' ? req.query.status : undefined, limit: Number(req.query.limit) || 50 }))
  } catch (error) { fail(res, error, 'Could not load the companies') }
})

// Deciding is for administrators only.
platformRoutes.post('/companies/:id/approve', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await approveCompany(req, req.platform!, req.params.id, req.body?.note)) } catch (error) { fail(res, error, 'Could not approve the company') }
})

platformRoutes.post('/companies/:id/reject', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await rejectCompany(req, req.platform!, req.params.id, req.body?.reason)) } catch (error) { fail(res, error, 'Could not reject the company') }
})

// Whether new companies wait for approval (the default) or go live at once.
platformRoutes.get('/settings', requirePlatform(), async (_req, res) => {
  try { res.json({ registrationMode: await getRegistrationMode(), dailySummary: await getDailySummary() }) } catch (error) { fail(res, error, 'Could not load the settings') }
})

platformRoutes.put('/settings/registration-mode', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await setRegistrationMode(req.platform!, req.body?.mode)) } catch (error) { fail(res, error, 'Could not change the registration mode') }
})

// The numbers: companies, people, usage, what companies invoiced and collected, and what they pay Refay Management. Any platform role.
platformRoutes.get('/stats', requirePlatform(), async (_req, res) => {
  try { res.json(await platformStats()) } catch (error) { fail(res, error, 'Could not load the platform numbers') }
})

// One company: its people, usage, money totals, subscription and the platform's history with it. Totals only, nothing from inside.
platformRoutes.get('/companies/:id', requirePlatform(), async (req, res) => {
  try { res.json(await companyDetail(req.params.id)) } catch (error) { fail(res, error, 'Could not load the company') }
})

platformRoutes.get('/users', requirePlatform(), async (req, res) => {
  try { res.json(await listUsers({ search: typeof req.query.search === 'string' ? req.query.search : undefined, limit: Number(req.query.limit) || 50, offset: Number(req.query.offset) || 0 })) } catch (error) { fail(res, error, 'Could not load the people') }
})

// Plans (the price list) and company subscriptions. Reading is open to platform staff; changing is for administrators.
platformRoutes.get('/plans', requirePlatform(), async (_req, res) => {
  try { res.json({ plans: await listPlans() }) } catch (error) { fail(res, error, 'Could not load the plans') }
})

platformRoutes.post('/plans', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.status(201).json({ plan: await createPlan(req.platform!, req.body ?? {}) }) } catch (error) { fail(res, error, 'Could not create the plan') }
})

platformRoutes.patch('/plans/:id', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json({ plan: await updatePlan(req.platform!, req.params.id, req.body ?? {}) }) } catch (error) { fail(res, error, 'Could not change the plan') }
})

platformRoutes.put('/companies/:id/subscription', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json({ subscription: await setSubscription(req.platform!, req.params.id, req.body ?? {}) }) } catch (error) { fail(res, error, 'Could not save the subscription') }
})

// Suspending a company shuts everyone in it out of its routes; reactivating lets them back in. Administrators only, with a reason to suspend.
platformRoutes.post('/companies/:id/suspend', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await suspendCompany(req, req.platform!, req.params.id, req.body?.reason)) } catch (error) { fail(res, error, 'Could not suspend the company') }
})

platformRoutes.post('/companies/:id/reactivate', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await reactivateCompany(req, req.platform!, req.params.id, req.body?.note)) } catch (error) { fail(res, error, 'Could not reactivate the company') }
})

// Help for a person with an account problem. Never for platform accounts or your own; each one is recorded.
platformRoutes.post('/users/:id/sign-out', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await signOutEverywhere(req.platform!, req.params.id, req.body?.reason)) } catch (error) { fail(res, error, 'Could not sign the person out') }
})

platformRoutes.post('/users/:id/reset-two-step', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await resetTwoStep(req.platform!, req.params.id, req.body?.reason)) } catch (error) { fail(res, error, 'Could not reset two-step sign-in') }
})

platformRoutes.post('/users/:id/suspend', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await setAccountStatus(req.platform!, req.params.id, 'suspended', req.body?.reason)) } catch (error) { fail(res, error, 'Could not suspend the account') }
})

platformRoutes.post('/users/:id/reactivate', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await setAccountStatus(req.platform!, req.params.id, 'active', req.body?.reason)) } catch (error) { fail(res, error, 'Could not reactivate the account') }
})

// Sends the person a link to choose a new password, to their own address only. The link is never shown here; passwords cannot be read.
platformRoutes.post('/users/:id/send-password-reset', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await sendPasswordReset(req.platform!, req.params.id)) } catch (error) { fail(res, error, 'Could not send the reset link') }
})

// What is happening across companies: a company registered, someone joined, was hired or left. Each staff member has their own unread count.
platformRoutes.get('/feed', requirePlatform(), async (req, res) => {
  try { res.json(await listFeed(req.platform!.userId, { limit: Number(req.query.limit) || 50, before: typeof req.query.before === 'string' ? req.query.before : undefined })) } catch (error) { fail(res, error, 'Could not load the activity') }
})
platformRoutes.get('/feed/unread', requirePlatform(), async (req, res) => {
  try { res.json({ unread: await unreadCount(req.platform!.userId) }) } catch (error) { fail(res, error, 'Could not count the activity') }
})
platformRoutes.post('/feed/seen', requirePlatform(), async (req, res) => {
  try { await markFeedSeen(req.platform!.userId); res.json({ ok: true }) } catch (error) { fail(res, error, 'Could not save that') }
})

// The daily summary email to platform administrators: on by default, once a day, only when there is something to report.
platformRoutes.put('/settings/daily-summary', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await setDailySummary(req.platform!, req.body?.enabled)) } catch (error) { fail(res, error, 'Could not change the daily summary') }
})

// The phone directory: everyone with their phone, email, companies and roles. ?kind=staff|client|platform|none, ?search= (name, email, phone or company).
platformRoutes.get('/directory', requirePlatform(), async (req, res) => {
  try {
    res.json(await listDirectory({ search: typeof req.query.search === 'string' ? req.query.search : undefined, kind: typeof req.query.kind === 'string' && req.query.kind ? req.query.kind : undefined, limit: Number(req.query.limit) || 50, offset: Number(req.query.offset) || 0 }))
  } catch (error) { fail(res, error, 'Could not load the directory') }
})

// The same list as a spreadsheet. It holds personal data, so administrators only, and every export is recorded.
platformRoutes.get('/directory.csv', requirePlatform(['platform_admin']), async (req, res) => {
  try {
    const out = await exportDirectoryCsv(req.platform!, { search: typeof req.query.search === 'string' ? req.query.search : undefined, kind: typeof req.query.kind === 'string' && req.query.kind ? req.query.kind : undefined })
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="people-directory.csv"')
    res.setHeader('Cache-Control', 'no-store')
    res.send('﻿' + out.csv)
  } catch (error) { fail(res, error, 'Could not export the directory') }
})

// Corrections. A person's name and phone (never their email); a company's name and country. Administrators only; each is recorded.
platformRoutes.patch('/users/:id', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await updatePerson(req.platform!, req.params.id, req.body ?? {})) } catch (error) { fail(res, error, 'Could not save the change') }
})
platformRoutes.patch('/companies/:id', requirePlatform(['platform_admin']), async (req, res) => {
  try { res.json(await updateCompany(req, req.platform!, req.params.id, req.body ?? {})) } catch (error) { fail(res, error, 'Could not save the change') }
})
