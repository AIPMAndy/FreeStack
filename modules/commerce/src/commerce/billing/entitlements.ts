import { owner, readScopeGuard, scopeGuard, type AccountContext } from '../accounts.ts'
import { AVAILABLE_CREDIT_BATCH_PREDICATES } from '../credit-balance.ts'
import { now, sql, type Database } from '../db.ts'
import { hasCommerceTable } from '../signup-bonus.ts'
import { mode, secureReceiptUrl } from './catalog.ts'
import type { Adapters, BillingEnv, Mode, Order } from './types.ts'

export async function entitlements(db: Database, context: AccountContext) {
  const guard = readScopeGuard(context)
  const disputePredicate = (await hasCommerceTable(db, 'starter_payment_disputes'))
    ? `AND NOT EXISTS (
          SELECT 1 FROM starter_payment_disputes d
           WHERE d.charge_id = c.id AND d.status = 'open' AND d.stage <> 'warning'
        )`
    : ''
  const current = `FROM starter_charges c JOIN starter_orders o ON o.id = c.order_id
    LEFT JOIN starter_active_service_windows w ON w.charge_id = c.id AND w.status = 'active'
    WHERE o.account_id = ? AND c.refunded = 0 AND ${guard.condition}
      ${disputePredicate}
      AND (o.kind <> 'subscription' OR (
        COALESCE(o.subscription_status, 'active') NOT IN ('paused', 'ended')
        AND c.subscription_ref = o.subscription_ref
        AND w.id IS NOT NULL
        AND w.starts_at <= unixepoch() AND w.expires_at > unixepoch()
        AND NOT EXISTS (
          SELECT 1 FROM starter_subscription_periods p
           WHERE p.order_id = c.order_id
             AND p.subscription_ref = c.subscription_ref
             AND p.cycle_ref = c.cycle_ref
             AND p.conflict_event_ref IS NOT NULL
        )
      ))`
  const [balance, features, subscriptions] = await Promise.all([
    sql(db, `SELECT COALESCE(SUM(b.available), 0) AS units FROM starter_batch_balance b
      JOIN starter_charges c ON c.id = b.id JOIN starter_orders o ON o.id = c.order_id
      WHERE b.account_id = ? AND ${AVAILABLE_CREDIT_BATCH_PREDICATES}
        AND ${guard.condition}`,
    context.accountId, ...guard.values).first<{ units: number }>(),
    sql(db, `SELECT DISTINCT c.feature ${current} AND c.feature IS NOT NULL`, context.accountId, ...guard.values).all<{ feature: string }>(),
    sql(db, `SELECT DISTINCT o.id ${current} AND o.kind = 'subscription'`, context.accountId, ...guard.values).all<{ id: string }>(),
  ])
  return { units: balance?.units ?? 0, features: features.results.map(f => f.feature), subscriptions: subscriptions.results.map(s => s.id) }
}

function isMissingInvoiceTable(error: unknown): boolean {
  return error instanceof Error && /no such table: (main\.)?starter_charge_invoices\b/.test(error.message)
}

/**
 * Lazily backfills external receipt/invoice URLs for settled charges on an account.
 * Strictly capped at 10 charges per request to bound upstream provider latency.
 */
