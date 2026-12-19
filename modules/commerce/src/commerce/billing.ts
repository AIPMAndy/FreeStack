/**
 * Commerce billing runtime facade.
 *
 * Internally split by Single Responsibility Principle under `./billing/`:
 * - `./billing/types.ts` — shared domain types and `order_revision_conflict` CAS token
 * - `./billing/hooks.ts` — OCP `PaymentLifecycleHooks` and `ProviderPolicy` registries
 * - `./billing/catalog.ts` — catalog validation, signing proof, URL & receipt validation
 * - `./billing/checkout.ts` — idempotent checkout sessions and customer portal routing
 * - `./billing/period-reconciler.ts` — subscription period CAS reconciler and conflict resolution
 * - `./billing/refund.ts` — refund webhook accounting and early-refund staging
 * - `./billing/webhook-apply.ts` — atomic webhook event application
 * - `./billing/entitlements.ts` — active entitlement queries and lazy receipt backfill
 */
export {
  ORDER_REVISION_CONFLICT_ERROR,
  providers,
  type Adapter,
  type Adapters,
  type AppliedNewerCandidateSummary,
  type AuthoritativePeriodDecision,
  type BillingEnv,
  type BuiltinProvider,
  type ChargePaymentEvent,
  type CheckoutLink,
  type DeferredQueuedReview,
  type FoldQueuedEventsResult,
  type Mode,
  type NewerPeriodCandidate,
  type NewerPeriodConflict,
  type Order,
  type OrderLink,
  type PaymentAdapter,
  type PaymentEvent,
  type PaymentLifecycleHooks,
  type PeriodBounds,
  type PeriodConflictDetails,
  type Product,
  type Provider,
  type ProviderPolicy,
  type QueuedPeriodEvent,
  type RefundChargeInput,
  type RefundChargeResult,
  type ResolvePeriodConflictInput,
  type ResolvePeriodConflictResult,
  type SameCycleRevisionDecision,
  type SubscriptionPaymentEvent,
} from './billing/types.ts'

export {
  getProviderPolicy,
  registerPaymentLifecycleHooks,
  registerProviderPolicy,
} from './billing/hooks.ts'

export {
  catalog,
  checkedRef,
  mode,
  normalizeEpochMs,
  normalizeEpochSeconds,
  paymentProof,
  secureReceiptUrl,
  secureUrl,
  validPeriod,
} from './billing/catalog.ts'

export { checkout, portal } from './billing/checkout.ts'

export {
  dedupePeriodBounds,
  deriveDisplayNewerCandidate,
  evaluateSameCycleRevision,
  extractQueuedPeriodEvents,
  extractResolvedSameMsBounds,
  foldQueuedPeriodEvents,
  parsePeriodConflictDetails,
  resolvePeriodConflict,
  selectAuthoritativePeriod,
  shouldQueueDuringPeriodConflict,
} from './billing/period-reconciler.ts'

export { applyEvent } from './billing/webhook-apply.ts'

export {
  backfillChargeReceipts,
  creditLedger,
  entitlements,
  type CreditBatchView,
  type CreditLedgerEntryView,
} from './billing/entitlements.ts'
