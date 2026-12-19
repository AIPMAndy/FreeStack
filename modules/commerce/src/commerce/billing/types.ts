import type { IdentityEnv } from '../accounts.ts'
import type { Database, Statement } from '../db.ts'

export const providers = ['waffo', 'dodo', 'stripe'] as const
export type BuiltinProvider = typeof providers[number]
export type Provider = BuiltinProvider | (string & {})
export type Mode = 'test' | 'live'
type Kind = 'pack' | 'feature' | 'subscription'

export interface Product {
  sku: string
  kind: Kind
  amount: number
  currency: string
  units: number
  feature?: string
  provider?: Provider
  refs: Partial<Record<Provider, string>>
  discount?: boolean
  display?: Partial<Record<string, { name: string; description?: string }>>
  interval?: 'monthly' | 'yearly' | 'weekly' | 'quarterly'
  /** Optional OCP subscription group (default 'default') allowing independent subscription families. */
  subscriptionGroup?: string
}

export interface Order {
  id: string
  account_id: string
  buyer_id: string
  provider: Provider
  environment: Mode
  sku: string
  product_ref: string
  kind: Kind
  units: number
  feature: string | null
  minor_amount: number
  currency: string
  allow_discount: number
  status: string
  created: number
  checkout_ref: string | null
  checkout_lock?: string | null
  checkout_url: string | null
  customer_ref: string | null
  subscription_ref: string | null
  subscription_status?: string | null
  subscription_checked?: number
  subscription_checked_event_ref?: string | null
  revision?: number
}

export interface BillingEnv extends IdentityEnv {
  MEDIA_OWNER_MODE?: string
  OFFICIAL_DEMO?: string
  DEMO_MODE?: string
  TEST_PROTECTION?: string
  COMMERCE_LOCAL_PREVIEW?: string
  COMMERCE_LOCAL_SIMULATE?: string
  COMMERCE_MODE?: string
  COMMERCE_CATALOG?: string
  COMMERCE_REVIEW_OWNER?: string
  COMMERCE_PASSWORD_AUTH?: string
  STRIPE_ENABLED?: string
  STRIPE_KEEP_EXISTING?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  DODO_ENABLED?: string
  DODO_KEEP_EXISTING?: string
  DODO_API_KEY?: string
  DODO_WEBHOOK_SECRET?: string
  DODO_BUSINESS_ID?: string
  WAFFO_ENABLED?: string
  WAFFO_KEEP_EXISTING?: string
  WAFFO_MERCHANT_ID?: string
  WAFFO_PRIVATE_KEY?: string
  WAFFO_STORE_ID?: string
  WAFFO_WEBHOOK_PUBLIC_KEY?: string
}

export type OrderLink = { id?: string; proof?: string }
export type CheckoutLink = Required<OrderLink> & { a7sVisitorId?: string }

export type ChargePaymentEvent = {
  type: 'payment'
  order: OrderLink
  payment: string
  cycle: string
  customer?: string
  subscription?: string
  product: string
  productSku?: string
  portalLoginHash?: string
  currency: string
  amount: number
  list: number
  due: number
  starts?: number
  expires?: number
  /** Optional provider-reported payment occurrence timestamp (seconds or milliseconds). */
  at?: number
  proration?: number
  discountAmount?: number
  taxAmount?: number
  netAmount?: number
  hasDiscount?: boolean
  evidenceIncomplete?: boolean
  listExplicit?: boolean
  discountRules?: { kind: 'percentage' | 'flat'; amount: number }[]
  receiptUrl?: string
  receiptKind?: 'invoice' | 'receipt'
}

export type SubscriptionPaymentEvent = {
  type: 'subscription'
  order: OrderLink
  subscription: string
  customer?: string
  state: string
  at: number
  cycle?: string
  starts?: number
  expires?: number
  replacementSku?: string
  currency?: string
}

export type DisputeTriState = 'open' | 'won' | 'lost'

export interface DisputePaymentEvent {
  type: 'dispute'
  /** Authoritative payment reference stored in starter_charges.payment_ref. */
  payment: string
  /** Upstream dispute / chargeback reference (du_..., CHB_..., Dodo dispute_id). */
  dispute: string
  status: DisputeTriState
  /** Upstream sub-stage (e.g. 'warning' for non-freezing pre-dispute warnings, or provider lifecycle). */
  stage?: string
  /** Disputed amount in currency minor units (null when upstream omits it -> treated as full for loss rules). */
  amount?: number | null
  currency?: string
  reason?: string
  upstreamStatus?: string
  /** Upstream event timestamp (Unix ms preferred; seconds normalized via normalizeEpochMs). */
  at?: number
  /** Evidence submission deadline (Unix seconds or ms). */
  evidenceDueAt?: number | null
  order?: OrderLink
}

