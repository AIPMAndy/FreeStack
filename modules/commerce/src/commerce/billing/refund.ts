import { now, sql, type Database, type Statement } from '../db.ts'
import { checkedRef, price } from './catalog.ts'
import { fireLifecycleHook } from './hooks.ts'
import {
  aggregate,
  isOrderRevisionConflictError,
  MAX_CAS_RETRIES,
  NO_EXCEPTION_RESOLUTION_GUARD_SQL,
} from './period-reconciler.ts'
import type { BillingEnv, Mode, Order, PaymentEvent, Provider } from './types.ts'

export type RefundPaymentEvent = Extract<PaymentEvent, { type: 'refund' }>

export interface ApplyRefundWebhookContext {
  db: Database
  env: BillingEnv
  provider: Provider
  environment: Mode
  eventId: string
  event: RefundPaymentEvent
  waitUntil?: (promise: Promise<unknown>) => void
  claimEvent: (orderId?: string | null, extraDetails?: Record<string, unknown>) => Statement[]
  casOrder: (targetOrder: { id: string; revision?: number }) => Statement
  commitEventBatch: (statements: Statement[]) => Promise<'committed' | 'duplicate'>
  findOrder: (id: string) => Promise<Order | null>
}

export async function applyRefundWebhookEvent(ctx: ApplyRefundWebhookContext): Promise<void> {
  const { db, env, provider, environment, eventId, event, waitUntil, claimEvent, casOrder, commitEventBatch, findOrder } = ctx
  if (event.type === 'refund') {
    const paymentRef = checkedRef(event.payment)
    const refundRef = checkedRef(event.refund)
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      const charge = await sql(db, `SELECT order_id FROM starter_charges WHERE provider = ? AND environment = ? AND payment_ref = ?`,
        provider, environment, paymentRef).first<{ order_id: string }>()
      const priorRefundRow = await sql(db, `SELECT status FROM starter_refunds WHERE provider = ? AND environment = ? AND refund_ref = ?`,
        provider, environment, refundRef).first<{ status: string }>()
      const pendingRenewal = !charge
        ? await sql(db, `SELECT id, order_id, event_ref, amount_minor, currency FROM starter_pending_renewals
            WHERE provider = ? AND environment = ? AND payment_ref = ? AND status = 'pending'`,
          provider, environment, paymentRef).first<{ id: string; order_id: string; event_ref: string; amount_minor: number; currency: string }>()
        : null
      const resolvedOrderId = charge?.order_id ?? pendingRenewal?.order_id ?? null
      const targetOrder = resolvedOrderId ? await findOrder(resolvedOrderId) : null
      const resolvesPending = Boolean(
        pendingRenewal && event.full && price(event.amount) &&
        event.amount === pendingRenewal.amount_minor && event.currency === pendingRenewal.currency,
      )
      const refundBatch: Statement[] = [
        ...claimEvent(resolvedOrderId),
        ...(targetOrder ? [casOrder(targetOrder)] : []),
        // Deduplicate repeated full-refund webhooks once a confirmed full refund is already applied,
        // while preserving late partial refunds (`event.full === false`) as `status = 'review'`
        // so billing reconciliation never silently drops them (credit reclaim stays guarded by refunded 0 -> 1).
        ...(event.full
          ? [
              sql(
                db,
                `INSERT INTO starter_refunds(provider, environment, refund_ref, payment_ref, amount, currency, full_confirmed, status, created)
                  SELECT ?, ?, ?, ?, ?, ?, 1, 'review', ?
                   WHERE NOT EXISTS (
                     SELECT 1 FROM starter_refunds
                      WHERE provider = ? AND environment = ? AND payment_ref = ?
                        AND full_confirmed = 1 AND status = 'applied'
                   )
                  ON CONFLICT(provider, environment, refund_ref) DO UPDATE SET full_confirmed = excluded.full_confirmed,
                    amount = excluded.amount, currency = excluded.currency
                  WHERE starter_refunds.status = 'review' AND excluded.full_confirmed = 1
                    AND starter_refunds.payment_ref = excluded.payment_ref`,
                provider,
                environment,
                refundRef,
                paymentRef,
                price(event.amount) ? event.amount : null,
                event.currency,
                now(),
                provider,
                environment,
                paymentRef,
              ),
            ]
          : [
              sql(
                db,
                `INSERT INTO starter_refunds(provider, environment, refund_ref, payment_ref, amount, currency, full_confirmed, status, created)
                  VALUES (?, ?, ?, ?, ?, ?, 0, 'review', ?)
                  ON CONFLICT(provider, environment, refund_ref) DO NOTHING`,
                provider,
                environment,
                refundRef,
                paymentRef,
                price(event.amount) ? event.amount : null,
                event.currency,
                now(),
              ),
            ]),
        ...aggregate(db, charge?.order_id ?? ''),
        // Cover a charge inserted concurrently after the lookup above.
        sql(db, `UPDATE starter_charges AS c SET refunded = 1
          WHERE provider = ? AND environment = ? AND payment_ref = ? AND refunded = 0 AND minor_amount > 0
            AND EXISTS (SELECT 1 FROM starter_refunds r WHERE r.provider = c.provider AND r.environment = c.environment
              AND r.payment_ref = c.payment_ref AND r.currency = c.currency AND r.amount = c.minor_amount AND r.full_confirmed = 1)`,
        provider, environment, paymentRef),
        sql(db, `UPDATE starter_active_service_windows SET status = 'refunded'
          WHERE status IN ('active', 'disputed') AND charge_id IN (
            SELECT id FROM starter_charges WHERE provider = ? AND environment = ? AND payment_ref = ? AND refunded = 1
          )`, provider, environment, paymentRef),
        sql(db, `UPDATE starter_refunds AS r SET status = 'applied'
          WHERE provider = ? AND environment = ? AND payment_ref = ? AND full_confirmed = 1
            AND EXISTS (SELECT 1 FROM starter_charges c WHERE c.provider = r.provider AND c.environment = r.environment
              AND c.payment_ref = r.payment_ref AND c.refunded = 1 AND c.minor_amount = r.amount AND c.currency = r.currency)`,
        provider, environment, paymentRef),
        sql(db, `UPDATE starter_orders SET status = 'refunded' WHERE kind <> 'subscription' AND id IN (
          SELECT order_id FROM starter_charges WHERE provider = ? AND environment = ? AND payment_ref = ? AND refunded = 1)`,
        provider, environment, paymentRef),
      ]
      if (resolvesPending && pendingRenewal) {
        refundBatch.push(
          sql(db, `UPDATE starter_pending_renewals SET status = 'resolved', resolved_at = ?
            WHERE id = ? AND status = 'pending'`, now(), pendingRenewal.id),
          sql(db, `DELETE FROM starter_billing_reviews
            WHERE provider = ? AND environment = ? AND event_ref = ? AND reason = 'pending_renewal_confirmation'
              AND EXISTS (SELECT 1 FROM starter_pending_renewals WHERE id = ? AND status = 'resolved')
              AND ${NO_EXCEPTION_RESOLUTION_GUARD_SQL}`,
          provider, environment, pendingRenewal.event_ref, pendingRenewal.id),
          sql(db, `UPDATE starter_refunds SET status = 'applied'
            WHERE provider = ? AND environment = ? AND refund_ref = ? AND full_confirmed = 1
              AND EXISTS (SELECT 1 FROM starter_pending_renewals WHERE id = ? AND status = 'resolved')`,
          provider, environment, refundRef, pendingRenewal.id),
        )
      } else if (!charge && !pendingRenewal && event.full && price(event.amount)) {
        // Record confirmed full refund arriving before the payment; DB trigger aborts & retries if P raced in.
        refundBatch.push(
          sql(db, `INSERT INTO starter_early_refunds(
              provider, environment, payment_ref, refund_ref, order_id, amount_minor, currency, event_ref, matched_at, recorded_at
            )
            SELECT ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?
             WHERE NOT EXISTS (
               SELECT 1 FROM starter_charges WHERE provider = ? AND environment = ? AND payment_ref = ?
             )
            ON CONFLICT(provider, environment, payment_ref) DO NOTHING`,
          provider, environment, paymentRef, refundRef, event.amount, event.currency, eventId, now(),
          provider, environment, paymentRef),
        )
      }
      try {
        const outcome = await commitEventBatch(refundBatch)
        if (outcome === 'committed') {
          const selfRow = await sql(db, `SELECT status FROM starter_refunds WHERE provider = ? AND environment = ? AND refund_ref = ?`,
            provider, environment, refundRef).first<{ status: string }>()
          if (selfRow?.status === 'applied' && priorRefundRow?.status !== 'applied') {
            await fireLifecycleHook('onChargeRefunded', {
              env,
              provider,
              environment,
              orderId: resolvedOrderId,
              paymentRef,
              refundRef,
              amountMinor: price(event.amount) ? event.amount : null,
              currency: event.currency,
              full: event.full,
            }, waitUntil)
          } else if (selfRow && selfRow.status !== 'applied' && priorRefundRow?.status !== 'review') {
            await fireLifecycleHook('onReviewCreated', {
              env,
              provider,
              environment,
              orderId: resolvedOrderId,
              eventRef: eventId,
              reason: 'refund_requires_review',
            }, waitUntil)
          }
        }
        return
      } catch (error) {
        if (
          attempt < MAX_CAS_RETRIES - 1 &&
          (isOrderRevisionConflictError(error) || (error instanceof Error && error.message.includes('pending_renewal_arrived')))
        ) {
          continue
        }
        throw error
      }
    }
    return
  }
}
