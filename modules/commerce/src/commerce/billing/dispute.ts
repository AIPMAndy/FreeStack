import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from '../../admin/control-plane/contracts.ts'
import { likeSearchPattern } from '../../lib/sql-like.ts'
import { now, sql, type Database, type Statement } from '../db.ts'
import { identifier, normalizeEpochMs, price } from './catalog.ts'
import type { BillingEnv, DisputePaymentEvent, Mode, Provider } from './types.ts'

export const DISPUTE_REVIEW_REASONS = {
  open: 'dispute_open',
  lost: 'dispute_lost',
  shortfall: 'dispute_shortfall',
  partialLoss: 'dispute_partial_loss_review',
  postReclaimWon: 'dispute_post_reclaim_won_review',
  chargePendingMatch: 'dispute_charge_pending_match',
} as const

export interface ApplyDisputeWebhookContext {
  db: Database
  env: BillingEnv
  provider: Provider
  environment: Mode
  eventId: string
  event: DisputePaymentEvent
  waitUntil?: (promise: Promise<unknown>) => void
  claimEvent: (orderId?: string | null, extraDetails?: Record<string, unknown>) => Statement[]
  commitEventBatch: (statements: Statement[]) => Promise<'committed' | 'duplicate'>
  trackReviewStatement: (
    stmt: Statement,
    reason: string,
    orderId?: string | null,
    targetEventRef?: string,
    evidenceDueAt?: number | null,
  ) => Statement
}

function normalizeStage(raw: string | undefined): string {
  return typeof raw === 'string' ? raw.trim().slice(0, 32) : ''
}

function normalizeEvidenceDueSec(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null
  return raw >= 1e11 ? Math.floor(raw / 1000) : Math.floor(raw)
}

function isMissingDisputeTable(error: unknown): boolean {
  return error instanceof Error && /no such table: (?:main\.)?starter_(?:payment_disputes|dispute_freezes)\b/.test(error.message)
}

/**
 * Tri-state payment dispute engine with monotonic LWW upstream status projection separated
 * from the irreversible reclaim_applied latch.
 *
 * All side-effect statements are gated on `d.source_event_ref = eventId` inside the SAME atomic
 * batch as the LWW upsert: when an older upstream timestamp is rejected by LWW, zero freeze,
 * unfreeze, reclaim, or review side effects run. Duplicate event_ref deliveries abort at statement #1.
 */
