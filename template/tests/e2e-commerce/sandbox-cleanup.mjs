import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { removeOwnedPersistDir } from './stop-server.mjs'

const STALE_WINDOW_MS = 2 * 60 * 60 * 1000
const MANIFEST_DIR = resolve(process.cwd(), 'test-results', 'sandbox-manifests')

async function stripeRequest(secretKey, path, method = 'GET', body = null, idempotencyKey = null) {
  if (!secretKey.startsWith('sk_test_')) {
    throw new Error('Refusing Stripe cleanup: key must start with sk_test_.')
  }
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: body ? new URLSearchParams(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  const payload = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, payload }
}

async function cleanupStripeItem(entry, env, report) {
  const key = env.STRIPE_TEST_SECRET_KEY || env.STRIPE_SECRET_KEY || ''
  if (!key.startsWith('sk_test_')) {
    report.warnings.push(`stripe ${entry.kind} ${entry.id}: skipped (missing sk_test_ key)`)
    return
  }
  if (entry.kind === 'subscription') {
    const check = await stripeRequest(key, `/subscriptions/${encodeURIComponent(entry.id)}`)
    if (check.payload?.livemode === true) {
      throw new Error(`ABORT: Stripe subscription ${entry.id} reports livemode=true.`)
    }
    if (!check.ok || check.payload?.status === 'canceled') return
    const del = await stripeRequest(
      key,
      `/subscriptions/${encodeURIComponent(entry.id)}?invoice_now=false&prorate=false`,
      'DELETE',
    )
    report.cleaned.push({ provider: 'stripe', kind: 'subscription', id: entry.id, ok: del.ok, status: del.payload?.status ?? del.status })
    return
  }
  if (entry.kind === 'checkout_session') {
    const check = await stripeRequest(key, `/checkout/sessions/${encodeURIComponent(entry.id)}`)
    if (check.payload?.livemode === true) {
      throw new Error(`ABORT: Stripe session ${entry.id} reports livemode=true.`)
    }
    if (check.payload?.status !== 'open') return
    const exp = await stripeRequest(key, `/checkout/sessions/${encodeURIComponent(entry.id)}/expire`, 'POST')
    report.cleaned.push({ provider: 'stripe', kind: 'checkout_session', id: entry.id, ok: exp.ok, status: exp.payload?.status ?? exp.status })
    return
  }
  if (entry.kind === 'payment_intent') {
    const check = await stripeRequest(key, `/payment_intents/${encodeURIComponent(entry.id)}`)
    if (check.payload?.livemode === true) {
      throw new Error(`ABORT: Stripe payment_intent ${entry.id} reports livemode=true.`)
    }
    if (check.payload?.status !== 'succeeded') return
    const refund = await stripeRequest(
      key,
      '/refunds',
      'POST',
      { payment_intent: entry.id, reason: 'requested_by_customer' },
      `starter-e2e-refund-${entry.id}`,
    )
    let finalStatus = refund.payload?.status ?? String(refund.status)
    if (refund.ok && refund.payload?.id && finalStatus === 'pending') {
      const polled = await stripeRequest(key, `/refunds/${encodeURIComponent(refund.payload.id)}`)
      finalStatus = polled.payload?.status ?? finalStatus
    }
    report.cleaned.push({ provider: 'stripe', kind: 'refund', id: entry.id, ok: refund.ok, status: finalStatus })
    if (finalStatus !== 'succeeded') {
      report.pendingManual.push({ provider: 'stripe', id: entry.id, status: finalStatus })
    }
  }
}

