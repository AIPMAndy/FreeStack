import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac, sign } from 'node:crypto'
import type { AdminDatabase, AdminPrincipal } from '../../src/admin/control-plane/contracts.ts'
import { resolveEffectiveRuntimeEnv } from '../../src/admin/runtime-env.ts'
import { paymentProof } from '../../src/commerce/billing/catalog.ts'
import type { Adapters, BillingEnv, Order, PaymentAdapter } from '../../src/commerce/billing/types.ts'
import { sql, type Database } from '../../src/commerce/db.ts'
import baseWorker from '../../src/commerce/entry.ts'
import { dodoAdapter } from '../../src/commerce/providers/dodo.ts'
import { stripeAdapter } from '../../src/commerce/providers/stripe.ts'
import { waffoAdapter } from '../../src/commerce/providers/waffo.ts'
import { revokeRedeemRecord } from '../../src/commerce/redeem.ts'
import { commerce } from '../../src/commerce/worker.ts'
import { buildDodoPaymentResponse } from './contract-fixtures/dodo.ts'
import { buildStripeSessionResponse } from './contract-fixtures/stripe.ts'
import { buildWaffoOrderCompletedData } from './contract-fixtures/waffo.ts'

type UpstreamHandler = (url: string, init?: RequestInit) => Response | Promise<Response>
type MockEnv = BillingEnv & {
  E2E_COMMERCE_MOCK?: string
  E2E_WAFFO_PRIVATE_KEY?: string
  E2E_ADMIN_TEST_TOKEN?: string
  COMMERCE_PASSWORD_AUTH?: string
  COMMERCE_REDEEM_ENABLED?: string
  DODO_BUSINESS_ID?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  DODO_API_KEY?: string
  DODO_WEBHOOK_SECRET?: string
  WAFFO_MERCHANT_ID?: string
  WAFFO_STORE_ID?: string
  WAFFO_PRIVATE_KEY?: string
  WAFFO_WEBHOOK_PUBLIC_KEY?: string
}

const upstreamAls = new AsyncLocalStorage<UpstreamHandler>()
const ALLOWED_PROVIDER_HOSTS = new Set(['api.stripe.com', 'test.dodopayments.com', 'api.waffo.ai'])
const realFetch = globalThis.fetch.bind(globalThis)
let fetchPatched = false

function ensureFetchHook() {
  if (fetchPatched) return
  fetchPatched = true
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const handler = upstreamAls.getStore()
    if (handler) {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      try {
        const parsed = new URL(rawUrl)
        if (ALLOWED_PROVIDER_HOSTS.has(parsed.hostname)) {
          return Promise.resolve(handler(rawUrl, init))
        }
      } catch {
        // Fall through to real fetch.
      }
    }
    return realFetch(input, init)
  }
}

function isMockAllowed(request: Request, env: MockEnv): boolean {
  if (env.E2E_COMMERCE_MOCK !== '1') return false
  const hostname = new URL(request.url).hostname
  return hostname === '127.0.0.1' || hostname === 'localhost'
}

function wrapAdapter(real: PaymentAdapter, provider: string): PaymentAdapter {
  return {
    ...real,
    checkoutEnabled: true,
    // Keep production `secureUrl()` strict HTTPS check intact: return a virtual HTTPS mock cashier URL.
    async create(order, _binding, returnUrl) {
      const cashierUrl = new URL('https://mock-cashier.local/__e2e-cashier')
      cashierUrl.searchParams.set('provider', provider)
      cashierUrl.searchParams.set('order', order.id)
      cashierUrl.searchParams.set('return', returnUrl)
      return { id: `mock_cs_${order.id}`, url: cashierUrl.href }
    },
    // Always delegate webhook signature verification and payload parsing to the REAL production adapter.
    read: (request, raw) => real.read(request, raw),
    async portal() {
      return 'https://mock-cashier.local/__e2e-portal'
    },
    async refund(input) {
      return { refundRef: `mock_re_${input.idempotencyKey.slice(0, 24)}`, status: 'succeeded' }
    },
    async cancelSubscription() {},
    async fetchReceiptUrl(paymentRef) {
      return { url: `https://pay.stripe.com/receipts/${encodeURIComponent(paymentRef)}`, kind: 'receipt' }
    },
  }
}