export async function applyDisputeWebhookEvent(ctx: ApplyDisputeWebhookContext): Promise<void> {
  const { db, provider, environment, eventId, event, claimEvent, commitEventBatch, trackReviewStatement } = ctx
  if (event.type !== 'dispute') return

  const paymentRef = typeof event.payment === 'string' ? event.payment.trim() : ''
  const disputeRef = typeof event.dispute === 'string' ? event.dispute.trim() : ''
  if (!identifier.test(paymentRef) || !identifier.test(disputeRef)) {
    await commitEventBatch([
      ...claimEvent(null, { invalidDisputeRef: true }),
      trackReviewStatement(
        sql(db, 'INSERT OR IGNORE INTO starter_billing_reviews VALUES (?, ?, ?, ?, ?, ?)',
          provider, environment, eventId, null, DISPUTE_REVIEW_REASONS.chargePendingMatch, now()),
        DISPUTE_REVIEW_REASONS.chargePendingMatch,
        null,
        eventId,
      ),
    ])
    return
  }

  const status = event.status === 'won' || event.status === 'lost' ? event.status : 'open'
  const stage = normalizeStage(event.stage)
  const amount = price(event.amount) ? event.amount : null
  const currency = typeof event.currency === 'string' && /^[A-Za-z]{3}$/.test(event.currency)
    ? event.currency.toUpperCase()
    : null
  const reason = typeof event.reason === 'string' && event.reason.trim() ? event.reason.trim().slice(0, 200) : null
  const upstreamStatus = typeof event.upstreamStatus === 'string' ? event.upstreamStatus.trim().slice(0, 64) : ''
  const upstreamAtMs = normalizeEpochMs(event.at) ?? Date.now()
  const evidenceDueSec = normalizeEvidenceDueSec(event.evidenceDueAt)

  const charge = await sql(
    db,
    `SELECT c.id, c.order_id, c.minor_amount, c.currency, c.units, c.refunded, o.account_id, o.kind, o.revision
       FROM starter_charges c
       JOIN starter_orders o ON o.id = c.order_id
      WHERE c.provider = ? AND c.environment = ? AND c.payment_ref = ?`,
    provider,
    environment,
    paymentRef,
  ).first<{
    id: string
    order_id: string
    minor_amount: number
    currency: string
    units: number
    refunded: number
    account_id: string
    kind: string
    revision: number
  }>()

  const chargeId = charge?.id ?? null
  const orderId = charge?.order_id ?? (event.order?.id && identifier.test(event.order.id) ? event.order.id : null)
  const accountId = charge?.account_id ?? null
  const effectiveCurrency = currency ?? (charge?.currency ? charge.currency.toUpperCase() : null)

  // LWW-gated upsert. reclaim_applied / reclaimed_credits / shortfall_credits are intentionally
  // never overwritten by DO UPDATE so the reclaim latch is strictly irreversible.
  const upsertDispute = sql(
    db,
    `INSERT INTO starter_payment_disputes (
      provider, environment, payment_ref, dispute_ref, charge_id, order_id, account_id,
      status, dispute_amount, currency, stage, reason, upstream_status, evidence_due_at,
      reclaim_applied, reclaimed_credits, shortfall_credits, upstream_at_ms, source_event_ref,
      admin_note, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, NULL, ?, ?)
    ON CONFLICT(provider, environment, payment_ref) DO UPDATE SET
      status = excluded.status,
      dispute_amount = COALESCE(excluded.dispute_amount, starter_payment_disputes.dispute_amount),
      currency = COALESCE(excluded.currency, starter_payment_disputes.currency),
      stage = excluded.stage,
      reason = COALESCE(excluded.reason, starter_payment_disputes.reason),
      upstream_status = excluded.upstream_status,
      evidence_due_at = COALESCE(excluded.evidence_due_at, starter_payment_disputes.evidence_due_at),
      charge_id = COALESCE(starter_payment_disputes.charge_id, excluded.charge_id),
      order_id = COALESCE(starter_payment_disputes.order_id, excluded.order_id),
      account_id = COALESCE(starter_payment_disputes.account_id, excluded.account_id),
      upstream_at_ms = excluded.upstream_at_ms,
      source_event_ref = excluded.source_event_ref,
      updated_at = excluded.updated_at
    WHERE excluded.upstream_at_ms >= starter_payment_disputes.upstream_at_ms`,
    provider,
    environment,
    paymentRef,
    disputeRef,
    chargeId,
    orderId,
    accountId,
    status,
    amount,
    effectiveCurrency,
    stage,
    reason,
    upstreamStatus,
    evidenceDueSec,
    upstreamAtMs,
    eventId,
    now(),
    now(),
  )

  if (!charge) {
    // Dispute arrived before matching charge: record dispute + review, never guess a credit batch.
    await commitEventBatch([
      ...claimEvent(orderId, { disputeRef, amount, currency: effectiveCurrency, disputeStatus: status }),
      upsertDispute,
      trackReviewStatement(
        sql(
          db,
          'INSERT OR IGNORE INTO starter_billing_reviews VALUES (?, ?, ?, ?, ?, ?)',
          provider,
          environment,
          eventId,
          orderId,
          DISPUTE_REVIEW_REASONS.chargePendingMatch,
          now(),
        ),
        DISPUTE_REVIEW_REASONS.chargePendingMatch,
        orderId,
        eventId,
        evidenceDueSec,
      ),
    ])
    return
  }

  // LWW acceptance predicate: this event's upsert won and wrote source_event_ref = eventId.
  // charge.minor_amount is a trusted SQLite integer so it is interpolated to keep ? positions obvious.
  const minorInt = Number.isSafeInteger(charge.minor_amount) ? charge.minor_amount : 0
  const lwwStatusClause = (statusCondition: string) =>
    `EXISTS (
      SELECT 1 FROM starter_payment_disputes d
       WHERE d.provider = ? AND d.environment = ? AND d.payment_ref = ?
         AND d.source_event_ref = ? AND (${statusCondition})
    )`
  const lwwBinds = (): (string | number)[] => [provider, environment, paymentRef, eventId]

  const buildFreezeStatements = (variant: 'open' | 'partial_lost'): Statement[] => {
    const condSql = variant === 'open'
      ? "d.status = 'open' AND d.stage <> 'warning' AND d.reclaim_applied = 0"
      : `d.status = 'lost' AND d.reclaim_applied = 0 AND d.dispute_amount IS NOT NULL AND d.dispute_amount < ${minorInt}`
    return [
      // F1: record dispute freeze ownership only for active/unwindowed batches (never claim period-conflict windows).
      sql(
        db,
        `INSERT INTO starter_dispute_freezes(
           charge_id, dispute_provider, dispute_environment, dispute_payment_ref,
           window_id, created_window, previous_window_status, created_at
         )
         SELECT c.id, d.provider, d.environment, d.payment_ref, w.id,
                CASE WHEN w.id IS NULL THEN 1 ELSE 0 END, w.status, unixepoch()
           FROM starter_charges c
           JOIN starter_credit_batches b ON b.id = c.id
           LEFT JOIN starter_active_service_windows w ON w.charge_id = c.id
           JOIN starter_payment_disputes d
             ON d.provider = ? AND d.environment = ? AND d.payment_ref = ?
          WHERE c.id = ? AND c.refunded = 0 AND b.revoked = 0
            AND d.source_event_ref = ? AND (${condSql})
            AND (w.id IS NULL OR w.status = 'active')
         ON CONFLICT(charge_id) DO NOTHING`,
        provider,
        environment,
        paymentRef,
        charge.id,
        eventId,
      ),
      // F2: freeze claimed pre-existing active windows via native 0008 w.status = 'disputed'.
      sql(
        db,
        `UPDATE starter_active_service_windows SET status = 'disputed'
          WHERE charge_id = ? AND status = 'active'
            AND EXISTS (
              SELECT 1 FROM starter_dispute_freezes f
               WHERE f.charge_id = starter_active_service_windows.charge_id
                 AND f.created_window = 0
                 AND f.dispute_provider = ? AND f.dispute_environment = ? AND f.dispute_payment_ref = ?
            )
            AND ${lwwStatusClause(condSql)}`,
        charge.id,
        provider,
        environment,
        paymentRef,
        ...lwwBinds(),
      ),
      // F3: insert synthetic 'disputed' service window for windowless (pack) batches so 0008 allocator & view exclude them.
      sql(
        db,
        `INSERT OR IGNORE INTO starter_active_service_windows(
           id, order_id, charge_id, cycle_ref, starts_at, expires_at, status, created_at
         )
         SELECT 'dfw:' || f.charge_id, c.order_id, f.charge_id, 'dispf:' || f.charge_id,
                b.starts,
                CASE WHEN COALESCE(b.expires, 0) > b.starts THEN b.expires ELSE b.starts + 315360000 END,
                'disputed',
                unixepoch()
           FROM starter_dispute_freezes f
           JOIN starter_charges c ON c.id = f.charge_id
           JOIN starter_credit_batches b ON b.id = f.charge_id
          WHERE f.charge_id = ? AND f.created_window = 1
            AND f.dispute_provider = ? AND f.dispute_environment = ? AND f.dispute_payment_ref = ?
            AND ${lwwStatusClause(condSql)}`,
        charge.id,
        provider,
        environment,
        paymentRef,
        ...lwwBinds(),
      ),
    ]
  }

  // Unfreeze builder for won (and warning downgrade) when reclaim_applied = 0.
  const wonGateSql = `EXISTS (
    SELECT 1 FROM starter_payment_disputes d
     WHERE d.provider = ? AND d.environment = ? AND d.payment_ref = ?
       AND d.source_event_ref = ? AND d.reclaim_applied = 0
       AND (d.status = 'won' OR (d.status = 'open' AND d.stage = 'warning'))
  )`
  const wonGateBinds = (): (string | number)[] => [provider, environment, paymentRef, eventId]

  const buildUnfreezeStatements = (): Statement[] => [
    // U1: restore real windows to 'active' ONLY when still safe (not refunded, not revoked, no period conflict, no overlap).
    sql(
      db,
      `UPDATE starter_active_service_windows AS w SET status = 'active'
        WHERE w.charge_id = ? AND w.status = 'disputed'
          AND EXISTS (
            SELECT 1 FROM starter_dispute_freezes f
             WHERE f.charge_id = w.charge_id AND f.created_window = 0
               AND f.dispute_provider = ? AND f.dispute_environment = ? AND f.dispute_payment_ref = ?
          )
          AND EXISTS (
            SELECT 1 FROM starter_charges c
            JOIN starter_credit_batches b ON b.id = c.id
             WHERE c.id = w.charge_id AND c.refunded = 0 AND b.revoked = 0
          )
          AND NOT EXISTS (
            SELECT 1 FROM starter_charges c2
            JOIN starter_subscription_periods p
              ON p.order_id = c2.order_id AND p.subscription_ref = c2.subscription_ref AND p.cycle_ref = w.cycle_ref
             WHERE c2.id = w.charge_id AND p.conflict_event_ref IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM starter_active_service_windows ow
             WHERE ow.order_id = w.order_id AND ow.status = 'active' AND ow.id <> w.id
               AND ow.starts_at < w.expires_at AND w.starts_at < ow.expires_at
          )
          AND ${wonGateSql}`,
      charge.id,
      provider,
      environment,
      paymentRef,
      ...wonGateBinds(),
    ),
    // U2: remove synthetic pack dispute windows cleanly (never leave phantom windows).
    sql(
      db,
      `DELETE FROM starter_active_service_windows
        WHERE charge_id = ? AND cycle_ref = 'dispf:' || ? AND status = 'disputed'
          AND EXISTS (
            SELECT 1 FROM starter_dispute_freezes f
             WHERE f.charge_id = starter_active_service_windows.charge_id
               AND f.dispute_provider = ? AND f.dispute_environment = ? AND f.dispute_payment_ref = ?
          )
          AND ${wonGateSql}`,
      charge.id,
      charge.id,
      provider,
      environment,
      paymentRef,
      ...wonGateBinds(),
    ),
    // U3: release freeze ownership row.
    sql(
      db,
      `DELETE FROM starter_dispute_freezes
        WHERE charge_id = ? AND dispute_provider = ? AND dispute_environment = ? AND dispute_payment_ref = ?
          AND ${wonGateSql}`,
      charge.id,
      provider,
      environment,
      paymentRef,
      ...wonGateBinds(),
    ),
  ]

  const reviewStmt = (reviewReason: string, statusCond = `d.status = '${status}'`): Statement =>
    trackReviewStatement(
      sql(
        db,
        `INSERT OR IGNORE INTO starter_billing_reviews(provider, environment, event_ref, order_id, reason, created)
         SELECT ?, ?, ?, ?, ?, ?
          WHERE ${lwwStatusClause(statusCond)}`,
        provider,
        environment,
        eventId,
        charge.order_id,
        reviewReason,
        now(),
        ...lwwBinds(),
      ),
      reviewReason,
      charge.order_id,
      eventId,
      reviewReason === DISPUTE_REVIEW_REASONS.open ? evidenceDueSec : undefined,
    )

  const claimDetails = {
    disputeRef,
    disputeStatus: status,
    disputeStage: stage,
    amount,
    currency: effectiveCurrency,
    payment_ref: paymentRef,
    paymentId: paymentRef,
    upstreamStatus,
    evidenceDueAt: evidenceDueSec,
  }

  if (status === 'open') {
    if (stage === 'warning') {
      // Warning stage never freezes (and releases any formal freeze if downgraded from formal open while unreclaimed).
      await commitEventBatch([
        ...claimEvent(charge.order_id, claimDetails),
        upsertDispute,
        ...buildUnfreezeStatements(),
      ])
      return
    }
    await commitEventBatch([
      ...claimEvent(charge.order_id, claimDetails),
      upsertDispute,
      ...buildFreezeStatements('open'),
      reviewStmt(DISPUTE_REVIEW_REASONS.open, "d.status = 'open' AND d.stage <> 'warning'"),
    ])
    return
  }

  if (status === 'won') {
    const postReclaimReview = trackReviewStatement(
      sql(
        db,
        `INSERT OR IGNORE INTO starter_billing_reviews(provider, environment, event_ref, order_id, reason, created)
         SELECT ?, ?, ?, ?, ?, ?
          WHERE ${lwwStatusClause("d.status = 'won' AND d.reclaim_applied = 1")}`,
        provider,
        environment,
        eventId,
        charge.order_id,
        DISPUTE_REVIEW_REASONS.postReclaimWon,
        now(),
        ...lwwBinds(),
      ),
      DISPUTE_REVIEW_REASONS.postReclaimWon,
      charge.order_id,
      eventId,
    )
    await commitEventBatch([
      ...claimEvent(charge.order_id, claimDetails),
      upsertDispute,
      ...buildUnfreezeStatements(),
      postReclaimReview,
    ])
    return
  }

  // status === 'lost': partial loss vs full loss.
  const isPartialLoss = amount !== null && minorInt > 0 && amount < minorInt

  if (isPartialLoss) {
    const partialReview = trackReviewStatement(
      sql(
        db,
        `INSERT OR IGNORE INTO starter_billing_reviews(provider, environment, event_ref, order_id, reason, created)
         SELECT ?, ?, ?, ?, ?, ?
          WHERE ${lwwStatusClause(`d.status = 'lost' AND d.reclaim_applied = 0 AND d.dispute_amount IS NOT NULL AND d.dispute_amount < ${minorInt}`)}`,
        provider,
        environment,
        eventId,
        charge.order_id,
        DISPUTE_REVIEW_REASONS.partialLoss,
        now(),
        ...lwwBinds(),
      ),
      DISPUTE_REVIEW_REASONS.partialLoss,
      charge.order_id,
      eventId,
    )
    await commitEventBatch([
      ...claimEvent(charge.order_id, claimDetails),
      upsertDispute,
      // Keep frozen (also freeze if lost arrived without a preceding formal open), never full-batch reclaim.
      ...buildFreezeStatements('partial_lost'),
      partialReview,
    ])
    return
  }

  // Full-amount loss: delegate credit reclamation to 0008 starter_reclaim_batch via refunded 0 -> 1.
  // If refund already arrived first (refunded already 1), UPDATE ... WHERE refunded = 0 is a no-op so
  // ledger keeps exactly 1 'reclaim' row and we still backfill reclaimed_credits / shortfall_credits + latch.
  const fullLossGate = lwwStatusClause(
    `d.status = 'lost' AND d.reclaim_applied = 0 AND (d.dispute_amount IS NULL OR d.dispute_amount >= ${minorInt})`,
  )
  const fullBinds = (): (string | number)[] => lwwBinds()

  const markReclaimApplied = sql(
    db,
    `UPDATE starter_payment_disputes SET
       reclaimed_credits = COALESCE((
         SELECT SUM(l.units) FROM starter_credit_ledger l
          WHERE l.batch_id = starter_payment_disputes.charge_id AND l.action = 'reclaim'
       ), 0),
       shortfall_credits = MAX(
         0,
         COALESCE((SELECT b.units FROM starter_credit_batches b WHERE b.id = starter_payment_disputes.charge_id),
                  (SELECT c.units FROM starter_charges c WHERE c.id = starter_payment_disputes.charge_id), 0)
         - COALESCE((
             SELECT SUM(l.units) FROM starter_credit_ledger l
              WHERE l.batch_id = starter_payment_disputes.charge_id AND l.action = 'reclaim'
           ), 0)
       ),
       reclaim_applied = 1,
       updated_at = unixepoch()
     WHERE provider = ? AND environment = ? AND payment_ref = ?
       AND source_event_ref = ? AND status = 'lost' AND reclaim_applied = 0
       AND (dispute_amount IS NULL OR dispute_amount >= ?)`,
    provider,
    environment,
    paymentRef,
    eventId,
    minorInt,
  )

  const lostShortfallReview = trackReviewStatement(
    sql(
      db,
      `INSERT OR IGNORE INTO starter_billing_reviews(provider, environment, event_ref, order_id, reason, created)
       SELECT ?, ?, ?, ?, ?, ?
         FROM starter_payment_disputes d
        WHERE d.provider = ? AND d.environment = ? AND d.payment_ref = ?
          AND d.source_event_ref = ? AND d.status = 'lost' AND d.reclaim_applied = 1
          AND d.shortfall_credits > 0`,
      provider,
      environment,
      eventId,
      charge.order_id,
      DISPUTE_REVIEW_REASONS.shortfall,
      now(),
      provider,
      environment,
      paymentRef,
      eventId,
    ),
    DISPUTE_REVIEW_REASONS.shortfall,
    charge.order_id,
    eventId,
  )

  const lostCleanReview = trackReviewStatement(
    sql(
      db,
      `INSERT OR IGNORE INTO starter_billing_reviews(provider, environment, event_ref, order_id, reason, created)
       SELECT ?, ?, ?, ?, ?, ?
         FROM starter_payment_disputes d
        WHERE d.provider = ? AND d.environment = ? AND d.payment_ref = ?
          AND d.source_event_ref = ? AND d.status = 'lost' AND d.reclaim_applied = 1
          AND d.shortfall_credits = 0`,
      provider,
      environment,
      eventId,
      charge.order_id,
      DISPUTE_REVIEW_REASONS.lost,
      now(),
      provider,
      environment,
      paymentRef,
      eventId,
    ),
    DISPUTE_REVIEW_REASONS.lost,
    charge.order_id,
    eventId,
  )

  await commitEventBatch([
    ...claimEvent(charge.order_id, claimDetails),
    upsertDispute,
    sql(
      db,
      `UPDATE starter_charges SET refunded = 1
        WHERE id = ? AND refunded = 0 AND ${fullLossGate}`,
      charge.id,
      ...fullBinds(),
    ),
    sql(
      db,
      `DELETE FROM starter_active_service_windows
        WHERE charge_id = ? AND cycle_ref = 'dispf:' || ? AND ${fullLossGate}`,
      charge.id,
      charge.id,
      ...fullBinds(),
    ),
    sql(
      db,
      `DELETE FROM starter_dispute_freezes
        WHERE charge_id = ? AND dispute_provider = ? AND dispute_environment = ? AND dispute_payment_ref = ?
          AND ${fullLossGate}`,
      charge.id,
      provider,
      environment,
      paymentRef,
      ...fullBinds(),
    ),
    markReclaimApplied,
    lostShortfallReview,
    lostCleanReview,
  ])
}

