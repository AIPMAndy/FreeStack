import { CommerceError, now, sql, type Database } from '../db.ts'
import type { Mode, Product } from './types.ts'

export const DEFAULT_SUBSCRIPTION_GROUP = 'default'
export const SUBSCRIPTION_ACTIVE_STATUSES = [
  'active',
  'trialing',
  'past_due',
  'canceling',
  'pending_cancel',
  'paused',
] as const

export const OPEN_CHECKOUT_WINDOW_SECONDS = 1800

export function resolveSubscriptionGroup(catalogProducts: readonly Product[] | undefined, sku: string): string {
  const product = catalogProducts?.find(item => item.sku === sku)
  const group = product?.subscriptionGroup?.trim()
  return group || DEFAULT_SUBSCRIPTION_GROUP
}

export interface SubscriptionStateRow {
  id: string
  provider: string
  sku: string
  status: string
  subscriptionStatus: string
  subscriptionRef: string | null
  maxExpires: number | null
  created: number
  revision: number
  isOpenCheckout: boolean
}

/**
 * Unified candidate subscription states for an account & environment.
 * Covers active paid subscriptions, non-ended internal subscriptions with live service windows,
 * and fresh open checkout sessions (so duplicate parallel checkouts cannot both be paid).
 */
export async function listAccountSubscriptionStates(
  db: Database,
  accountId: string,
  environment: Mode,
  nowSec = now(),
): Promise<SubscriptionStateRow[]> {
  const openCutoff = nowSec - OPEN_CHECKOUT_WINDOW_SECONDS
  const res = await sql(
    db,
    `SELECT o.id, o.provider, o.sku, o.status,
            COALESCE(o.subscription_status, 'active') AS subscriptionStatus,
            o.subscription_ref AS subscriptionRef,
            o.created,
            o.revision,
            MAX(w.expires_at) AS maxExpires
       FROM starter_orders o
       LEFT JOIN starter_active_service_windows w
         ON w.order_id = o.id AND w.status = 'active'
      WHERE o.account_id = ?
        AND o.environment = ?
        AND o.kind = 'subscription'
        AND COALESCE(o.subscription_status, 'active') <> 'ended'
        AND (
          (w.expires_at > ? AND COALESCE(o.subscription_status, 'active') NOT IN ('ended', 'refunded'))
          OR (
            o.provider NOT IN ('admin', 'redeem', 'bonus')
            AND COALESCE(o.subscription_status, 'active') IN ('active', 'trialing', 'past_due', 'canceling', 'pending_cancel', 'paused')
            AND (o.status = 'paid' OR o.subscription_ref IS NOT NULL)
          )
          OR (
            o.provider NOT IN ('admin', 'redeem', 'bonus')
            AND o.status = 'open'
            AND o.created > ?
          )
        )
      GROUP BY o.id
      ORDER BY o.created DESC, o.id DESC`,
    accountId,
    environment,
    nowSec,
    openCutoff,
  ).all<{
    id: string
    provider: string
    sku: string
    status: string
    subscriptionStatus: string
    subscriptionRef: string | null
    created: number
    revision: number
    maxExpires: number | null
  }>()

  return res.results.map(row => ({
    id: row.id,
    provider: row.provider,
    sku: row.sku,
    status: row.status,
    subscriptionStatus: row.subscriptionStatus,
    subscriptionRef: row.subscriptionRef,
    maxExpires: row.maxExpires === null ? null : Number(row.maxExpires),
    created: Number(row.created),
    revision: Number(row.revision ?? 0),
    isOpenCheckout: row.status === 'open' && row.subscriptionRef === null,
  }))
}

export interface SubscriptionConflict {
  kind: 'external_paid' | 'internal_active' | 'open_checkout' | 'different_sku'
  code: string
  existingOrderId: string
  existingSku: string
  existingProvider: string
}

export interface SubscriptionConflictQuery {
  sku: string
  subscriptionGroup?: string
  catalogProducts?: readonly Product[]
  excludeOrderId?: string | null
  mode: 'checkout' | 'redeem' | 'direct'
  nowSec?: number
}

function isExternalPaid(row: SubscriptionStateRow): boolean {
  return row.provider !== 'admin' && row.provider !== 'redeem' && row.provider !== 'bonus'
}

/**
 * Pure conflict decision shared by checkout, redeem, and direct-grant.
 * Supports optional subscriptionGroup for OCP coexistence of independent subscription families.
 */
