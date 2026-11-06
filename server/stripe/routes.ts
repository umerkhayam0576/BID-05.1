import express from 'express'
import crypto from 'node:crypto'
import { stripe, stripeIsConfigured } from './client'
import { requireAuthentication } from '../auth/middleware'
import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { invoicePaymentLinks } from '../db/app-schema'
import { applyGatewayPayment } from '../payments/links'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'

export const stripeRoutes = express.Router()

// Status and checkout are used from inside the signed-in app. Checkout creates sessions on the company's payment account for any amount
// the caller names, so it is limited to staff who manage that company's finances (not just anyone with an account), and every session
// is recorded in the audit trail. Only the webhook is public: it proves itself with Stripe's signature.
stripeRoutes.get('/status', requireAuthentication, (_req, res) => {
  res.json({
    configured: stripeIsConfigured(),
    hasWebhookSecret: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
    environment: process.env.STRIPE_SECRET_KEY?.startsWith('sk_live') ? 'live' : 'test',
  })
})

stripeRoutes.post('/checkout', requireAuthentication, express.json(), async (req, res) => {
  if (!stripeIsConfigured()) return res.status(503).json({ error: 'Stripe is not configured' })

  try {
    const { amount, description, referenceId, customerEmail, workspaceId: requestedWorkspace } = req.body as Record<string, unknown>
    const workspaceId = typeof requestedWorkspace === 'string' ? requestedWorkspace.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const ctx = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(ctx, 'finance.manage')
    const amountInCents = Number(amount)
    if (!Number.isInteger(amountInCents) || amountInCents <= 0 || amountInCents > 10_000_000) {
      return res.status(400).json({ error: 'amount must be a positive integer in cents' })
    }

    const safeDescription = String(description || 'Payment').slice(0, 200)
    const safeReferenceId = String(referenceId || crypto.randomUUID()).slice(0, 100)
    const session = await stripe.checkout.sessions.create({
      ui_mode: 'hosted_page',
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: { name: safeDescription },
          unit_amount: amountInCents,
        },
        quantity: 1,
      }],
      customer_email: typeof customerEmail === 'string' ? customerEmail : undefined,
      client_reference_id: safeReferenceId,
      metadata: { referenceId: safeReferenceId, workspaceId },
      success_url: `${process.env.APP_URL || 'http://localhost:3000'}?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.APP_URL || 'http://localhost:3000'}?payment=cancelled`,
      integration_identifier: `checkout_${crypto.randomBytes(4).toString('hex')}`,
    }, { idempotencyKey: `checkout_${safeReferenceId}` })

    await recordAudit(req, { workspaceId, action: 'stripe.checkout_created', entityType: 'checkout_session', entityId: session.id, after: { amountInCents, description: safeDescription } })
    return res.status(201).json({ id: session.id, url: session.url })
  } catch (error) {
    const message = (error as { message?: string })?.message ?? ''
    if (message === 'Authentication required') return res.status(401).json({ error: message })
    if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
    console.error('[stripe] checkout session creation failed', error)
    return res.status(500).json({ error: 'Unable to create checkout session' })
  }
})

stripeRoutes.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripeIsConfigured()) return res.status(503).send('Stripe is not configured')

  try {
    const signature = req.header('stripe-signature')
    if (!signature || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(400).send('Missing webhook signature')
    // The app-wide JSON parser has already read the body and kept the exact bytes (rawBody); the signature is over those bytes.
    const raw = (req as express.Request & { rawBody?: Buffer }).rawBody ?? req.body
    const event = stripe.webhooks.constructEvent(raw, signature, process.env.STRIPE_WEBHOOK_SECRET)

    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data.object
      if (session.payment_status === 'paid') {
        console.log('[stripe] payment completed', { sessionId: session.id, referenceId: session.metadata?.referenceId })
        // A payment made through one of our invoice payment links is applied to its invoice by itself.
        const internalLinkId = session.metadata?.linkId
        const stripePaymentLinkId = typeof session.payment_link === 'string' ? session.payment_link : null
        const [link] = internalLinkId
          ? await db.select().from(invoicePaymentLinks).where(and(eq(invoicePaymentLinks.id, internalLinkId), eq(invoicePaymentLinks.provider, 'stripe'))).limit(1)
          : stripePaymentLinkId
            ? await db.select().from(invoicePaymentLinks).where(and(eq(invoicePaymentLinks.externalRef, stripePaymentLinkId), eq(invoicePaymentLinks.provider, 'stripe'))).limit(1)
            : []
        if (link) {
          const currency = String(session.currency ?? '').toUpperCase()
          if (session.amount_total && link.status !== 'cancelled') {
            const result = await applyGatewayPayment({
              workspaceId: link.workspaceId, invoiceId: link.invoiceId, amount: (session.amount_total / 100).toFixed(2), currency,
              externalRef: `stripe:${typeof session.payment_intent === 'string' ? session.payment_intent : session.id}`,
              method: session.payment_method_types?.[0] ?? 'card', provider: 'stripe',
            })
            console.log('[stripe] payment link payment', { linkId: link.id, result: result.status })
          }
        }
      }
    }

    return res.json({ received: true })
  } catch (error) {
    if ((error as { type?: string }).type === 'StripeSignatureVerificationError' || !process.env.STRIPE_WEBHOOK_SECRET) {
      console.error('[stripe] webhook verification failed', error)
      return res.status(400).send('Invalid webhook signature')
    }
    // Verified, but we could not finish: Stripe is told to try again, and applying the same payment twice is impossible.
    console.error('[stripe] webhook processing failed', error)
    return res.status(500).send('Could not process the event')
  }
})