// ── Admin & Account Dispute Read DTOs ────────────────────────────────────────

export interface DisputeDto {
  provider: string
  environment: string
  paymentRef: string
  disputeRef: string
  chargeId: string | null
  orderId: string | null
  accountId: string | null
  userId?: string | null
  status: 'open' | 'won' | 'lost'
  disputeAmount: number | null
  currency: string | null
  stage: string
  reason: string | null
  upstreamStatus: string
  evidenceDueAt: number | null
  reclaimApplied: boolean
  reclaimedCredits: number
  shortfallCredits: number
  upstreamAtMs: number
  sourceEventRef: string
  adminNote: string | null
  createdAt: number
  updatedAt: number
  sku?: string | null
  batchUnits?: number | null
  batchSpent?: number | null
  frozenCredits?: number
  windowStatus?: string | null
  providerDashboardUrl?: string | null
}

const SAFE_DISPUTE_REF_RE = /^[A-Za-z0-9_-]{2,128}$/

export function buildProviderDisputeDashboardUrl(
  provider: string,
  environment: string,
  disputeRef: string,
): string | null {
  const normalized = provider.trim().toLowerCase()
  if (normalized === 'stripe') {
    const prefix = environment === 'test' ? 'test/' : ''
    if (SAFE_DISPUTE_REF_RE.test(disputeRef)) {
      return `https://dashboard.stripe.com/${prefix}disputes/${encodeURIComponent(disputeRef)}`
    }
    return `https://dashboard.stripe.com/${prefix}disputes`
  }
  if (normalized === 'dodo') {
    return 'https://app.dodopayments.com/disputes'
  }
  if (normalized === 'waffo') {
    return 'https://dashboard.waffo.ai/'
  }
  return null
}