export async function backfillChargeReceipts(
  db: Database,
  env: BillingEnv,
  adapters: Adapters,
  context: AccountContext,
  orderId?: string | null,
): Promise<{ checked: number; updated: number; receipts: Record<string, string> }> {
  owner(context)
  const environment = mode(env)
  if (!environment) return { checked: 0, updated: 0, receipts: {} }
  const guard = scopeGuard(context)
  const orderFilter = orderId && orderId.length <= 128 ? ' AND o.id = ?' : ''
  const orderParams = orderId && orderId.length <= 128 ? [orderId] : []

  let missingRows: Array<{
    charge_id: string
    payment_ref: string
    order_id: string
    provider: string
    environment: Mode
    sku: string
    product_ref: string
    kind: Order['kind']
    units: number
    feature: string | null
    minor_amount: number
    currency: string
    allow_discount: number
    status: string
    created: number
    checkout_ref: string | null
    checkout_url: string | null
    customer_ref: string | null
    subscription_ref: string | null
    account_id: string
    buyer_id: string
  }> = []

  try {
    const res = await sql(
      db,
      `SELECT
          c.id AS charge_id,
          c.payment_ref,
          o.id AS order_id,
          o.provider,
          o.environment,
          o.sku,
          o.product_ref,
          o.kind,
          o.units,
          o.feature,
          o.minor_amount,
          o.currency,
          o.allow_discount,
          o.status,
          o.created,
          o.checkout_ref,
          o.checkout_url,
          o.customer_ref,
          o.subscription_ref,
          o.account_id,
          o.buyer_id
        FROM starter_charges c
        JOIN starter_orders o ON o.id = c.order_id
        LEFT JOIN starter_charge_invoices i ON i.charge_id = c.id
       WHERE o.account_id = ?
         AND o.environment = ?
         AND o.provider <> 'admin'
         AND o.provider <> 'redeem'
         AND o.provider <> 'bonus'
         AND i.charge_id IS NULL
         AND ${guard.condition}${orderFilter}
       ORDER BY o.created DESC, c.id DESC
       LIMIT 10`,
      context.accountId,
      environment,
      ...guard.values,
      ...orderParams,
    ).all<typeof missingRows[number]>()
    missingRows = res.results
  } catch (error) {
    if (isMissingInvoiceTable(error)) return { checked: 0, updated: 0, receipts: {} }
    throw error
  }

  let updated = 0
  const receipts: Record<string, string> = {}

  for (const row of missingRows) {
    const adapter = adapters[row.provider]
    if (!adapter?.fetchReceiptUrl) continue
    const order: Order = {
      id: row.order_id,
      account_id: row.account_id,
      buyer_id: row.buyer_id,
      provider: row.provider,
      environment: row.environment,
      sku: row.sku,
      product_ref: row.product_ref,
      kind: row.kind,
      units: row.units,
      feature: row.feature,
      minor_amount: row.minor_amount,
      currency: row.currency,
      allow_discount: row.allow_discount,
      status: row.status,
      created: row.created,
      checkout_ref: row.checkout_ref,
      checkout_url: row.checkout_url,
      customer_ref: row.customer_ref,
      subscription_ref: row.subscription_ref,
    }
    try {
      const fetched = await adapter.fetchReceiptUrl(row.payment_ref, order)
      const safeUrl = secureReceiptUrl(fetched?.url, row.provider)
      if (!safeUrl) continue
      const ts = now()
      await sql(
        db,
        `INSERT INTO starter_charge_invoices(charge_id, provider, environment, receipt_url, document_kind, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(charge_id) DO UPDATE SET
           receipt_url = excluded.receipt_url,
           document_kind = excluded.document_kind,
           fetched_at = excluded.fetched_at`,
        row.charge_id,
        row.provider,
        row.environment,
        safeUrl,
        fetched?.kind === 'invoice' ? 'invoice' : 'receipt',
        ts,
      ).run()
      updated += 1
      receipts[row.charge_id] = safeUrl
    } catch {
      // Upstream lookup failure must never break receipt backfill loop.
    }
  }

  return { checked: missingRows.length, updated, receipts }
}

export interface CreditBatchView {
  id: string
  units: number
  held: number
  spent: number
  available: number
  starts: number
  expires: number | null
  revoked: boolean
  provider: string
  sku: string
  kind: string
}

export interface CreditLedgerEntryView {
  id: string
  batchId: string
  taskId: string | null
  action: string
  units: number
  created: number
  reason: string | null
}

/**
 * Returns the active account's credit batches, summary totals, and recent credit ledger entries.
 */
