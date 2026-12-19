import type { AdminDatabase } from '../admin/control-plane/contracts.ts'
import { createOpsNotifyDispatcher } from '../admin/ops-notify.ts'
import { createAdminRuntimeConfigStore } from '../admin/settings-test.ts'
import { ensureCommerceAuthHooksRegistered } from './attribution.ts'
import { registerPaymentLifecycleHooks } from './billing.ts'

let registered = false

/**
 * Idempotently registers account attribution hooks and payment lifecycle Ops Notify hooks.
 * Called from HTTP commerce routes and admin commerce modules so cold isolates never miss notifications.
 */
export function ensureCommerceRuntimeHooks(): void {
  if (registered) return
  registered = true
  ensureCommerceAuthHooksRegistered()
  registerPaymentLifecycleHooks({
    id: 'commerce-ops-notify',
    onChargeSettled(event) {
      const db = (event.env.COMMERCE_DB ?? null) as AdminDatabase | null
      const store = createAdminRuntimeConfigStore(event.env as unknown as Record<string, unknown>, db)
      const dispatcher = createOpsNotifyDispatcher(store)
      return dispatcher.notifyChargeSettled({
        orderId: event.orderId,
        accountId: event.accountId,
        provider: event.provider,
        sku: event.sku,
        amountMinor: event.amountMinor,
        currency: event.currency,
        origin: event.env.COMMERCE_ORIGIN,
      })
    },
    onChargeRefunded(event) {
      const db = (event.env.COMMERCE_DB ?? null) as AdminDatabase | null
      const store = createAdminRuntimeConfigStore(event.env as unknown as Record<string, unknown>, db)
      const dispatcher = createOpsNotifyDispatcher(store)
      return dispatcher.notifyChargeRefunded({
        orderId: event.orderId ?? 'unknown',
        provider: event.provider,
        refundRef: event.refundRef,
        amountMinor: event.amountMinor,
        currency: event.currency,
        origin: event.env.COMMERCE_ORIGIN,
      })
    },
    onReviewCreated(event) {
      const db = (event.env.COMMERCE_DB ?? null) as AdminDatabase | null
      const store = createAdminRuntimeConfigStore(event.env as unknown as Record<string, unknown>, db)
      const dispatcher = createOpsNotifyDispatcher(store)
      return dispatcher.notifyBillingReview({
        kind: 'exception',
        provider: event.provider,
        ref: event.eventRef,
        reason: event.reason,
        origin: event.env.COMMERCE_ORIGIN,
      })
    },
  })
}
