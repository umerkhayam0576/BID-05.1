import 'express-async-errors' // route handlers that throw asynchronously reach the error handler instead of crashing the process
import 'dotenv/config'
import express from 'express'
import path from 'path'
import { createServer as createViteServer } from 'vite'
import { authRoutes } from './server/auth/routes'
import { financeRoutes } from './server/finance/routes'
import { stripeRoutes } from './server/stripe/routes'
import { portalRoutes } from './server/portal/routes'
import { sanitizeServerErrors } from './server/middleware/safeErrors'
import { workspaceRoutes } from './server/workspace/routes'
import { leaveRoutes } from './server/hr/leaveRoutes'
import { sql } from 'drizzle-orm'
import { db } from './server/db'
import { rejectCrossSiteWrites } from './server/middleware/sameOrigin'
import { baseSecurityHeaders, serveFrontend } from './server/middleware/securityHeaders'
import { payslipRoutes } from './server/hr/payslipRoutes'
import { advanceRoutes } from './server/hr/advanceRoutes'
import { offboardingRoutes } from './server/hr/offboardingRoutes'
import { peopleRecordsRoutes } from './server/hr/peopleRecordsRoutes'
import { contractorRoutes } from './server/hr/contractorRoutes'
import { bidTrackerRoutes } from './server/sales/bids'
import { communicationRoutes } from './server/communications/routes'
import { groupRoutes } from './server/groups/routes'
import { projectRoutes } from './server/projects/routes'
import { projectOpsRoutes } from './server/projects/operations'
import { rfiRoutes } from './server/projects/rfis'
import { contractRoutes } from './server/projects/contracts'
import { reserveRoutes } from './server/reserve/routes'
import { statementRoutes } from './server/statements/routes'
import { companyBillingRoutes } from './server/billing/routes'
import { supportRequestRoutes } from './server/support/ticketRoutes'
import { dataRightsRoutes } from './server/dataRights/routes'
import { requestLog, requestLogEnabled } from './server/middleware/requestLog'
import { personalStatementRoutes } from './server/statements/personal'
import { financeOverviewRoutes } from './server/finance/overview'
import { reportRoutes } from './server/reports/routes'
import { mobileRoutes } from './server/mobile/routes'
import { bankLinkRoutes } from './server/bankLinks/routes'
import { connectedAppRoutes } from './server/connectedApps/routes'
import { clientAreaRoutes } from './server/clientPortal/routes'
import { entityDashboardRoutes } from './server/entity/dashboard'
import { homeRoutes } from './server/home/routes'
import { wealthRoutes } from './server/personal-finance/wealth'
import { legalRoutes } from './server/ownership-legal/legal'
import './server/reserve/service'
import { qualityRoutes } from './server/quality/routes'
import { salesRoutes } from './server/sales/routes'
import { telephonyRoutes, telephonyWebhookRoutes } from './server/telephony/routes'
import { commissionRoutes } from './server/commissions/routes'
import { timeRoutes } from './server/time/routes'
import { systemRoutes } from './server/jobs/routes'
import { clientPortalRoutes } from './server/clients/routes'
import { approvalRoutes } from './server/approvals/routes'
import { charityRoutes } from './server/charity/routes'
import { expenseRoutes } from './server/expenses/routes'
import { serviceRoutes } from './server/services/routes'
import { paymentFeedRoutes, paymentWebhookRoutes } from './server/payments/feeds/routes'
import { loanRoutes } from './server/loans/routes'
import { ledgerRoutes } from './server/ledger/routes'
import { paymentRoutes } from './server/payments/routes'
import { distributionRoutes } from './server/distributions/routes'
import { supportRoutes } from './server/support/routes'
import { platformRoutes } from './server/platform/routes'
import { denialLogger } from './server/security/denials'
import { automationRoutes } from './server/security/routes'
import { startScheduler } from './server/jobs/scheduler'
import { requireAuthentication } from './server/auth/middleware'
import { entityRoutes } from './server/entity/routes'
import { personalFinanceRoutes } from './server/personal-finance/routes'
import { ownershipLegalRoutes } from './server/ownership-legal/routes'
import { validateStorageConfiguration } from './server/projects/fileStorage'