function e2eMakeAdapters(env: MockEnv): Adapters {
  const out: Adapters = {}
  if (env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET) {
    out.stripe = wrapAdapter(stripeAdapter('test', env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET), 'stripe')
  }
  if (env.DODO_API_KEY && env.DODO_WEBHOOK_SECRET && env.DODO_BUSINESS_ID) {
    out.dodo = wrapAdapter(dodoAdapter('test', env.DODO_API_KEY, env.DODO_WEBHOOK_SECRET, env.DODO_BUSINESS_ID, env), 'dodo')
  }
  if (env.WAFFO_MERCHANT_ID && env.WAFFO_PRIVATE_KEY && env.WAFFO_STORE_ID) {
    out.waffo = wrapAdapter(
      waffoAdapter('test', env.WAFFO_MERCHANT_ID, env.WAFFO_PRIVATE_KEY, env.WAFFO_STORE_ID, env.WAFFO_WEBHOOK_PUBLIC_KEY),
      'waffo',
    )
  }
  return out
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function signStripe(raw: string, secret: string, tsSec = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', secret).update(`${tsSec}.${raw}`).digest('hex')
  return { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${tsSec},v1=${sig}` }
}

function signDodo(raw: string, secret: string, eventId: string, tsSec = Math.floor(Date.now() / 1000)) {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const sig = createHmac('sha256', key).update(`${eventId}.${tsSec}.${raw}`).digest('base64')
  return {
    'Content-Type': 'application/json',
    'webhook-id': eventId,
    'webhook-timestamp': String(tsSec),
    'webhook-signature': `v1,${sig}`,
  }
}

function signWaffo(raw: string, privateKeyPem: string, tsMs = Date.now()) {
  const sig = sign('RSA-SHA256', Buffer.from(`${tsMs}.${raw}`), privateKeyPem).toString('base64')
  return { 'Content-Type': 'application/json', 'X-Waffo-Signature': `t=${tsMs},v1=${sig}` }
}

function requireAdminHelperToken(request: Request, env: MockEnv): boolean {
  const expected = env.E2E_ADMIN_TEST_TOKEN ?? ''
  if (!expected) return false
  return request.headers.get('X-E2E-Token') === expected
}

async function deliverSignedWebhook(
  env: MockEnv,
  provider: string,
  origin: string,
  bodyObj: Record<string, unknown>,
  headers: Record<string, string>,
  upstreamHandler: UpstreamHandler,
  waitUntil?: (p: Promise<unknown>) => void,
) {
  const raw = JSON.stringify(bodyObj)
  const req = new Request(`${origin}/api/commerce/webhooks/${provider}`, {
    method: 'POST',
    headers,
    body: raw,
  })
  return upstreamAls.run(upstreamHandler, () =>
    commerce(req, env as Parameters<typeof commerce>[1], (e) => e2eMakeAdapters(e as MockEnv), waitUntil),
  )
}

async function handleCashierComplete(
  request: Request,
  env: MockEnv,
  origin: string,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<Response> {
  const db = env.COMMERCE_DB as Database | undefined
  if (!db) return Response.json({ error: 'no_db' }, { status: 500 })
  const payload = (await request.json().catch(() => ({}))) as {
    orderId?: string
    action?: 'paid' | 'failed' | 'expired'
    eventId?: string
    paymentRef?: string
  }
  const orderId = String(payload.orderId ?? '')
  const action = payload.action ?? 'paid'
  const order = await sql(db, 'SELECT * FROM starter_orders WHERE id = ?', orderId).first<Order>()
  if (!order) return Response.json({ error: 'order_not_found' }, { status: 404 })

  const proof = await paymentProof(env, order)
  const eventId = payload.eventId || `evt_e2e_${order.provider}_${action}_${order.id}`
  const paymentRef = payload.paymentRef || `pay_e2e_${order.id.slice(0, 12)}`
  const checkoutRef = order.checkout_ref || `mock_cs_${order.id}`
  const customerRef = `cus_e2e_${order.account_id.slice(0, 10)}`

  if (order.provider === 'stripe') {
    const type = action === 'paid' ? 'checkout.session.completed' : action === 'expired' ? 'checkout.session.expired' : 'payment_intent.payment_failed'
    const body = {
      id: eventId,
      type,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: { id: action === 'failed' ? paymentRef : checkoutRef } },
    }
    const headers = signStripe(JSON.stringify(body), env.STRIPE_WEBHOOK_SECRET!)
    const res = await deliverSignedWebhook(
      env,
      'stripe',
      origin,
      body,
      headers,
      (url) => {
        if (url.includes('/v1/checkout/sessions/')) {
          return Response.json(buildStripeSessionResponse({
            orderId: order.id,
            proof,
            checkoutRef,
            productRef: order.product_ref,
            amount: order.minor_amount,
            currency: order.currency,
            paymentRef,
            customerRef,
          }, action === 'paid' ? 'paid' : 'expired'))
        }
        if (url.includes('/v1/payment_intents/')) {
          return Response.json({
            id: paymentRef,
            status: 'requires_payment_method',
            metadata: { starter_order: order.id, starter_proof: proof },
          })
        }
        return Response.json({ error: `unmocked stripe url: ${url}` }, { status: 500 })
      },
      waitUntil,
    )
    return Response.json({ delivered: res.ok, status: res.status, eventId, paymentRef, orderId: order.id }, { status: res.status })
  }

  if (order.provider === 'dodo') {
    const type = action === 'paid' ? 'payment.succeeded' : action === 'expired' ? 'payment.cancelled' : 'payment.failed'
    const body = {
      business_id: env.DODO_BUSINESS_ID!,
      type,
      timestamp: new Date().toISOString(),
      data: { payment_id: paymentRef },
    }
    const headers = signDodo(JSON.stringify(body), env.DODO_WEBHOOK_SECRET!, eventId)
    const res = await deliverSignedWebhook(
      env,
      'dodo',
      origin,
      body,
      headers,
      (url) => {
        if (url.includes('/payments/')) {
          return Response.json(buildDodoPaymentResponse({
            businessId: env.DODO_BUSINESS_ID!,
            paymentRef,
            orderId: order.id,
            proof,
            productRef: order.product_ref,
            amount: order.minor_amount,
            currency: order.currency,
            customerId: customerRef,
            customerEmail: 'e2e@local.test',
            status: action === 'paid' ? 'succeeded' : 'failed',
          }))
        }
        return Response.json({ error: `unmocked dodo url: ${url}` }, { status: 500 })
      },
      waitUntil,
    )
    return Response.json({ delivered: res.ok, status: res.status, eventId, paymentRef, orderId: order.id }, { status: res.status })
  }

  if (order.provider === 'waffo') {
    const eventType = action === 'paid' ? 'order.completed' : 'order.expired'
    const body = {
      eventType,
      eventId,
      mode: 'test',
      storeId: env.WAFFO_STORE_ID!,
      timestamp: new Date().toISOString(),
      data: buildWaffoOrderCompletedData({
        orderId: order.id,
        proof,
        accountId: order.account_id,
        productRef: order.product_ref,
        sku: order.sku,
        paymentRef,
        minorAmount: order.minor_amount,
        currency: order.currency,
      }),
    }
    const headers = signWaffo(JSON.stringify(body), env.E2E_WAFFO_PRIVATE_KEY!)
    const res = await deliverSignedWebhook(
      env,
      'waffo',
      origin,
      body,
      headers,
      (url) => Response.json({ error: `unmocked waffo url: ${url}` }, { status: 500 }),
      waitUntil,
    )
    return Response.json({ delivered: res.ok, status: res.status, eventId, paymentRef, orderId: order.id }, { status: res.status })
  }

  return Response.json({ error: 'unsupported_provider' }, { status: 400 })
}

async function handleCustomWebhook(
  request: Request,
  env: MockEnv,
  origin: string,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<Response> {
  const input = (await request.json()) as {
    provider: 'stripe' | 'dodo' | 'waffo'
    eventId?: string
    body: Record<string, unknown>
    upstream?: Record<string, unknown>
  }
  const raw = JSON.stringify(input.body)
  let headers: Record<string, string>
  if (input.provider === 'stripe') {
    headers = signStripe(raw, env.STRIPE_WEBHOOK_SECRET!)
  } else if (input.provider === 'dodo') {
    headers = signDodo(raw, env.DODO_WEBHOOK_SECRET!, input.eventId ?? `evt_dodo_${Date.now()}`)
  } else {
    headers = signWaffo(raw, env.E2E_WAFFO_PRIVATE_KEY!)
  }
  const upstream = input.upstream ?? {}
  const res = await deliverSignedWebhook(
    env,
    input.provider,
    origin,
    input.body,
    headers,
    (url) => {
      for (const [needle, responseBody] of Object.entries(upstream)) {
        if (url.includes(needle)) return Response.json(responseBody)
      }
      return Response.json({ error: `unmocked upstream: ${url}` }, { status: 500 })
    },
    waitUntil,
  )
  const text = await res.text()
  return new Response(text, {
    status: res.status,
    headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/json' },
  })
}

async function handleState(env: MockEnv): Promise<Response> {
  const db = env.COMMERCE_DB as Database
  const read = async (query: string) => (await sql(db, query).all()).results
  return Response.json({
    orders: await read('SELECT id, account_id, provider, environment, sku, kind, status, subscription_status, subscription_ref FROM starter_orders ORDER BY created DESC'),
    charges: await read('SELECT id, order_id, provider, payment_ref, minor_amount, units, refunded FROM starter_charges ORDER BY id'),
    ledger: await read('SELECT batch_id, task_id, action, units FROM starter_credit_ledger ORDER BY batch_id, action'),
    refunds: await read('SELECT provider, refund_ref, payment_ref, amount, full_confirmed, status FROM starter_refunds ORDER BY created'),
    disputes: await read('SELECT provider, payment_ref, dispute_ref, status, stage, reclaim_applied, reclaimed_credits, shortfall_credits FROM starter_payment_disputes ORDER BY created_at'),
    reviews: await read('SELECT provider, event_ref, order_id, reason FROM starter_billing_reviews ORDER BY created'),
    freezes: await read('SELECT charge_id, dispute_payment_ref, window_id, created_window, previous_window_status FROM starter_dispute_freezes'),
    redeemCodes: await read('SELECT code, batch_no, status, redeemed_account_id FROM starter_redeem_codes'),
    redeemRecords: await read('SELECT id, code, kind, status, order_id, charge_id, reclaimed_credits FROM starter_redeem_records'),
    serviceWindows: await read('SELECT order_id, status, expires_at FROM starter_active_service_windows'),
    users: await read('SELECT id, login_hash, email_verified FROM starter_users'),
  })
}

async function handleSeed(request: Request, env: MockEnv): Promise<Response> {
  const db = env.COMMERCE_DB as Database
  const body = (await request.json()) as {
    op: 'set_email_verified' | 'create_redeem_batch' | 'revoke_redeem_record' | 'grant_credits' | 'order_proof'
    userId?: string
    orderId?: string
    accountId?: string
    emailVerified?: number
    batchNo?: string
    kind?: 'credits' | 'subscription'
    code?: string
    credits?: number
    planSku?: string
    durationDays?: number
    recordId?: string
    units?: number
  }
  const nowSec = Math.floor(Date.now() / 1000)

  if (body.op === 'order_proof' && body.orderId) {
    const order = await sql(db, 'SELECT * FROM starter_orders WHERE id = ?', body.orderId).first<Order>()
    if (!order) return Response.json({ error: 'order_not_found' }, { status: 404 })
    return Response.json({ orderId: order.id, productRef: order.product_ref, minorAmount: order.minor_amount, currency: order.currency, proof: await paymentProof(env, order) })
  }
  if (body.op === 'set_email_verified' && body.userId) {
    await sql(db, 'UPDATE starter_users SET email_verified = ? WHERE id = ?', body.emailVerified ? 1 : 0, body.userId).run()
    return Response.json({ ok: true })
  }
  if (body.op === 'create_redeem_batch' && body.batchNo && body.code && body.kind) {
    await db.batch([
      sql(
        db,
        `INSERT OR REPLACE INTO starter_redeem_batches(
          batch_no, name, kind, credits, plan_sku, duration_days, total_codes, environment, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, 'test', 'e2e-admin', ?, ?)`,
        body.batchNo,
        `E2E ${body.batchNo}`,
        body.kind,
        body.credits ?? 0,
        body.planSku ?? null,
        body.durationDays ?? null,
        nowSec,
        nowSec,
      ),
      sql(
        db,
        `INSERT OR REPLACE INTO starter_redeem_codes(code, batch_no, status, created_at) VALUES (?, ?, 'available', ?)`,
        body.code,
        body.batchNo,
        nowSec,
      ),
    ])
    return Response.json({ ok: true })
  }
  if (body.op === 'revoke_redeem_record' && body.recordId) {
    const principal: AdminPrincipal = {
      kind: 'human_owner',
      actorId: 'e2e-admin',
      roles: ['super_admin'],
      capabilities: new Set(['*']),
      authMethod: 'account_session',
      isEnvOwner: true,
    }
    const result = await revokeRedeemRecord(
      db as unknown as AdminDatabase,
      'test',
      principal,
      { recordId: body.recordId, reason: 'E2E in-use revocation check' },
    )
    return Response.json(result)
  }
  return Response.json({ error: 'unsupported_op' }, { status: 400 })
}

export default {
  ...baseWorker,
  async fetch(request: Request, env: MockEnv, ctx: { waitUntil?: (promise: Promise<unknown>) => void }) {
    ensureFetchHook()
    const reqEnv = (await resolveEffectiveRuntimeEnv(env)) as MockEnv
    const url = new URL(request.url)
    const waitUntil = typeof ctx?.waitUntil === 'function' ? (p: Promise<unknown>) => ctx.waitUntil?.(p) : undefined

    if (isMockAllowed(request, reqEnv)) {
      if (url.pathname === '/__e2e-cashier' && request.method === 'GET') {
        const provider = escapeHtml(url.searchParams.get('provider') ?? 'unknown')
        const order = escapeHtml(url.searchParams.get('order') ?? '')
        const returnTo = escapeHtml(url.searchParams.get('return') ?? '/account')
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>E2E Mock Cashier</title></head><body><h1>Mock Cashier (${provider})</h1><p id="order">${order}</p><button id="pay" type="button">Complete Payment</button><button id="fail" type="button">Simulate Failure</button><script>const q={orderId:${JSON.stringify(url.searchParams.get('order') ?? '')},returnTo:${JSON.stringify(url.searchParams.get('return') ?? '/account')}};async function go(action){await fetch('/__e2e-cashier/complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({orderId:q.orderId,action})});window.location.assign(q.returnTo);}document.getElementById('pay').onclick=()=>go('paid');document.getElementById('fail').onclick=()=>go('failed');</script><a id="back" href="${returnTo}">Return</a></body></html>`
        return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
      }
      if (url.pathname === '/__e2e-cashier/complete' && request.method === 'POST') {
        return handleCashierComplete(request, reqEnv, url.origin, waitUntil)
      }
      if (url.pathname === '/__e2e/webhook' && request.method === 'POST') {
        if (!requireAdminHelperToken(request, reqEnv)) return Response.json({ error: 'forbidden' }, { status: 403 })
        return handleCustomWebhook(request, reqEnv, url.origin, waitUntil)
      }
      if (url.pathname === '/__e2e/state' && request.method === 'GET') {
        if (!requireAdminHelperToken(request, reqEnv)) return Response.json({ error: 'forbidden' }, { status: 403 })
        return handleState(reqEnv)
      }
      if (url.pathname === '/__e2e/seed' && request.method === 'POST') {
        if (!requireAdminHelperToken(request, reqEnv)) return Response.json({ error: 'forbidden' }, { status: 403 })
        return handleSeed(request, reqEnv)
      }
      if (url.pathname.startsWith('/api/commerce/')) {
        return commerce(
          request,
          reqEnv as Parameters<typeof commerce>[1],
          (e) => e2eMakeAdapters(e as MockEnv),
          waitUntil,
        )
      }
    }

    return baseWorker.fetch(request, reqEnv as Parameters<typeof baseWorker.fetch>[1], ctx)
  },
}