export function toDisputeDto(row: Record<string, unknown>): DisputeDto {
  const provider = String(row.provider)
  const environment = String(row.environment)
  const disputeRef = String(row.dispute_ref)
  const status = row.status as 'open' | 'won' | 'lost'
  const stage = String(row.stage ?? '')
  const reclaimApplied = Number(row.reclaim_applied ?? 0) === 1
  const rawFrozen =
    row.frozen_credits !== undefined && row.frozen_credits !== null
      ? Math.max(0, Number(row.frozen_credits))
      : undefined
  const frozenCredits =
    rawFrozen !== undefined
      ? status === 'open' && stage !== 'warning' && !reclaimApplied
        ? rawFrozen
        : 0
      : undefined
  return {
    provider,
    environment,
    paymentRef: String(row.payment_ref),
    disputeRef,
    chargeId: row.charge_id === null ? null : String(row.charge_id),
    orderId: row.order_id === null ? null : String(row.order_id),
    accountId: row.account_id === null ? null : String(row.account_id),
    ...(row.user_id !== undefined ? { userId: row.user_id === null ? null : String(row.user_id) } : {}),
    status,
    disputeAmount: row.dispute_amount === null || row.dispute_amount === undefined ? null : Number(row.dispute_amount),
    currency: row.currency === null || row.currency === undefined ? null : String(row.currency),
    stage,
    reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
    upstreamStatus: String(row.upstream_status ?? ''),
    evidenceDueAt: row.evidence_due_at === null || row.evidence_due_at === undefined ? null : Number(row.evidence_due_at),
    reclaimApplied,
    reclaimedCredits: Number(row.reclaimed_credits ?? 0),
    shortfallCredits: Number(row.shortfall_credits ?? 0),
    upstreamAtMs: Number(row.upstream_at_ms ?? 0),
    sourceEventRef: String(row.source_event_ref ?? ''),
    adminNote: row.admin_note === null || row.admin_note === undefined ? null : String(row.admin_note),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    ...(row.sku !== undefined ? { sku: row.sku === null ? null : String(row.sku) } : {}),
    ...(row.batch_units !== undefined ? { batchUnits: row.batch_units === null ? null : Number(row.batch_units) } : {}),
    ...(row.batch_spent !== undefined ? { batchSpent: row.batch_spent === null ? null : Number(row.batch_spent) } : {}),
    ...(frozenCredits !== undefined ? { frozenCredits } : {}),
    ...(row.window_status !== undefined ? { windowStatus: row.window_status === null ? null : String(row.window_status) } : {}),
    providerDashboardUrl: buildProviderDisputeDashboardUrl(provider, environment, disputeRef),
  }
}