export function createApp() {
  const app = express()
  // Do not tell visitors which framework answers (X-Powered-By).
  app.disable('x-powered-by')

  // How many reverse proxies sit in front of this server (0 or unset: none). Needed so req.ip is the visitor, not the proxy.
  const trustedProxies = Number(process.env.TRUST_PROXY ?? 0)
  if (Number.isInteger(trustedProxies) && trustedProxies > 0) app.set('trust proxy', trustedProxies)

  const allowedOrigins = (process.env.ALLOWED_ORIGINS || process.env.APP_URL || 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)

  // Optional one-line-per-request log (REQUEST_LOG=on): for finding out whether a request reached this server. Never logs bodies, queries or cookies.
  if (requestLogEnabled()) app.use(requestLog())

  app.use(baseSecurityHeaders)
  app.use((req, res, next) => {
    const origin = req.header('origin')
    if (origin && allowedOrigins.includes(origin)) {
      res.header('Access-Control-Allow-Origin', origin)
      res.header('Vary', 'Origin')
    }
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-User-Id')
    res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
    res.header('Access-Control-Allow-Credentials', 'true')
    if (req.method === 'OPTIONS') return res.sendStatus(204)
    next()
  })

  app.use('/api', rejectCrossSiteWrites(allowedOrigins))

  // rawBody is kept for provider webhook signature verification (HMAC is computed over the exact bytes).
  app.use(express.json({
    limit: '8mb',
    verify: (req, _res, buf) => { (req as express.Request & { rawBody?: Buffer }).rawBody = buf },
  }))
  app.use(sanitizeServerErrors)
  app.use(denialLogger)
  app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')))

  app.use('/api/auth', authRoutes)
  app.use('/api/stripe', stripeRoutes)
  app.use('/api/entities', requireAuthentication, entityDashboardRoutes)
  app.use('/api/entities', requireAuthentication, entityRoutes)
  app.use('/api/personal-finance/statements', requireAuthentication, personalStatementRoutes)
  app.use('/api/personal-finance', requireAuthentication, wealthRoutes)
  app.use('/api/personal-finance', requireAuthentication, personalFinanceRoutes)
  app.use('/api/ownership-legal', requireAuthentication, legalRoutes)
  app.use('/api/ownership-legal', requireAuthentication, ownershipLegalRoutes)

  // All authenticated application APIs must pass through request authentication.
  // The x-user-id header remains supported only in non-production development when explicitly enabled.
  app.use('/api/portal', requireAuthentication, portalRoutes)
  app.use('/api/workspace/hr/leave', requireAuthentication, leaveRoutes)
  app.use('/api/workspace/hr/advances', requireAuthentication, advanceRoutes)
  app.use('/api/workspace/hr/offboarding', requireAuthentication, offboardingRoutes)
  app.use('/api/workspace/hr/records', requireAuthentication, peopleRecordsRoutes)
  app.use('/api/workspace/contractors', requireAuthentication, contractorRoutes)
  app.use('/api/bid-tracker', requireAuthentication, bidTrackerRoutes)
  app.use('/api/workspace/hr', requireAuthentication, payslipRoutes)
  app.use('/api/workspace', requireAuthentication, workspaceRoutes)
  app.use('/api/comms', requireAuthentication, communicationRoutes)
  app.use('/api/groups', requireAuthentication, groupRoutes)
  // Operations first: fixed paths such as /workload must not be read as a project id by the main router.
  app.use('/api/rfis', requireAuthentication, rfiRoutes)
  app.use('/api/contracts', requireAuthentication, contractRoutes)
  app.use('/api/reserve', requireAuthentication, reserveRoutes)
  app.use('/api/statements', requireAuthentication, statementRoutes)
  app.use('/api/billing', requireAuthentication, companyBillingRoutes)
  app.use('/api/support-requests', requireAuthentication, supportRequestRoutes)
  app.use('/api/data-rights', requireAuthentication, dataRightsRoutes)
  app.use('/api/finance-overview', requireAuthentication, financeOverviewRoutes)
  app.use('/api/home', requireAuthentication, homeRoutes)
  app.use('/api/reports', requireAuthentication, reportRoutes)
  app.use('/api/mobile', mobileRoutes)
  app.use('/api/bank-links', requireAuthentication, bankLinkRoutes)
  app.use('/api/connected-apps', connectedAppRoutes)
  app.use('/api/client-portal', requireAuthentication, clientAreaRoutes)
  app.use('/api/projects', requireAuthentication, projectOpsRoutes)
  app.use('/api/projects', requireAuthentication, qualityRoutes)
  app.use('/api/projects', requireAuthentication, projectRoutes)
  app.use('/api/sales', requireAuthentication, salesRoutes)
  app.use('/api/telephony', requireAuthentication, telephonyRoutes)
  app.use('/api/commissions', requireAuthentication, commissionRoutes)
  app.use('/api/time', requireAuthentication, timeRoutes)
  app.use('/api/system', requireAuthentication, systemRoutes)
  app.use('/api/clients', requireAuthentication, clientPortalRoutes)
  app.use('/api/approvals', requireAuthentication, approvalRoutes)
  app.use('/api/charity', requireAuthentication, charityRoutes)
  app.use('/api/expenses', requireAuthentication, expenseRoutes)
  app.use('/api/services', requireAuthentication, serviceRoutes)
  app.use('/api/payment-feeds', requireAuthentication, paymentFeedRoutes)
  // Providers cannot sign in; each delivery proves itself with an unguessable address and a signature (see server/payments/feeds).
  app.use('/api/payment-webhooks', paymentWebhookRoutes)
  app.use('/api/loans', requireAuthentication, loanRoutes)
  app.use('/api/ledger', requireAuthentication, ledgerRoutes)
  app.use('/api/payments', requireAuthentication, paymentRoutes)
  app.use('/api/distributions', requireAuthentication, distributionRoutes)
  app.use('/api/support-access', requireAuthentication, supportRoutes)
  app.use('/api/platform', requireAuthentication, platformRoutes)
  app.use('/api/automations', requireAuthentication, automationRoutes)
  // Public by design: authenticated by secret URL token and provider signature, never by session.
  app.use('/api/telephony-webhooks', telephonyWebhookRoutes)
  app.use('/api/finance', requireAuthentication, financeRoutes)

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'bid-exact-erp', status: 'online' }))
  // Readiness: can this server actually serve requests? It answers 503 when the database cannot be reached, so a load balancer or a
  // deployment script can hold traffic back. It reveals nothing beyond up or down.
  app.get('/api/health/ready', async (_req, res) => {
    try {
      await db.execute(sql`select 1`)
      return res.json({ ok: true, database: 'up' })
    } catch {
      return res.status(503).json({ ok: false, database: 'down' })
    }
  })

  // Final error handler: log the real error, never return stack traces or internals.
  app.use((error: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error)
    const status = Number(error?.status ?? error?.statusCode)
    if (status >= 400 && status < 500) return res.status(status).json({ error: error?.message || 'Bad request' })
    console.error(`[server] unhandled error on ${req.method} ${req.originalUrl}:`, error)
    return res.status(500).json({ error: 'Internal server error' })
  })

  return app
}

export async function startServer() {
  if (process.env.NODE_ENV === 'production') validateStorageConfiguration()
  const app = createApp()
  const PORT = Number(process.env.PORT || 3000)

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    })
    app.use(vite.middlewares)
  } else {
    serveFrontend(app, path.join(process.cwd(), 'dist'))
  }

  // Behind a reverse proxy, set HOST=127.0.0.1 (or the private address) so the app port is not reachable from outside. Default: all interfaces.
  const HOST = process.env.HOST?.trim() || '0.0.0.0'
  app.listen(PORT, HOST, () => {
    console.log(`[server] running on http://${HOST}:${PORT}`)
    startScheduler()
  })

  return app
}

if (process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    console.error('[server] failed to start:', err)
  })
}