export type PaymentEvent =
  | ChargePaymentEvent
  | { type: 'refund'; refund: string; payment: string; currency: string; amount: number | null; full: boolean }
  | SubscriptionPaymentEvent
  | DisputePaymentEvent
  | { type: 'failed'; order: OrderLink; at: number }
  | { type: 'review'; order?: OrderLink; reason: string }

/**
 * OCP provider policy hooks. Providers customize portal scoping, subscription
 * transitions, payment product resolution, and post-payment SQL without adding
 * provider-specific branches into billing.ts.
 */
export interface ProviderPolicy {
  canManagePortal?(db: Database, env: BillingEnv, order: Order, teams: boolean): Promise<boolean>
  validateSubscription?(event: SubscriptionPaymentEvent, order: Order, products: Product[]): { valid: boolean; replacement?: boolean }
  resolvePayment?(
    event: ChargePaymentEvent,
    order: Order,
    products: Product[],
  ): { changedProduct?: Product; mismatch: boolean; resolvedEvent?: ChargePaymentEvent }
  beforePaymentApply?(db: Database, event: ChargePaymentEvent, order: Order, changedProduct?: Product): Promise<void>
  afterPaymentStatements?(db: Database, event: ChargePaymentEvent, order: Order, payment: string): Statement[]
}

export interface RefundChargeInput {
  order: Order
  paymentRef: string
  minorAmount: number
  currency: string
  idempotencyKey: string
  reason: string
}

export interface RefundChargeResult {
  refundRef: string
  status: 'succeeded' | 'pending'
}


export interface PaymentLifecycleHooks {
  readonly id?: string
  onChargeSettled?(event: {
    env: BillingEnv
    provider: Provider
    environment: Mode
    orderId: string
    accountId: string
    sku: string
    amountMinor: number
    currency: string
    paymentRef: string
  }): Promise<void> | void
  onChargeRefunded?(event: {
    env: BillingEnv
    provider: Provider
    environment: Mode
    orderId: string | null
    paymentRef: string
    refundRef: string
    amountMinor: number | null
    currency: string
    full: boolean
  }): Promise<void> | void
  onReviewCreated?(event: {
    env: BillingEnv
    provider: Provider
    environment: Mode
    orderId: string | null
    eventRef: string
    reason: string
    evidenceDueAt?: number | null
  }): Promise<void> | void
}

export interface PaymentAdapter extends ProviderPolicy {
  readonly id?: string
  checkoutEnabled?: boolean
  create(order: Order, link: CheckoutLink, returnUrl: string, language: string): Promise<{ id: string; url: string }>
  read(request: Request, raw: string): Promise<{ eventId: string; event?: PaymentEvent }>
  portal(order: Order, returnUrl: string): Promise<string>
  refund?(input: RefundChargeInput): Promise<RefundChargeResult>
  cancelSubscription?(order: Order, idempotencyKey: string): Promise<void>
  fetchReceiptUrl?(paymentRef: string, order: Order): Promise<{ url: string; kind: 'invoice' | 'receipt' } | null>
}

export type Adapter = PaymentAdapter
export type Adapters = Partial<Record<Provider, PaymentAdapter>>

export interface PendingRenewalRow {
  id: string
  order_id: string
  provider: string
  environment: string
  payment_ref: string
  event_ref: string
  cycle_ref: string
  starts_at: number | null
  expires_at: number | null
  amount_minor: number
  currency: string
  credits: number
  payload_json: string
  created_at: number
}

export interface PendingRenewalMeta {
  customer?: string | null
  subscription?: string | null
  feature?: string | null
  portalLoginHash?: string | null
}

export interface ExistingChargeRow {
  id: string
  payment_ref: string
  cycle_ref: string
  period_start: number | null
  period_end: number | null
  subscription_ref: string | null
  refunded: number
}

export interface ServiceWindowRow {
  charge_id: string
  cycle_ref: string
  starts_at: number
  expires_at: number
  status: 'active' | 'refunded' | 'disputed'
}

export interface BatchUsageRow {
  id: string
  starts: number
  expires: number | null
  revoked: number
  spent: number
  held: number
}

export interface PeriodBounds {
  starts: number
  expires: number
}

export interface StoredPeriodRow extends PeriodBounds {
  observed_at: number
  source_event_ref?: string | null
  conflict_event_ref?: string | null
  conflict_details?: string | null
}

export interface QueuedPeriodEvent {
  event_ref: string
  observed_at: number
  starts: number
  expires: number
  seq: number
}

export interface NewerPeriodCandidate {
  starts: number
  expires: number
  observed_at: number
  event_ref: string
}

export interface NewerPeriodConflict {
  first_starts: number
  first_expires: number
  first_event_ref: string | null
  second_starts: number
  second_expires: number
  second_event_ref: string
  observed_at: number
}