export async function creditLedger(db: Database, context: AccountContext): Promise<{
  summary: {
    available: number
    totalGranted: number
    totalSpent: number
    totalHeld: number
    expiringSoon: number
  }
  batches: CreditBatchView[]
  ledger: CreditLedgerEntryView[]
}> {
  const guard = readScopeGuard(context)
  const soonCutoff = now() + 14 * 86400
  const [summaryRow, expiringRow, batchesRes, ledgerRes] = await Promise.all([
    sql(
      db,
      `SELECT
          COALESCE(SUM(CASE WHEN ${AVAILABLE_CREDIT_BATCH_PREDICATES} THEN b.available ELSE 0 END), 0) AS available,
          COALESCE(SUM(b.units), 0) AS totalGranted,
          COALESCE(SUM(b.spent), 0) AS totalSpent,
          COALESCE(SUM(b.held), 0) AS totalHeld
        FROM starter_batch_balance b
        JOIN starter_charges c ON c.id = b.id
        JOIN starter_orders o ON o.id = c.order_id
       WHERE b.account_id = ? AND ${guard.condition}`,
      context.accountId,
      ...guard.values,
    ).first<{ available: number; totalGranted: number; totalSpent: number; totalHeld: number }>(),
    sql(
      db,
      `SELECT COALESCE(SUM(b.available), 0) AS expiringSoon
        FROM starter_batch_balance b
        JOIN starter_charges c ON c.id = b.id
        JOIN starter_orders o ON o.id = c.order_id
       WHERE b.account_id = ?
         AND ${AVAILABLE_CREDIT_BATCH_PREDICATES}
         AND b.expires IS NOT NULL
         AND b.expires <= ?
         AND ${guard.condition}`,
      context.accountId,
      soonCutoff,
      ...guard.values,
    ).first<{ expiringSoon: number }>(),
    sql(
      db,
      `SELECT
          b.id,
          b.units,
          b.held,
          b.spent,
          b.available,
          b.starts,
          b.expires,
          b.revoked,
          o.provider,
          o.sku,
          o.kind
        FROM starter_batch_balance b
        JOIN starter_charges c ON c.id = b.id
        JOIN starter_orders o ON o.id = c.order_id
       WHERE b.account_id = ? AND ${guard.condition}
       ORDER BY b.starts DESC, b.id DESC
       LIMIT 100`,
      context.accountId,
      ...guard.values,
    ).all<{
      id: string
      units: number
      held: number
      spent: number
      available: number
      starts: number
      expires: number | null
      revoked: number
      provider: string
      sku: string
      kind: string
    }>(),
    sql(
      db,
      `SELECT
          l.batch_id AS batchId,
          l.task_id AS taskId,
          l.action,
          l.units,
          l.created,
          o.provider,
          o.sku
        FROM starter_credit_ledger l
        JOIN starter_credit_batches b ON b.id = l.batch_id
        LEFT JOIN starter_charges c ON c.id = b.id
        LEFT JOIN starter_orders o ON o.id = c.order_id
       WHERE b.account_id = ? AND ${guard.condition}
       ORDER BY l.created DESC, l.batch_id DESC, l.action ASC
       LIMIT 100`,
      context.accountId,
      ...guard.values,
    ).all<{
      batchId: string
      taskId: string
      action: string
      units: number
      created: number
      provider: string | null
      sku: string | null
    }>(),
  ])

  return {
    summary: {
      available: Number(summaryRow?.available ?? 0),
      totalGranted: Number(summaryRow?.totalGranted ?? 0),
      totalSpent: Number(summaryRow?.totalSpent ?? 0),
      totalHeld: Number(summaryRow?.totalHeld ?? 0),
      expiringSoon: Number(expiringRow?.expiringSoon ?? 0),
    },
    batches: batchesRes.results.map(item => ({
      id: item.id,
      units: Number(item.units),
      held: Number(item.held),
      spent: Number(item.spent),
      available: Number(item.available),
      starts: Number(item.starts),
      expires: item.expires === null ? null : Number(item.expires),
      revoked: Boolean(item.revoked),
      provider: item.provider,
      sku: item.sku,
      kind: item.kind,
    })),
    ledger: ledgerRes.results.map(item => ({
      id: `${item.batchId}:${item.taskId}:${item.action}`,
      batchId: item.batchId,
      taskId: item.taskId || null,
      action: item.action,
      units: Number(item.units),
      created: Number(item.created),
      reason: item.sku ? `${item.provider ?? 'system'}:${item.sku}` : null,
    })),
  }
}