const DISPUTE_SELECT_WITH_RELATIONS = `
  SELECT d.*, o.sku AS sku, o.buyer_id AS user_id,
         b.units AS batch_units,
         COALESCE(bb.spent, 0) AS batch_spent,
         COALESCE(bb.units - COALESCE(bb.spent, 0), 0) AS frozen_credits,
         w.status AS window_status
    FROM starter_payment_disputes d
    LEFT JOIN starter_orders o ON o.id = d.order_id
    LEFT JOIN starter_credit_batches b ON b.id = d.charge_id
    LEFT JOIN starter_batch_balance bb ON bb.id = d.charge_id
    LEFT JOIN starter_active_service_windows w ON w.charge_id = d.charge_id`

export async function listAdminDisputes(
  rawDb: AdminDatabase,
  environment: Mode,
  input: {
    status?: 'open' | 'won' | 'lost' | 'all'
    provider?: string
    search?: string
    includeWarning?: boolean
    page?: number
    pageSize?: number
  } = {},
) {
  const db = rawDb as unknown as Database
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25))
  const conditions = ['d.environment = ?']
  const values: (string | number)[] = [environment]
  const statusFilter = input.status ?? 'all'
  if (statusFilter !== 'all') {
    conditions.push('d.status = ?')
    values.push(statusFilter)
  }
  if (input.provider) {
    conditions.push('d.provider = ?')
    values.push(input.provider)
  }
  if (input.search?.trim()) {
    conditions.push("(d.dispute_ref LIKE ? ESCAPE '\\' OR d.payment_ref LIKE ? ESCAPE '\\' OR o.id LIKE ? ESCAPE '\\')")
    const like = likeSearchPattern(input.search, 100)
    values.push(like, like, like)
  }
  const where = 'WHERE ' + conditions.join(' AND ')

  try {
    const [countRow, rowsRes, countsRow, warningRow] = await Promise.all([
      sql(db, `SELECT COUNT(*) AS total FROM starter_payment_disputes d LEFT JOIN starter_orders o ON o.id = d.order_id ${where}`, ...values)
        .first<{ total: number }>(),
      sql(db, `${DISPUTE_SELECT_WITH_RELATIONS} ${where} ORDER BY d.updated_at DESC, d.dispute_ref DESC LIMIT ? OFFSET ?`,
        ...values, pageSize, (page - 1) * pageSize)
        .all<Record<string, unknown>>(),
      sql(
        db,
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS openCount,
           SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) AS wonCount,
           SUM(CASE WHEN status = 'lost' THEN 1 ELSE 0 END) AS lostCount
           FROM starter_payment_disputes WHERE environment = ?`,
        environment,
      ).first<{ total: number; openCount: number | null; wonCount: number | null; lostCount: number | null }>(),
      sql(
        db,
        `SELECT COUNT(*) AS warningCount FROM starter_payment_disputes WHERE environment = ? AND stage = 'warning'`,
        environment,
      ).first<{ warningCount: number }>(),
    ])

    return {
      items: rowsRes.results.map(toDisputeDto),
      total: Number(countRow?.total ?? 0),
      page,
      pageSize,
      disputeCounts: {
        total: Number(countsRow?.total ?? 0),
        open: Number(countsRow?.openCount ?? 0),
        won: Number(countsRow?.wonCount ?? 0),
        lost: Number(countsRow?.lostCount ?? 0),
        warning: Number(warningRow?.warningCount ?? 0),
      },
    }
  } catch (error) {
    if (isMissingDisputeTable(error)) {
      return {
        items: [] as DisputeDto[],
        total: 0,
        page,
        pageSize,
        disputeCounts: { total: 0, open: 0, won: 0, lost: 0, warning: 0 },
      }
    }
    throw error
  }
}

export async function getAdminDispute(
  rawDb: AdminDatabase,
  environment: Mode,
  input: { disputeRef?: string; paymentRef?: string; provider?: string },
): Promise<{ dispute: DisputeDto } & DisputeDto> {
  const db = rawDb as unknown as Database
  const disputeRef = input.disputeRef?.trim() || ''
  const paymentRef = input.paymentRef?.trim() || ''
  if (!disputeRef && !paymentRef) {
    throw new AdminOperationError('invalid_dispute_ref', 'disputeRef or paymentRef is required', 400)
  }
  const providerClause = input.provider ? ' AND d.provider = ?' : ''
  const providerBinds: string[] = input.provider ? [input.provider] : []
  const whereKey = disputeRef ? 'd.dispute_ref = ?' : 'd.payment_ref = ?'
  const keyBind = disputeRef || paymentRef
  const row = await sql(
    db,
    `${DISPUTE_SELECT_WITH_RELATIONS} WHERE d.environment = ? AND ${whereKey}${providerClause}
     ORDER BY d.updated_at DESC LIMIT 1`,
    environment,
    keyBind,
    ...providerBinds,
  ).first<Record<string, unknown>>()
  if (!row) throw new AdminOperationError('dispute_not_found', 'Dispute record not found', 404)
  const dispute = toDisputeDto(row)
  return { ...dispute, dispute }
}

export async function addAdminDisputeNote(
  rawDb: AdminDatabase,
  environment: Mode,
  principal: AdminPrincipal,
  input: { disputeRef?: string; paymentRef?: string; ref?: string; provider?: string; note?: string; adminNote?: string },
  nowEpoch = now(),
): Promise<{ ok: true; dispute: DisputeDto }> {
  const noteRaw = input.note ?? input.adminNote ?? ''
  const note = noteRaw.trim()
  if (!note || note.length > 2000) {
    throw new AdminOperationError('invalid_note', 'note must be 1..2000 characters', 400)
  }
  const key = input.disputeRef ?? input.paymentRef ?? input.ref ?? ''
  if (!key.trim()) throw new AdminOperationError('invalid_dispute_ref', 'disputeRef or paymentRef is required', 400)

  const existing = await getAdminDispute(rawDb, environment, {
    ...(input.disputeRef || input.ref ? { disputeRef: (input.disputeRef ?? input.ref ?? '').trim() } : {}),
    ...(input.paymentRef ? { paymentRef: input.paymentRef } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
  })

  await rawDb.batch([
    rawDb
      .prepare(
        `UPDATE starter_payment_disputes
            SET admin_note = ?, updated_at = ?
          WHERE environment = ? AND provider = ? AND payment_ref = ?`,
      )
      .bind(note, nowEpoch, environment, existing.provider, existing.paymentRef),
    rawDb
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'dispute_note', 'dispute', ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        principal.actorId,
        `${existing.provider}:${environment}:${existing.disputeRef}`,
        JSON.stringify({ disputeRef: existing.disputeRef, paymentRef: existing.paymentRef, note }),
        nowEpoch,
      ),
  ])

  const refreshed = await getAdminDispute(rawDb, environment, {
    disputeRef: existing.disputeRef,
    provider: existing.provider,
  })
  return { ok: true, dispute: refreshed.dispute }
}

/**
 * Account-side frozen dispute summary for /api/commerce/dashboard so customers can see transparent
 * frozen-credit badges during an open non-warning chargeback dispute.
 */
export async function getAccountDisputeSummary(
  rawDb: AdminDatabase | Database,
  accountId: string,
  environment: Mode,
): Promise<{
  frozenDisputeCredits: number
  openDisputes: Array<{
    disputeRef: string
    paymentRef: string
    provider: string
    status: string
    stage: string
    disputeAmount: number | null
    currency: string | null
    reason: string | null
    evidenceDueAt: number | null
    frozenCredits: number
    createdAt: number
    sku: string | null
  }>
}> {
  const db = rawDb as unknown as Database
  try {
    const rows = await sql(
      db,
      `SELECT d.dispute_ref, d.payment_ref, d.provider, d.status, d.stage, d.dispute_amount, d.currency,
              d.reason, d.evidence_due_at, d.created_at, o.sku,
              COALESCE(b.units - COALESCE(b.spent, 0), 0) AS frozen_credits
         FROM starter_payment_disputes d
         JOIN starter_orders o ON o.id = d.order_id
         LEFT JOIN starter_batch_balance b ON b.id = d.charge_id
        WHERE o.account_id = ? AND d.environment = ? AND d.status = 'open' AND d.reclaim_applied = 0
        ORDER BY d.created_at DESC, d.dispute_ref DESC
        LIMIT 50`,
      accountId,
      environment,
    ).all<Record<string, unknown>>()

    const openDisputes = rows.results.map(row => ({
      disputeRef: String(row.dispute_ref),
      paymentRef: String(row.payment_ref),
      provider: String(row.provider),
      status: String(row.status),
      stage: String(row.stage ?? ''),
      disputeAmount: row.dispute_amount === null ? null : Number(row.dispute_amount),
      currency: row.currency === null ? null : String(row.currency),
      reason: row.reason === null ? null : String(row.reason),
      evidenceDueAt: row.evidence_due_at === null ? null : Number(row.evidence_due_at),
      frozenCredits: String(row.stage ?? '') === 'warning' ? 0 : Number(row.frozen_credits ?? 0),
      createdAt: Number(row.created_at ?? 0),
      sku: row.sku === null ? null : String(row.sku),
    }))
    const frozenDisputeCredits = openDisputes
      .filter(d => d.stage !== 'warning')
      .reduce((sum, d) => sum + d.frozenCredits, 0)
    return { frozenDisputeCredits, openDisputes }
  } catch (error) {
    if (isMissingDisputeTable(error)) return { frozenDisputeCredits: 0, openDisputes: [] }
    throw error
  }
}