export interface PeriodConflictDetails {
  order_id: string
  subscription_ref: string
  cycle_ref: string
  first_starts: number
  first_expires: number
  first_event_ref: string | null
  second_starts: number
  second_expires: number
  second_event_ref: string
  observed_at: number
  /** Single authoritative ordered queue of strictly newer period events arriving during this conflict (R12-1). */
  queued_events?: QueuedPeriodEvent[]
  /** Bounds already explicitly adjudicated at `observed_at` prior to this conflict (R14-1). */
  resolved_same_ms_bounds?: PeriodBounds[]
  /** Legacy read-compatibility fields from pre-R12 snapshots; superseded by `queued_events`. */
  newer_candidate?: NewerPeriodCandidate | null
  newer_conflict?: NewerPeriodConflict | null
}

/**
 * Normalizes and deduplicates valid `(starts, expires)` period bounds (R14-1).
 */

export type SameCycleRevisionDecision =
  | { kind: 'none' }
  | {
      kind: 'sync'
      chargeId: string
      hasBatch: boolean
      oldStarts: number
      oldExpires: number
      newStarts: number
      newExpires: number
      observedAtMs: number
    }
  | {
      kind: 'restricted_review'
      reason: 'refunded' | 'in_use' | 'overlapping' | 'window_not_active' | 'unresolved_review'
      chargeId: string | null
      oldStarts: number
      oldExpires: number
      newStarts: number
      newExpires: number
    }

/**
 * Pure single-responsibility evaluator for same-cycle period revisions (R10-1).
 * When a newer business-timestamp notification revises bounds of an already-windowed or refunded cycle,
 * decides whether all three tables (period, active service window, credit batch) can be synchronized
 * atomically or whether history must be preserved untouched alongside an auditable review record.
 */

export type AuthoritativePeriodDecision =
  | { kind: 'selected'; period: PeriodBounds; observedAt: number }
  | { kind: 'conflict' }

/**
 * Single authoritative period selector by business timestamp (Last-Write-Wins on `observed_at` in Unix ms).
 * Shared by pending-renewal consumption, unwindowed-charge reconciliation, direct payment windowing,
 * and `starter_subscription_periods` persistence so arrival order never alters the effective window.
 * Equal-millisecond distinct intervals cannot be ordered deterministically and route to manual review.
 */

export interface DeferredQueuedReview {
  eventRef: string
  observedAt: number
  starts: number
  expires: number
  reviewReason: 'period_revision_review' | 'overlapping_period_review'
  blockReason: 'refunded' | 'in_use' | 'overlapping' | 'window_not_active' | 'unresolved_review'
}

export interface FoldQueuedEventsResult {
  starts: number
  expires: number
  observedAt: number
  sourceEventRef: string | null
  appliedNewerCandidate: AppliedNewerCandidateSummary | null
  deferredReviews: DeferredQueuedReview[]
  promotedConflict: PeriodConflictDetails | null
}

/**
 * Pure deterministic fold over `queued_events` after an operator resolves the current same-millisecond
 * conflict (R12-1 / R12-2 / R12-3 / R13-1 / R13-2 / R14-1 / R14-2). Applies the exact same step rules
 * as live webhook arrivals:
 *   Step A: Identical bounds (`ev.starts === curStarts && ev.expires === curExpires`) advance
 *           `observed_at` and `source_event_ref` when strictly newer without touching batch bounds
 *           or raising `period_revision_review` (even when `spent > 0` or `held > 0`).
 *   Step B: Equal-millisecond distinct bounds (outside `R(t)`) stop folding immediately, promote
 *           into the new active conflict carrying `resolved_same_ms_bounds = R(t)`, and filter all
 *           remaining unprocessed queued events via `shouldQueueDuringPeriodConflict()`.
 *   Step C: Strictly newer distinct bounds evaluate `evaluateSameCycleRevision()` (and cross-cycle
 *           overlap when unwindowed): sync if safe, track unlocked `overlapping`-only deferrals so
 *           competing same-ms revisions promote to explicit conflict (R14-2), and preserve R12-3
 *           restricted reviews (`in_use`, `refunded`, etc.) untouched.
 *   Step D: Strictly older timestamps (against `max(curObservedAt, pendingOverlap.observedAt)`) are
 *           safely skipped.
 */

export interface ResolvePeriodConflictInput {
  orderId: string
  subscriptionRef: string
  cycleRef: string
  starts: number
  expires: number
  expectedConflictEventRef: string
  actor: string
  note: string
}

export interface AppliedNewerCandidateSummary {
  eventRef: string
  observedAt: number
  starts: number
  expires: number
}

export interface ResolvePeriodConflictResult {
  ok: true
  resolved: boolean
  idempotent: boolean
  orderId: string
  subscriptionRef: string
  cycleRef: string
  starts: number
  expires: number
  eventRef: string
  appliedStarts?: number
  appliedExpires?: number
  appliedNewerCandidate?: AppliedNewerCandidateSummary | null
}


export const ORDER_REVISION_CONFLICT_ERROR = 'order_revision_conflict'