export function findSubscriptionConflict(
  rows: readonly SubscriptionStateRow[],
  query: SubscriptionConflictQuery,
  catalogProducts?: readonly Product[],
): SubscriptionConflict | null {
  const targetGroup = query.subscriptionGroup ?? resolveSubscriptionGroup(catalogProducts ?? query.catalogProducts, query.sku)
  const candidates = rows.filter(
    row =>
      row.id !== (query.excludeOrderId ?? '') &&
      resolveSubscriptionGroup(catalogProducts ?? query.catalogProducts, row.sku) === targetGroup,
  )
  const nowSec = query.nowSec ?? now()

  if (query.mode === 'checkout') {
    for (const row of candidates) {
      if (row.isOpenCheckout) {
        if (row.created > nowSec - OPEN_CHECKOUT_WINDOW_SECONDS) {
          return {
            kind: 'open_checkout',
            code: 'subscription_already_active',
            existingOrderId: row.id,
            existingSku: row.sku,
            existingProvider: row.provider,
          }
        }
        continue
      }
      if (isExternalPaid(row) && (SUBSCRIPTION_ACTIVE_STATUSES as readonly string[]).includes(row.subscriptionStatus)) {
        return {
          kind: 'external_paid',
          code: 'subscription_already_active',
          existingOrderId: row.id,
          existingSku: row.sku,
          existingProvider: row.provider,
        }
      }
      if (!row.isOpenCheckout && row.maxExpires !== null && row.maxExpires > nowSec) {
        return {
          kind: 'internal_active',
          code: 'subscription_already_active',
          existingOrderId: row.id,
          existingSku: row.sku,
          existingProvider: row.provider,
        }
      }
    }
    return null
  }

  const nonOpen = candidates.filter(row => !row.isOpenCheckout)

  if (query.mode === 'redeem') {
    const paidConflict = nonOpen.find(
      sub => isExternalPaid(sub) && (SUBSCRIPTION_ACTIVE_STATUSES as readonly string[]).includes(sub.subscriptionStatus),
    )
    if (paidConflict) {
      return {
        kind: 'external_paid',
        code: paidConflict.sku === query.sku ? 'redeem_paid_subscription_conflict' : 'redeem_plan_conflict',
        existingOrderId: paidConflict.id,
        existingSku: paidConflict.sku,
        existingProvider: paidConflict.provider,
      }
    }
    const differentSku = nonOpen.find(sub => sub.sku !== query.sku)
    if (differentSku) {
      return {
        kind: 'different_sku',
        code: 'redeem_plan_conflict',
        existingOrderId: differentSku.id,
        existingSku: differentSku.sku,
        existingProvider: differentSku.provider,
      }
    }
    return null
  }

  const externalPaid = nonOpen.find(sub => isExternalPaid(sub))
  if (externalPaid) {
    return {
      kind: 'external_paid',
      code: 'has_paid_subscription',
      existingOrderId: externalPaid.id,
      existingSku: externalPaid.sku,
      existingProvider: externalPaid.provider,
    }
  }
  const differentSku = nonOpen.find(sub => sub.sku !== query.sku)
  if (differentSku) {
    return {
      kind: 'different_sku',
      code: 'different_plan',
      existingOrderId: differentSku.id,
      existingSku: differentSku.sku,
      existingProvider: differentSku.provider,
    }
  }
  return null
}

/**
 * Enforces subscription uniqueness for checkout: throws CommerceError('subscription_already_active', 409)
 * whenever the account already has an active, paid-internal, or parallel open subscription in the same group.
 */
export async function assertSubscriptionCheckoutAllowed(
  db: Database,
  catalogProducts: readonly Product[] | undefined,
  accountId: string,
  environment: Mode,
  product: { sku: string; subscriptionGroup?: string },
  options?: { excludeOrderId?: string | null; nowSec?: number },
): Promise<void> {
  const nowSec = options?.nowSec ?? now()
  const rows = await listAccountSubscriptionStates(db, accountId, environment, nowSec)
  const conflict = findSubscriptionConflict(rows, {
    sku: product.sku,
    subscriptionGroup: product.subscriptionGroup ?? resolveSubscriptionGroup(catalogProducts, product.sku),
    catalogProducts,
    excludeOrderId: options?.excludeOrderId ?? null,
    mode: 'checkout',
    nowSec,
  }, catalogProducts)
  if (conflict) {
    throw new CommerceError('subscription_already_active', 409)
  }
}
