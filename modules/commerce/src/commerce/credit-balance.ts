/**
 * Single source of truth for spendable credit batch SQL predicates.
 * Shared across `tasks.ts` (availableCredits), `billing.ts` (entitlements),
 * and `directory.ts` (owner user balance projection & atomic adjustment snapshots).
 *
 * Table alias contract required by callers:
 *   - `b`: `starter_batch_balance`
 *   - `c`: `starter_charges`
 *   - `o`: `starter_orders`
 */
export const BASE_AVAILABLE_CREDIT_BATCH_PREDICATES = `b.revoked = 0 AND b.starts <= unixepoch()
  AND (b.expires IS NULL OR b.expires > unixepoch())
  AND COALESCE(o.subscription_status, 'active') NOT IN ('paused', 'ended')
  AND (o.kind <> 'subscription' OR c.subscription_ref = o.subscription_ref)`

/**
 * Migration 0008 freeze guards: exclude batches bound to a disputed service window
 * or an unresolved same-millisecond subscription period conflict.
 */
export const FROZEN_CREDIT_BATCH_EXCLUSION_PREDICATES = `NOT EXISTS (
    SELECT 1 FROM starter_active_service_windows w
     WHERE w.charge_id = b.id AND w.status = 'disputed'
  )
  AND NOT EXISTS (
    SELECT 1 FROM starter_subscription_periods p
     WHERE p.order_id = c.order_id
       AND p.subscription_ref = c.subscription_ref
       AND p.cycle_ref = c.cycle_ref
       AND p.conflict_event_ref IS NOT NULL
  )`

export const AVAILABLE_CREDIT_BATCH_PREDICATES = `${BASE_AVAILABLE_CREDIT_BATCH_PREDICATES}
  AND ${FROZEN_CREDIT_BATCH_EXCLUSION_PREDICATES}`