async function dodoRequest(apiKey, path, method = 'GET', body = null, idempotencyKey = null) {
  const res = await fetch(`https://test.dodopayments.com${path}`, {
    method,
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  const payload = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, payload }
}

async function cleanupDodoItem(entry, env, report) {
  const apiKey = env.DODO_API_KEY || ''
  const businessId = env.DODO_BUSINESS_ID || ''
  if (!apiKey || !businessId) {
    report.warnings.push(`dodo ${entry.kind} ${entry.id}: skipped (missing DODO_API_KEY / DODO_BUSINESS_ID)`)
    return
  }
  if (entry.kind === 'subscription') {
    const check = await dodoRequest(apiKey, `/subscriptions/${encodeURIComponent(entry.id)}`)
    if (check.ok && check.payload?.business_id && check.payload.business_id !== businessId) {
      throw new Error(`ABORT: Dodo subscription ${entry.id} belongs to another business_id.`)
    }
    if (!check.ok || check.payload?.status === 'cancelled') return
    const patch = await dodoRequest(
      apiKey,
      `/subscriptions/${encodeURIComponent(entry.id)}`,
      'PATCH',
      { status: 'cancelled', cancel_at_next_billing_date: false },
      `starter-e2e-cancel-${entry.id}`,
    )
    report.cleaned.push({ provider: 'dodo', kind: 'subscription', id: entry.id, ok: patch.ok, status: patch.payload?.status ?? patch.status })
    return
  }
  if (entry.kind === 'payment') {
    const check = await dodoRequest(apiKey, `/payments/${encodeURIComponent(entry.id)}`)
    if (check.ok && check.payload?.business_id && check.payload.business_id !== businessId) {
      throw new Error(`ABORT: Dodo payment ${entry.id} belongs to another business_id.`)
    }
    if (!check.ok || check.payload?.status !== 'succeeded') return
    const refund = await dodoRequest(
      apiKey,
      '/refunds',
      'POST',
      { payment_id: entry.id, reason: 'E2E sandbox cleanup' },
      `starter-e2e-refund-${entry.id}`,
    )
    const status = refund.payload?.status ?? String(refund.status)
    report.cleaned.push({ provider: 'dodo', kind: 'refund', id: entry.id, ok: refund.ok, status })
    if (status !== 'succeeded') {
      report.pendingManual.push({ provider: 'dodo', id: entry.id, status })
    }
  }
}

async function cleanupWaffoItem(entry, env, report) {
  if (!env.WAFFO_MERCHANT_ID || !env.WAFFO_PRIVATE_KEY || !env.WAFFO_STORE_ID) {
    report.warnings.push(`waffo ${entry.kind} ${entry.id}: skipped (missing Waffo test credentials)`)
    return
  }
  const { WaffoPancake } = await import('@waffo/pancake-ts')
  const client = new WaffoPancake({
    merchantId: env.WAFFO_MERCHANT_ID,
    privateKey: env.WAFFO_PRIVATE_KEY,
    environment: 'test',
    fetch: (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) }),
  })
  if (entry.kind === 'subscription') {
    const result = await client.orders.cancelSubscription(
      { orderId: entry.id },
      { idempotencyKey: `starter-e2e-cancel-${entry.id}` },
    )
    // Waffo returns `canceling` (stops at period end) for active test subscriptions; report honestly.
    const finalStatus = result?.status ?? 'canceling'
    report.cleaned.push({ provider: 'waffo', kind: 'subscription', id: entry.id, ok: true, status: finalStatus })
    return
  }
  if (entry.kind === 'payment' && entry.accountId && entry.amountStr && entry.currency) {
    const { token } = await client.auth.issueSessionToken({ storeId: env.WAFFO_STORE_ID, buyerIdentity: entry.accountId })
    const { ticket } = await client.customer(token).createRefundTicket(
      {
        paymentId: entry.id,
        reason: 'E2E sandbox cleanup',
        requestedAmount: { amount: entry.amountStr, currency: entry.currency },
        refundTicketMerchantExternalId: `starter-e2e-refund-${entry.id}`.slice(0, 128),
      },
      { idempotencyKey: `starter-e2e-refund-${entry.id}` },
    )
    const status = ticket.executedAt || ticket.status === 'succeeded' ? 'succeeded' : 'pending'
    report.cleaned.push({ provider: 'waffo', kind: 'refund', id: entry.id, ok: true, status })
    if (status !== 'succeeded') {
      report.pendingManual.push({ provider: 'waffo', id: entry.id, status })
    }
  }
}

export async function cleanupManifestFile(manifestPath, env = process.env) {
  const report = { manifest: manifestPath, cleaned: [], warnings: [], pendingManual: [] }
  if (!existsSync(manifestPath)) return report
  const lines = readFileSync(manifestPath, 'utf8').split(/\r?\n/).filter(Boolean)
  const seen = new Set()
  for (const line of lines) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const dedupeKey = `${entry.provider}:${entry.kind}:${entry.id}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    if (entry.provider === 'stripe') await cleanupStripeItem(entry, env, report)
    else if (entry.provider === 'dodo') await cleanupDodoItem(entry, env, report)
    else if (entry.provider === 'waffo') await cleanupWaffoItem(entry, env, report)
  }
  if (report.pendingManual.length === 0) {
    rmSync(manifestPath, { force: true })
  }
  return report
}

export function cleanupStaleTempDirs(maxAgeMs = STALE_WINDOW_MS) {
  const removed = []
  const nowMs = Date.now()
  for (const entry of readdirSync(tmpdir())) {
    if (!entry.startsWith('a7s-commerce-e2e-')) continue
    const full = join(tmpdir(), entry)
    try {
      const info = statSync(full)
      if (info.isDirectory() && nowMs - info.mtimeMs >= maxAgeMs) {
        if (removeOwnedPersistDir(full)) removed.push(full)
      }
    } catch {
      // Ignore concurrent cleanup.
    }
  }
  return removed
}

async function main() {
  if (process.env.COMMERCE_MODE === 'live') {
    throw new Error('Refusing sandbox cleanup while COMMERCE_MODE=live.')
  }
  const { values } = parseArgs({
    options: {
      'run-id': { type: 'string' },
      'all-stale': { type: 'boolean', default: false },
    },
  })
  const reports = []
  if (values['run-id']) {
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(values['run-id'])) {
      throw new Error('Invalid --run-id value.')
    }
    reports.push(await cleanupManifestFile(join(MANIFEST_DIR, `${values['run-id']}.jsonl`)))
    const dir = join(tmpdir(), `a7s-commerce-e2e-${values['run-id']}`)
    removeOwnedPersistDir(dir, values['run-id'])
  } else if (values['all-stale']) {
    const nowMs = Date.now()
    if (existsSync(MANIFEST_DIR)) {
      for (const file of readdirSync(MANIFEST_DIR).filter((name) => name.endsWith('.jsonl'))) {
        const full = join(MANIFEST_DIR, file)
        if (nowMs - statSync(full).mtimeMs >= STALE_WINDOW_MS) {
          reports.push(await cleanupManifestFile(full))
        }
      }
    }
    cleanupStaleTempDirs(STALE_WINDOW_MS)
  } else {
    process.stdout.write('Usage: node tests/e2e-commerce/sandbox-cleanup.mjs --run-id <id> | --all-stale\n')
    return
  }
  process.stdout.write(JSON.stringify({ ok: true, reports }, null, 2) + '\n')
}

function isMainModule() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainModule()) {
  main().catch((error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}
