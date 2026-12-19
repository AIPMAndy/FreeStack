import { now, same, sql, type Database, type Statement } from '../db.ts'
import {
  catalog,
  checkedRef,
  isDeletedPersonalAccount,
  NORMALIZED_CHECKED_MS_SQL,
  NORMALIZED_PENDING_CREATED_MS_SQL,
  normalizeEpochMs,
  paymentProof,
  price,
  secureReceiptUrl,
  validPeriod,
} from './catalog.ts'
import { defaultProviderPolicy, fireLifecycleHook, getProviderPolicy } from './hooks.ts'
import {
  aggregate,
  buildDeferredOverlapRevisionDetails,
  buildDisputedNewerEventPatch,
  buildGuardedOrderCasStatement,
  buildSameCycleSyncStatements,
  buildSameMsConflictPatch,
  deletePendingOverlapReviewStatement,
  evaluateLivePeriodGate,
  evaluateSameCycleRevision,
  grant,
  insertActiveServiceWindowForPayment,
  isBatchInUseCannotReviseError,
  isDuplicateEventClaimError,
  isOrderRevisionConflictError,
  loadBatchUsageByOrder,
  loadResolvedSameMsBounds,
  loadUnresolvedOverlapPaymentRefs,
  MAX_CAS_RETRIES,
  NO_EXCEPTION_RESOLUTION_GUARD_SQL,
  parsePeriodConflictDetails,
  paymentEventDetails,
  reconcileSubscriptionFulfillment,
  resolveConflictEventRef,
  selectAuthoritativePeriod,
  upsertSubscriptionPeriodStatement,
  type LivePeriodGateResult,
  type PendingOverlapRevision,
} from './period-reconciler.ts'
import { applyDisputeWebhookEvent } from './dispute.ts'
import { applyRefundWebhookEvent } from './refund.ts'
import type {
  BillingEnv,
  ChargePaymentEvent,
  DisputePaymentEvent,
  ExistingChargeRow,
  Mode,
  Order,
  PaymentAdapter,
  PaymentEvent,
  PendingRenewalRow,
  Provider,
  ServiceWindowRow,
  StoredPeriodRow,
} from './types.ts'

async function persistChargeReceiptBestEffort(
  db: Database,
  provider: Provider,
  environment: Mode,
  orderId: string,
  paymentRef: string,
  receiptUrl: string,
  receiptKind: 'invoice' | 'receipt',
): Promise<void> {
  try {
    const charge = await sql(
      db,
      'SELECT id FROM starter_charges WHERE order_id = ? AND provider = ? AND environment = ? AND payment_ref = ?',
      orderId,
      provider,
      environment,
      paymentRef,
    ).first<{ id: string }>()
    if (!charge?.id) return
    const ts = now()
    await sql(
      db,
      `INSERT INTO starter_charge_invoices(charge_id, provider, environment, receipt_url, document_kind, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(charge_id) DO UPDATE SET
         receipt_url = excluded.receipt_url,
         document_kind = excluded.document_kind,
         fetched_at = excluded.fetched_at`,
      charge.id,
      provider,
      environment,
      receiptUrl,
      receiptKind,
      ts,
    ).run()
  } catch {
    // Missing migration 0011 or transient receipt persistence errors must never disrupt payment accounting.
  }
}

export async function applyEvent(db: Database, env: BillingEnv, provider: Provider, environment: Mode,
  eventId: string, event?: PaymentEvent, adapter?: PaymentAdapter, waitUntil?: (promise: Promise<unknown>) => void) {
  checkedRef(eventId)
  const seen = await sql(db, `SELECT 1 FROM starter_payment_events WHERE provider = ? AND environment = ? AND event_ref = ?`,
    provider, environment, eventId).first()
  if (seen) return
  // Batch-leading strict unique event claim (NO `OR IGNORE`):
  // any concurrent duplicate delivery of the same (provider, environment, event_ref) aborts at statement #1
  // with zero downstream side effects, while any subsequent rollback also cleanly releases the claim for retry.
  const claimEvent = (orderId?: string | null, extraDetails?: Record<string, unknown>): Statement[] => {
    const details = paymentEventDetails(provider, event, orderId, extraDetails)
    const statements: Statement[] = [
      sql(db,
        `INSERT INTO starter_payment_events(provider, environment, event_ref, received)
         VALUES (?, ?, ?, ?)`,
        provider, environment, eventId, now()),
    ]
    if (details !== null) {
      statements.push(sql(db,
        `INSERT INTO starter_payment_event_details(provider, environment, event_ref, details, recorded_at)
         VALUES (?, ?, ?, ?, ?)`,
        provider, environment, eventId, details, new Date().toISOString()))
    }
    return statements
  }
  const casOrder = (targetOrder: { id: string; revision?: number }): Statement => sql(db,
    'UPDATE starter_orders SET revision = ? WHERE id = ?',
    Number(targetOrder.revision ?? 0) + 1,
    targetOrder.id,
  )
  const reviewMeta = new WeakMap<Statement, { reason: string; orderId: string | null; eventRef: string; evidenceDueAt?: number | null }>()
  let lastBatchStatements: Statement[] = []
  let lastBatchResults: unknown[] = []
  let lastBatchReviewInserts = 0
  const changesOf = (entry: unknown): number => {
    if (!entry || typeof entry !== 'object') return 0
    const meta = (entry as { meta?: { changes?: number } }).meta
    if (meta && typeof meta.changes === 'number') return meta.changes
    const direct = (entry as { changes?: number }).changes
    return typeof direct === 'number' ? direct : 0
  }
  const commitEventBatch = async (statements: Statement[]): Promise<'committed' | 'duplicate'> => {
    try {
      const results = await db.batch(statements)
      lastBatchStatements = statements
      lastBatchResults = Array.isArray(results) ? results : []
      lastBatchReviewInserts = 0
      const reviewNotifications: Promise<void>[] = []
      for (let i = 0; i < statements.length; i += 1) {
        const meta = reviewMeta.get(statements[i]!)
        if (!meta) continue
        if (changesOf(lastBatchResults[i]) > 0) {
          lastBatchReviewInserts += 1
          reviewNotifications.push(fireLifecycleHook('onReviewCreated', {
            env,
            provider,
            environment,
            orderId: meta.orderId,
            eventRef: meta.eventRef,
            reason: meta.reason,
            ...(meta.evidenceDueAt !== undefined ? { evidenceDueAt: meta.evidenceDueAt } : {}),
          }, waitUntil))
        }
      }
      if (reviewNotifications.length > 0) await Promise.allSettled(reviewNotifications)
      return 'committed'
    } catch (error) {
      lastBatchStatements = []
      lastBatchResults = []
      lastBatchReviewInserts = 0
      if (isDuplicateEventClaimError(error)) {
        const existingEvent = await sql(db,
          `SELECT 1 FROM starter_payment_events WHERE provider = ? AND environment = ? AND event_ref = ?`,
          provider, environment, eventId).first()
        if (existingEvent) return 'duplicate'
      }
      throw error
    }
  }
  const trackReviewStatement = (
    stmt: Statement,
    reason: string,
    orderId?: string | null,
    targetEventRef = eventId,
    evidenceDueAt?: number | null,
  ): Statement => {
    reviewMeta.set(stmt, {
      reason,
      orderId: orderId ?? null,
      eventRef: targetEventRef,
      ...(evidenceDueAt !== undefined ? { evidenceDueAt } : {}),
    })
    return stmt
  }
  const review = (
    reason: string,
    orderId?: string,
    options?: { eventRef?: string; createdAt?: number },
  ) => {
    const targetEventRef = options?.eventRef ?? eventId
    const stmt = sql(db, 'INSERT OR IGNORE INTO starter_billing_reviews VALUES (?, ?, ?, ?, ?, ?)',
      provider, environment, targetEventRef, orderId ?? null, reason, options?.createdAt ?? now())
    return trackReviewStatement(stmt, reason, orderId, targetEventRef)
  }
  const findOrder = (id: string) => sql(db, `SELECT * FROM starter_orders WHERE id = ? AND provider = ? AND environment = ?`,
    id, provider, environment).first<Order>()

  if (!event) {
    await commitEventBatch(claimEvent(null))
    return
  }
  if (event.type === 'refund') {
    await applyRefundWebhookEvent({
      db, env, provider, environment, eventId, event, waitUntil,
      claimEvent, casOrder, commitEventBatch, findOrder,
    })
    return
  }
  if (event.type === 'dispute') {
    await applyDisputeWebhookEvent({
      db,
      env,
      provider,
      environment,
      eventId,
      event: event as DisputePaymentEvent,
      waitUntil,
      claimEvent,
      commitEventBatch,
      trackReviewStatement,
    })
    return
  }

  const link = event.order
  let order = link?.id ? await findOrder(link.id) : null
  if (event.type === 'review') {
    await commitEventBatch([...claimEvent(order?.id), review(event.reason, order?.id)])
    return
  }
  if (!order || !link?.proof || !same(link.proof, await paymentProof(env, order))) {
    await commitEventBatch([...claimEvent(order?.id), review('order_binding_mismatch', order?.id)])
    return
  }
  if (event.type === 'failed') {
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      if (attempt > 0) {
        const refreshed = await findOrder(order.id)
        if (!refreshed) return
        order = refreshed
      }
      try {
        await commitEventBatch([
          ...claimEvent(order.id),
          casOrder(order),
          sql(db, `UPDATE starter_orders SET status = 'failed' WHERE id = ? AND status = 'open'`, order.id),
        ])
        return
      } catch (error) {
        if (attempt < MAX_CAS_RETRIES - 1 && isOrderRevisionConflictError(error)) continue
        throw error
      }
    }
    return
  }

  const policy = getProviderPolicy(provider, adapter)

  if (event.type === 'subscription') {
    const products = catalog(env).products
    const eventAtMs = normalizeEpochMs(event.at)
    const isDeactivating = event.state === 'paused' || event.state === 'ended'
    const checkedSubscriptionRef = checkedRef(event.subscription)
    const eventPeriod = event.cycle && validPeriod(event.starts, event.expires)
      ? { cycle: event.cycle, starts: event.starts!, expires: event.expires! }
      : null

    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      if (attempt > 0) {
        const refreshed = await findOrder(order.id)
        if (!refreshed) return
        order = refreshed
      }
      const deletedPersonal = await isDeletedPersonalAccount(db, order.account_id)
      const check = (policy.validateSubscription ?? defaultProviderPolicy.validateSubscription!)(event, order, products)
      if (!check.valid || eventAtMs === null) {
        await commitEventBatch([...claimEvent(order.id), review('subscription_binding_mismatch', order.id)])
        return
      }
      if (deletedPersonal) {
        if (event.state === 'ended') {
          try {
            await commitEventBatch([
              ...claimEvent(order.id),
              casOrder(order),
              sql(db, `UPDATE starter_orders SET subscription_status = 'ended', subscription_checked = ?,
                subscription_checked_event_ref = ?
                WHERE id = ? AND (${NORMALIZED_CHECKED_MS_SQL}) < ?`, eventAtMs, eventId, order.id, eventAtMs),
            ])
            return
          } catch (error) {
            if (attempt < MAX_CAS_RETRIES - 1 && isOrderRevisionConflictError(error)) continue
            throw error
          }
        }
        await commitEventBatch([...claimEvent(order.id), review('deleted_account_payment', order.id)])
        return
      }

      const replacement = Boolean(check.replacement)

      if (isDeactivating) {
        const patches: Statement[] = [
          sql(db, `UPDATE starter_orders SET subscription_ref = ?,
            customer_ref = COALESCE(customer_ref, ?), subscription_status = ?, subscription_checked = ?,
            subscription_checked_event_ref = ?
            WHERE id = ? AND (${NORMALIZED_CHECKED_MS_SQL}) < ?
              AND (subscription_ref IS NULL OR subscription_ref = ? OR (subscription_ref = ? AND ? = 1))
              AND (customer_ref IS NULL OR ? IS NULL OR customer_ref = ?)`, checkedSubscriptionRef,
          event.customer ?? null, event.state, eventAtMs, eventId, order.id, eventAtMs, event.subscription, order.subscription_ref,
          Number(replacement), event.customer ?? null, event.customer ?? null),
        ]
        // Never roll back a validated pause/termination on period conflict; record non-blocking review if overlapping.
        if (eventPeriod) {
          const overlapping = await sql(db, `SELECT 1 FROM starter_active_service_windows
            WHERE order_id = ? AND status = 'active' AND cycle_ref <> ?
              AND starts_at < ? AND expires_at > ? LIMIT 1`,
          order.id, eventPeriod.cycle, eventPeriod.expires, eventPeriod.starts).first()
          if (overlapping) {
            patches.push(review('overlapping_period_review', order.id))
          }
        }
        if (event.state === 'ended') {
          // Resolve pending renewals ONLY when THIS ended event actually advanced starter_orders
          // (proven by subscription_checked_event_ref = eventId) AND occurred strictly AFTER the pending
          // renewal timestamp on the unified millisecond timeline.
          const resolvedAt = now()
          patches.push(
            sql(db, `UPDATE starter_pending_renewals SET status = 'resolved', claimed_event_ref = ?, resolved_at = ?
              WHERE order_id = ? AND status = 'pending' AND (${NORMALIZED_PENDING_CREATED_MS_SQL}) < ?
                AND EXISTS (
                  SELECT 1 FROM starter_orders
                   WHERE id = ? AND subscription_status = 'ended'
                     AND subscription_checked = ? AND subscription_checked_event_ref = ?
                )`,
            eventId, resolvedAt, order.id, eventAtMs, order.id, eventAtMs, eventId),
            sql(db, `DELETE FROM starter_billing_reviews
              WHERE provider = ? AND environment = ? AND reason = 'pending_renewal_confirmation'
                AND EXISTS (
                  SELECT 1 FROM starter_orders
                   WHERE id = ? AND subscription_status = 'ended'
                     AND subscription_checked = ? AND subscription_checked_event_ref = ?
                )
                AND event_ref IN (
                  SELECT event_ref FROM starter_pending_renewals
                   WHERE order_id = ? AND status = 'resolved' AND claimed_event_ref = ?
                )
                AND ${NO_EXCEPTION_RESOLUTION_GUARD_SQL}`, provider, environment, order.id, eventAtMs, eventId, order.id, eventId),
          )
        }
        try {
          await commitEventBatch([...claimEvent(order.id), casOrder(order), ...patches])
          return
        } catch (error) {
          if (attempt < MAX_CAS_RETRIES - 1 && isOrderRevisionConflictError(error)) continue
          if (error instanceof Error && error.message.includes('deleted_account_payment')) {
            await commitEventBatch([...claimEvent(order.id), review('deleted_account_payment', order.id)])
            return
          }
          throw error
        }
      }

      const currentCheckedMs = normalizeEpochMs(order.subscription_checked) ?? 0
      const shouldAdvanceState = eventAtMs > currentCheckedMs

      // Stage A (monotonic state), objective period fact persistence, and Stage B (window & entitlement
      // reconciliation) are strictly orthogonal: an earlier event never rolls back newer state, never
      // activates an ended order, and never touches resolved pendings (preserving R6-3).
      // R8-1 / R8-2 / R9-1 / R9-2:
      // - Persist validated non-conflicting same-subscription periods using business-timestamp LWW (`observed_at`).
      // - If an already-recorded, unrefunded, unwindowed `starter_charges` row (strictly excluding pending/resolved
      //   renewals!) matches `eventPeriod.cycle` and overlaps an existing active service window while ended,
      //   immediately record an idempotent `overlapping_period_review` for that charge's original event_ref and
      //   do NOT persist the conflicting period as an automatic fulfillment source.
      if (!shouldAdvanceState && (!eventPeriod || order.subscription_status === 'ended')) {
        const latePeriodStatements: Statement[] = []
        let lateEventExtraDetails: Record<string, unknown> | undefined
        let lateDeletedPendingOverlap: PendingOverlapRevision | null = null
        let lateGuardSubRef: string | null = null
        if (eventPeriod && order.subscription_status === 'ended') {
          const targetSubRef = order.subscription_ref ?? checkedSubscriptionRef
          if (checkedSubscriptionRef === targetSubRef) {
            lateGuardSubRef = targetSubRef
            const [storedPeriod, cycleCharges, allWindows, batchByChargeId, unresolvedOverlapPaymentRefs] = await Promise.all([
              sql(db, `SELECT starts, expires, observed_at, source_event_ref, conflict_event_ref, conflict_details
                FROM starter_subscription_periods
               WHERE order_id = ? AND subscription_ref = ? AND cycle_ref = ?`,
              order.id, targetSubRef, eventPeriod.cycle).first<StoredPeriodRow>(),
              sql(db, `SELECT c.id, c.payment_ref, c.cycle_ref, c.period_start, c.period_end, c.subscription_ref, c.refunded
                FROM starter_charges c
                WHERE c.order_id = ?
                  AND c.subscription_ref = ?
                  AND c.cycle_ref = ?
                ORDER BY c.rowid ASC`,
              order.id, targetSubRef, eventPeriod.cycle).all<ExistingChargeRow>(),
              sql(db, `SELECT charge_id, cycle_ref, starts_at, expires_at, status FROM starter_active_service_windows
                WHERE order_id = ?`, order.id).all<ServiceWindowRow>(),
              loadBatchUsageByOrder(db, order.id),
              loadUnresolvedOverlapPaymentRefs(db, provider, environment, order.id),
            ])

            if (storedPeriod?.conflict_event_ref) {
              const conflictDetails = parsePeriodConflictDetails(storedPeriod.conflict_details)
              const conflictObservedAtMs = normalizeEpochMs(conflictDetails?.observed_at ?? storedPeriod.observed_at) ?? 0
              const resolvedSameMsBounds = await loadResolvedSameMsBounds(db, {
                orderId: order.id,
                subscriptionRef: targetSubRef,
                cycleRef: eventPeriod.cycle,
                observedAt: conflictObservedAtMs,
              })
              const newerPatch = buildDisputedNewerEventPatch({
                db,
                orderId: order.id,
                subscriptionRef: targetSubRef,
                eventId,
                eventAtMs,
                storedPeriod,
                incoming: eventPeriod,
                resolvedSameMsBounds,
              })
              if (newerPatch.extraDetails) lateEventExtraDetails = newerPatch.extraDetails
              latePeriodStatements.push(...newerPatch.statements)
            } else {
              const liveGate = await evaluateLivePeriodGate({
                db,
                provider,
                environment,
                orderId: order.id,
                subscriptionRef: targetSubRef,
                storedPeriod,
                eventPeriod,
                eventAtMs,
                cycleCharges: cycleCharges.results,
                allWindows: allWindows.results,
                batchByChargeId,
                unresolvedOverlapPaymentRefs,
              })
              if (liveGate.kind === 'resolved_same_ms_duplicate') {
                lateEventExtraDetails = {
                  resolved_same_ms_duplicate: true,
                  resolved_observed_at: eventAtMs,
                }
              } else if (liveGate.kind === 'skip_pending_overlap') {
                // Late or identical-bounds event relative to an unresolved pending overlap revision.
              } else if (liveGate.kind === 'promote_pending_overlap') {
                lateDeletedPendingOverlap = liveGate.pendingOverlap
                const conflictPatch = await buildSameMsConflictPatch({
                  db,
                  provider,
                  environment,
                  orderId: order.id,
                  subscriptionRef: targetSubRef,
                  eventId,
                  eventAtMs,
                  storedPeriod,
                  incoming: eventPeriod,
                  resolvedSameMsBounds: liveGate.resolvedSameMsBounds,
                  pendingOverlap: liveGate.pendingOverlap,
                  requireEnded: true,
                })
                lateEventExtraDetails = conflictPatch.extraDetails
                latePeriodStatements.push(...conflictPatch.statements)
              } else {
                const supersededOverlap = liveGate.kind === 'normal' ? liveGate.supersededPendingOverlap : null
                const resolvedBoundsForConflict = liveGate.kind === 'normal' ? liveGate.resolvedSameMsBounds : []
                const decision = selectAuthoritativePeriod(storedPeriod, eventPeriod, eventAtMs)
                const lateAppliedAt = now()
                if (decision?.kind === 'conflict' && storedPeriod) {
                  const conflictPatch = await buildSameMsConflictPatch({
                    db,
                    provider,
                    environment,
                    orderId: order.id,
                    subscriptionRef: targetSubRef,
                    eventId,
                    eventAtMs,
                    storedPeriod,
                    incoming: eventPeriod,
                    resolvedSameMsBounds: resolvedBoundsForConflict,
                  })
                  lateEventExtraDetails = conflictPatch.extraDetails
                  latePeriodStatements.push(...conflictPatch.statements)
                } else if (decision?.kind === 'selected') {
                  const revisionDecision = evaluateSameCycleRevision({
                    storedPeriod,
                    incoming: eventPeriod,
                    incomingAtMs: eventAtMs,
                    cycleCharges: cycleCharges.results,
                    allWindows: allWindows.results,
                    batchByChargeId,
                    unresolvedOverlapPaymentRefs,
                  })
                  if (revisionDecision.kind === 'sync') {
                    if (supersededOverlap) {
                      lateDeletedPendingOverlap = supersededOverlap
                      latePeriodStatements.push(
                        deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
                      )
                    }
                    latePeriodStatements.push(
                      ...buildSameCycleSyncStatements(db, {
                        orderId: order.id,
                        subscriptionRef: targetSubRef,
                        cycle: eventPeriod.cycle,
                        chargeId: revisionDecision.chargeId,
                        hasBatch: revisionDecision.hasBatch,
                        starts: revisionDecision.newStarts,
                        expires: revisionDecision.newExpires,
                        observedAtMs: revisionDecision.observedAtMs,
                        sourceEventRef: eventId,
                        requireEnded: true,
                      }),
                    )
                  } else if (revisionDecision.kind === 'restricted_review') {
                    if (supersededOverlap && revisionDecision.reason === 'overlapping') {
                      lateDeletedPendingOverlap = supersededOverlap
                      latePeriodStatements.push(
                        deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
                      )
                    }
                    lateEventExtraDetails = buildDeferredOverlapRevisionDetails({
                      reason: revisionDecision.reason,
                      subscriptionRef: targetSubRef,
                      cycleRef: eventPeriod.cycle,
                      observedAt: eventAtMs,
                      chargeId: revisionDecision.chargeId,
                      oldStarts: revisionDecision.oldStarts,
                      oldExpires: revisionDecision.oldExpires,
                      newStarts: revisionDecision.newStarts,
                      newExpires: revisionDecision.newExpires,
                      eventRef: eventId,
                    })
                    latePeriodStatements.push(review('period_revision_review', order.id))
                  } else {
                    const windowedIds = new Set(allWindows.results.map(w => w.charge_id))
                    const activeWindows = allWindows.results.filter(w => w.status === 'active')
                    const unwindowedCharges = cycleCharges.results.filter(c => c.refunded === 0 && !windowedIds.has(c.id))
                    const overlappingCharges: ExistingChargeRow[] = []
                    for (const charge of unwindowedCharges) {
                      const starts = charge.period_start ?? decision.period.starts
                      const expires = charge.period_end ?? decision.period.expires
                      if (expires <= starts) continue
                      const overlaps = activeWindows.some(
                        w => w.cycle_ref !== charge.cycle_ref && starts < w.expires_at && w.starts_at < expires,
                      )
                      if (overlaps) overlappingCharges.push(charge)
                    }

                    if (overlappingCharges.length > 0) {
                      for (const charge of overlappingCharges) {
                        const conflictEventRef = await resolveConflictEventRef(db, provider, environment, charge.payment_ref)
                        latePeriodStatements.push(
                          review('overlapping_period_review', order.id, {
                            eventRef: conflictEventRef,
                            createdAt: lateAppliedAt,
                          }),
                        )
                      }
                    } else {
                      const overlapsOtherActive = activeWindows.some(
                        w => w.cycle_ref !== eventPeriod.cycle && eventPeriod.starts < w.expires_at && w.starts_at < eventPeriod.expires,
                      )
                      if (overlapsOtherActive && storedPeriod && eventAtMs > (normalizeEpochMs(storedPeriod.observed_at) ?? 0)) {
                        if (supersededOverlap) {
                          lateDeletedPendingOverlap = supersededOverlap
                          latePeriodStatements.push(
                            deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
                          )
                        }
                        lateEventExtraDetails = buildDeferredOverlapRevisionDetails({
                          reason: 'overlapping',
                          subscriptionRef: targetSubRef,
                          cycleRef: eventPeriod.cycle,
                          observedAt: eventAtMs,
                          chargeId: null,
                          oldStarts: storedPeriod.starts,
                          oldExpires: storedPeriod.expires,
                          newStarts: eventPeriod.starts,
                          newExpires: eventPeriod.expires,
                          eventRef: eventId,
                        })
                        latePeriodStatements.push(review('period_revision_review', order.id))
                      } else {
                        if (supersededOverlap) {
                          lateDeletedPendingOverlap = supersededOverlap
                          latePeriodStatements.push(
                            deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
                          )
                        }
                        latePeriodStatements.push(
                          upsertSubscriptionPeriodStatement(db, {
                            orderId: order.id,
                            subscriptionRef: targetSubRef,
                            cycle: eventPeriod.cycle,
                            starts: eventPeriod.starts,
                            expires: eventPeriod.expires,
                            observedAtMs: eventAtMs,
                            sourceEventRef: eventId,
                            requireEnded: true,
                          }),
                        )
                      }
                    }
                  }
                }
              }
            }
          }
        }
        const lateCasStatement = lateDeletedPendingOverlap
          ? buildGuardedOrderCasStatement(db, {
              orderId: order.id,
              expectedRevision: Number(order.revision ?? 0),
              requireUnresolvedPendingOverlap: {
                provider,
                environment,
                eventRef: lateDeletedPendingOverlap.eventRef,
                reviewReason: lateDeletedPendingOverlap.reviewReason,
              },
              requireUnlockedCycle: eventPeriod && lateGuardSubRef
                ? {
                    provider,
                    environment,
                    subscriptionRef: lateGuardSubRef,
                    cycleRef: eventPeriod.cycle,
                  }
                : null,
            })
          : casOrder(order)
        try {
          await commitEventBatch([...claimEvent(order.id, lateEventExtraDetails), lateCasStatement, ...latePeriodStatements])
          return
        } catch (error) {
          if (attempt < MAX_CAS_RETRIES - 1 && (isOrderRevisionConflictError(error) || isBatchInUseCannotReviseError(error))) continue
          throw error
        }
      }

      const effectiveStatus = shouldAdvanceState ? event.state : (order.subscription_status ?? 'active')
      const willBeActive = effectiveStatus !== 'paused' && effectiveStatus !== 'ended'
      const targetSubRef = shouldAdvanceState ? checkedSubscriptionRef : (order.subscription_ref ?? checkedSubscriptionRef)

      const [allCharges, allWindows, existingPeriods, pendingRenewals, unresolvedOverlapPaymentRefs, batchByChargeId] = await Promise.all([
        sql(db, `SELECT id, payment_ref, cycle_ref, period_start, period_end, subscription_ref, refunded
          FROM starter_charges WHERE order_id = ? ORDER BY rowid ASC`, order.id)
          .all<ExistingChargeRow>(),
        sql(db, `SELECT charge_id, cycle_ref, starts_at, expires_at, status FROM starter_active_service_windows
          WHERE order_id = ?`, order.id)
          .all<ServiceWindowRow>(),
        sql(db, `SELECT cycle_ref, starts, expires, observed_at, source_event_ref, conflict_event_ref, conflict_details
          FROM starter_subscription_periods
         WHERE order_id = ? AND subscription_ref = ?`, order.id, targetSubRef)
          .all<{
            cycle_ref: string
            starts: number
            expires: number
            observed_at: number
            source_event_ref: string | null
            conflict_event_ref: string | null
            conflict_details: string | null
          }>(),
        shouldAdvanceState && event.state === 'active'
          ? sql(db, `SELECT * FROM starter_pending_renewals
              WHERE order_id = ? AND status = 'pending' ORDER BY created_at ASC, rowid ASC`, order.id)
              .all<PendingRenewalRow>()
          : Promise.resolve({ results: [] as PendingRenewalRow[] }),
        loadUnresolvedOverlapPaymentRefs(db, provider, environment, order.id),
        loadBatchUsageByOrder(db, order.id),
      ])

      const periodByCycle = new Map<string, StoredPeriodRow>(
        existingPeriods.results.map(p => [
          p.cycle_ref,
          {
            starts: p.starts,
            expires: p.expires,
            observed_at: p.observed_at,
            source_event_ref: p.source_event_ref,
            conflict_event_ref: p.conflict_event_ref,
            conflict_details: p.conflict_details,
          },
        ]),
      )
      const unresolvedConflictCycles = new Set<string>(
        existingPeriods.results.filter(p => p.conflict_event_ref !== null).map(p => p.cycle_ref),
      )
      const storedEventPeriod = eventPeriod ? periodByCycle.get(eventPeriod.cycle) : undefined
      const eventCycleCharges = eventPeriod
        ? allCharges.results.filter(c => c.subscription_ref === targetSubRef && c.cycle_ref === eventPeriod.cycle)
        : []
      const liveGate: LivePeriodGateResult = eventPeriod && !storedEventPeriod?.conflict_event_ref
        ? await evaluateLivePeriodGate({
            db,
            provider,
            environment,
            orderId: order.id,
            subscriptionRef: targetSubRef,
            storedPeriod: storedEventPeriod,
            eventPeriod,
            eventAtMs,
            cycleCharges: eventCycleCharges,
            allWindows: allWindows.results,
            batchByChargeId,
            unresolvedOverlapPaymentRefs,
          })
        : { kind: 'normal', resolvedSameMsBounds: [], supersededPendingOverlap: null }

      const reconcileConflictCycles = liveGate.kind === 'promote_pending_overlap' && eventPeriod
        ? new Set([...unresolvedConflictCycles, eventPeriod.cycle])
        : unresolvedConflictCycles
      const reconcileEventPeriod = liveGate.kind === 'normal' ? eventPeriod : null

      const reconciliation = reconcileSubscriptionFulfillment({
        order,
        targetSubRef,
        allCharges: allCharges.results,
        allWindows: allWindows.results,
        periodByCycle,
        eventPeriod: reconcileEventPeriod,
        eventAtMs,
        pendingRenewals: pendingRenewals.results,
        unresolvedOverlapPaymentRefs,
        unresolvedConflictCycles: reconcileConflictCycles,
        willBeActive,
      })

      // Step 1: Resolve/isolate/claim pending renewals BEFORE activating starter_orders so
      // starter_guard_activate_unconsumed_pending aborts & retries if another pending raced in.
      const preActivationPatches: Statement[] = []
      const postActivationPatches: Statement[] = []
      const appliedAt = now()

      for (const pending of reconciliation.resolvedDuplicatePendings) {
        preActivationPatches.push(
          sql(db, `UPDATE starter_pending_renewals SET status = 'resolved', claimed_event_ref = ?, resolved_at = ?
            WHERE id = ? AND status = 'pending'`, eventId, appliedAt, pending.id),
        )
        postActivationPatches.push(
          sql(db, `DELETE FROM starter_billing_reviews
            WHERE provider = ? AND environment = ? AND event_ref = ? AND reason = 'pending_renewal_confirmation'
              AND EXISTS (SELECT 1 FROM starter_pending_renewals WHERE id = ? AND status = 'resolved' AND claimed_event_ref = ?)
              AND ${NO_EXCEPTION_RESOLUTION_GUARD_SQL}`,
          pending.provider, pending.environment, pending.event_ref, pending.id, eventId),
        )
      }

      for (const { pending, reason } of reconciliation.conflictingPendings) {
        const fallbackConflictRef = reason === 'overlapping_period_review'
          ? `overlap:${pending.payment_ref}`
          : `review:${reason}:${pending.payment_ref}`
        preActivationPatches.push(
          sql(db, `UPDATE starter_pending_renewals SET status = 'review', claimed_event_ref = ?, resolved_at = ?
            WHERE id = ? AND status = 'pending'
              AND EXISTS (SELECT 1 FROM starter_orders WHERE id = ? AND (${NORMALIZED_CHECKED_MS_SQL}) < ?)`,
          eventId, appliedAt, pending.id, order.id, eventAtMs),
          // Write conflict review ONLY when THIS eventId actually claimed and moved the
          // pending row to 'review'. If a legacy DB already has a resolution for `pending.event_ref`,
          // preserve that row untouched and open a fresh unresolved exception row under `fallbackConflictRef`.
          trackReviewStatement(
            sql(db, `INSERT INTO starter_billing_reviews(provider, environment, event_ref, order_id, reason, created)
              SELECT ?, ?, ?, ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM starter_pending_renewals
                  WHERE id = ? AND status = 'review' AND claimed_event_ref = ?
               )
                 AND NOT EXISTS (
                   SELECT 1 FROM starter_review_resolutions rr
                    WHERE rr.kind = 'exception'
                      AND rr.provider = ?
                      AND rr.environment = ?
                      AND rr.ref = ?
                 )
              ON CONFLICT(provider, environment, event_ref) DO UPDATE SET reason = excluded.reason`,
            pending.provider, pending.environment, pending.event_ref, order.id, reason, appliedAt,
            pending.id, eventId, pending.provider, pending.environment, pending.event_ref),
            reason,
            order.id,
            pending.event_ref,
          ),
          trackReviewStatement(
            sql(db, `INSERT OR IGNORE INTO starter_billing_reviews(provider, environment, event_ref, order_id, reason, created)
              SELECT ?, ?, ?, ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM starter_pending_renewals
                  WHERE id = ? AND status = 'review' AND claimed_event_ref = ?
               )
                 AND EXISTS (
                   SELECT 1 FROM starter_review_resolutions rr
                    WHERE rr.kind = 'exception'
                      AND rr.provider = ?
                      AND rr.environment = ?
                      AND rr.ref = ?
                 )`,
            pending.provider, pending.environment, fallbackConflictRef, order.id, reason, appliedAt,
            pending.id, eventId, pending.provider, pending.environment, pending.event_ref),
            reason,
            order.id,
            fallbackConflictRef,
          ),
        )
      }

      for (const item of reconciliation.acceptedPendings) {
        const { pending, meta, subRef } = item
        // Step 1: Claim pending with claimed_event_ref = eventId (charge insertion happens in Step 3 AFTER order is active).
        preActivationPatches.push(
          sql(db, `UPDATE starter_pending_renewals SET status = 'applied', claimed_event_ref = ?, resolved_at = ?
            WHERE id = ? AND status = 'pending'
              AND EXISTS (SELECT 1 FROM starter_orders WHERE id = ? AND (${NORMALIZED_CHECKED_MS_SQL}) < ?)`,
          eventId, appliedAt, pending.id, order.id, eventAtMs),
        )
        // Step 3: Insert charge ONLY for the pending row actually claimed by THIS eventId (after order is 'active').
        postActivationPatches.push(
          sql(db, `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref,
            minor_amount, currency, period_start, period_end, feature, units, subscription_ref)
            SELECT ?, o.id, o.provider, o.environment, pr.payment_ref, pr.cycle_ref,
              pr.amount_minor, o.currency, pr.starts_at, pr.expires_at, ?, pr.credits, ?
              FROM starter_orders o
              JOIN starter_pending_renewals pr ON pr.order_id = o.id
             WHERE o.id = ?
               AND pr.id = ?
               AND pr.status = 'applied'
               AND pr.claimed_event_ref = ?`,
          crypto.randomUUID(), meta.feature ?? order.feature, subRef, order.id, pending.id, eventId),
          sql(db, `UPDATE starter_orders SET status = 'paid'
            WHERE id = ? AND status <> 'refunded'
              AND EXISTS (SELECT 1 FROM starter_pending_renewals WHERE id = ? AND status = 'applied' AND claimed_event_ref = ?)
              AND EXISTS (SELECT 1 FROM starter_charges WHERE order_id = ? AND payment_ref = ?)`,
          order.id, pending.id, eventId, order.id, pending.payment_ref),
          sql(db, `DELETE FROM starter_billing_reviews
            WHERE provider = ? AND environment = ? AND event_ref = ? AND reason = 'pending_renewal_confirmation'
              AND EXISTS (SELECT 1 FROM starter_pending_renewals WHERE id = ? AND status = 'applied' AND claimed_event_ref = ?)
              AND ${NO_EXCEPTION_RESOLUTION_GUARD_SQL}`,
          pending.provider, pending.environment, pending.event_ref, pending.id, eventId),
        )
        if (policy.afterPaymentStatements) {
          const synthEvent: ChargePaymentEvent = {
            type: 'payment',
            order: { id: order.id },
            payment: pending.payment_ref,
            cycle: pending.cycle_ref,
            customer: meta.customer ?? undefined,
            subscription: subRef ?? undefined,
            product: order.product_ref,
            portalLoginHash: meta.portalLoginHash ?? undefined,
            currency: pending.currency,
            amount: pending.amount_minor,
            list: pending.amount_minor,
            due: pending.amount_minor,
            starts: pending.starts_at ?? undefined,
            expires: pending.expires_at ?? undefined,
          }
          postActivationPatches.push(...policy.afterPaymentStatements(db, synthEvent, order, pending.payment_ref))
        }
      }

      // Step 2: Advance starter_orders monotonically ONLY when eventAtMs > currentCheckedMs.
      const stateAdvanceStatements: Statement[] = shouldAdvanceState
        ? [
            sql(db, `UPDATE starter_orders SET subscription_ref = ?,
              customer_ref = COALESCE(customer_ref, ?), subscription_status = ?, subscription_checked = ?,
              subscription_checked_event_ref = ?
              WHERE id = ? AND (${NORMALIZED_CHECKED_MS_SQL}) < ?
                AND (subscription_ref IS NULL OR subscription_ref = ? OR (subscription_ref = ? AND ? = 1))
                AND (customer_ref IS NULL OR ? IS NULL OR customer_ref = ?)`, checkedSubscriptionRef,
            event.customer ?? null, event.state, eventAtMs, eventId, order.id, eventAtMs, event.subscription, order.subscription_ref,
            Number(replacement), event.customer ?? null, event.customer ?? null),
          ]
        : []

      // Stage B: Record non-overlapping period with business-timestamp LWW, atomically synchronize safe
      // same-cycle revisions across period + window + batch (R10-1), and freeze same-ms period conflicts (R10-2).
      const periodStatements: Statement[] = []
      let eventExtraDetails: Record<string, unknown> | undefined
      let deletedPendingOverlap: PendingOverlapRevision | null = null
      if (eventPeriod) {
        if (storedEventPeriod?.conflict_event_ref) {
          // Unresolved cycle conflict remains frozen until resolved explicitly via resolvePeriodConflict(),
          // while strictly newer or unknown same-ms validated notifications are queued in arrival order (R11-4 / R14-1).
          const conflictDetails = parsePeriodConflictDetails(storedEventPeriod.conflict_details)
          const conflictObservedAtMs = normalizeEpochMs(conflictDetails?.observed_at ?? storedEventPeriod.observed_at) ?? 0
          const resolvedSameMsBounds = await loadResolvedSameMsBounds(db, {
            orderId: order.id,
            subscriptionRef: targetSubRef,
            cycleRef: eventPeriod.cycle,
            observedAt: conflictObservedAtMs,
          })
          const newerPatch = buildDisputedNewerEventPatch({
            db,
            orderId: order.id,
            subscriptionRef: targetSubRef,
            eventId,
            eventAtMs,
            storedPeriod: storedEventPeriod,
            incoming: eventPeriod,
            resolvedSameMsBounds,
          })
          if (newerPatch.extraDetails) eventExtraDetails = newerPatch.extraDetails
          periodStatements.push(...newerPatch.statements)
        } else if (liveGate.kind === 'resolved_same_ms_duplicate') {
          eventExtraDetails = {
            resolved_same_ms_duplicate: true,
            resolved_observed_at: eventAtMs,
          }
        } else if (liveGate.kind === 'skip_pending_overlap') {
          // Late or identical-bounds event relative to an unresolved pending overlap revision.
        } else if (liveGate.kind === 'promote_pending_overlap') {
          deletedPendingOverlap = liveGate.pendingOverlap
          const conflictPatch = await buildSameMsConflictPatch({
            db,
            provider,
            environment,
            orderId: order.id,
            subscriptionRef: targetSubRef,
            eventId,
            eventAtMs,
            storedPeriod: storedEventPeriod,
            incoming: eventPeriod,
            resolvedSameMsBounds: liveGate.resolvedSameMsBounds,
            pendingOverlap: liveGate.pendingOverlap,
          })
          eventExtraDetails = conflictPatch.extraDetails
          periodStatements.push(...conflictPatch.statements)
        } else if (reconciliation.eventPeriodSameMsConflict && storedEventPeriod) {
          const conflictPatch = await buildSameMsConflictPatch({
            db,
            provider,
            environment,
            orderId: order.id,
            subscriptionRef: targetSubRef,
            eventId,
            eventAtMs,
            storedPeriod: storedEventPeriod,
            incoming: eventPeriod,
            resolvedSameMsBounds: liveGate.kind === 'normal' ? liveGate.resolvedSameMsBounds : [],
          })
          eventExtraDetails = conflictPatch.extraDetails
          periodStatements.push(...conflictPatch.statements)
        } else {
          const supersededOverlap = liveGate.kind === 'normal' ? liveGate.supersededPendingOverlap : null
          const revisionDecision = evaluateSameCycleRevision({
            storedPeriod: storedEventPeriod,
            incoming: eventPeriod,
            incomingAtMs: eventAtMs,
            cycleCharges: eventCycleCharges,
            allWindows: allWindows.results,
            batchByChargeId,
            unresolvedOverlapPaymentRefs,
          })
          if (revisionDecision.kind === 'sync') {
            if (supersededOverlap) {
              deletedPendingOverlap = supersededOverlap
              periodStatements.push(
                deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
              )
            }
            periodStatements.push(
              ...buildSameCycleSyncStatements(db, {
                orderId: order.id,
                subscriptionRef: targetSubRef,
                cycle: eventPeriod.cycle,
                chargeId: revisionDecision.chargeId,
                hasBatch: revisionDecision.hasBatch,
                starts: revisionDecision.newStarts,
                expires: revisionDecision.newExpires,
                observedAtMs: revisionDecision.observedAtMs,
                sourceEventRef: eventId,
                requireEnded: false,
              }),
            )
          } else if (revisionDecision.kind === 'restricted_review') {
            if (supersededOverlap && revisionDecision.reason === 'overlapping') {
              deletedPendingOverlap = supersededOverlap
              periodStatements.push(
                deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
              )
            }
            eventExtraDetails = buildDeferredOverlapRevisionDetails({
              reason: revisionDecision.reason,
              subscriptionRef: targetSubRef,
              cycleRef: eventPeriod.cycle,
              observedAt: eventAtMs,
              chargeId: revisionDecision.chargeId,
              oldStarts: revisionDecision.oldStarts,
              oldExpires: revisionDecision.oldExpires,
              newStarts: revisionDecision.newStarts,
              newExpires: revisionDecision.newExpires,
              eventRef: eventId,
            })
            periodStatements.push(review('period_revision_review', order.id))
          } else if (reconciliation.eventPeriodOverlaps) {
            if (supersededOverlap) {
              deletedPendingOverlap = supersededOverlap
              periodStatements.push(
                deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
              )
            }
            if (!reconciliation.eventPeriodConflictHandledByItem) {
              if (storedEventPeriod && eventAtMs > (normalizeEpochMs(storedEventPeriod.observed_at) ?? 0)) {
                eventExtraDetails = buildDeferredOverlapRevisionDetails({
                  reason: 'overlapping',
                  subscriptionRef: targetSubRef,
                  cycleRef: eventPeriod.cycle,
                  observedAt: eventAtMs,
                  chargeId: null,
                  oldStarts: storedEventPeriod.starts,
                  oldExpires: storedEventPeriod.expires,
                  newStarts: eventPeriod.starts,
                  newExpires: eventPeriod.expires,
                  eventRef: eventId,
                })
                periodStatements.push(review('period_revision_review', order.id))
              } else if (!storedEventPeriod) {
                eventExtraDetails = buildDeferredOverlapRevisionDetails({
                  reason: 'overlapping',
                  subscriptionRef: targetSubRef,
                  cycleRef: eventPeriod.cycle,
                  observedAt: eventAtMs,
                  chargeId: null,
                  oldStarts: null,
                  oldExpires: null,
                  newStarts: eventPeriod.starts,
                  newExpires: eventPeriod.expires,
                  eventRef: eventId,
                })
                periodStatements.push(review('overlapping_period_review', order.id))
              } else {
                periodStatements.push(review('overlapping_period_review', order.id))
              }
            }
          } else {
            if (supersededOverlap) {
              deletedPendingOverlap = supersededOverlap
              periodStatements.push(
                deletePendingOverlapReviewStatement(db, provider, environment, supersededOverlap),
              )
            }
            periodStatements.push(
              upsertSubscriptionPeriodStatement(db, {
                orderId: order.id,
                subscriptionRef: targetSubRef,
                cycle: eventPeriod.cycle,
                starts: eventPeriod.starts,
                expires: eventPeriod.expires,
                observedAtMs: eventAtMs,
                sourceEventRef: eventId,
                requireEnded: false,
              }),
            )
          }
        }
      }

      const conflictReviewStatements: Statement[] = []
      for (const conflict of reconciliation.conflictingExistingCharges) {
        const conflictEventRef = await resolveConflictEventRef(db, provider, environment, conflict.paymentRef)
        conflictReviewStatements.push(
          review('overlapping_period_review', order.id, {
            eventRef: conflictEventRef,
            createdAt: appliedAt,
          }),
        )
      }

      const windowStatements: Statement[] = []
      if (willBeActive) {
        for (const approved of reconciliation.approvedExistingChargeWindows) {
          windowStatements.push(
            sql(db, `INSERT OR IGNORE INTO starter_active_service_windows(
                id, order_id, charge_id, cycle_ref, starts_at, expires_at, status, created_at
              )
              SELECT c.id, c.order_id, c.id, c.cycle_ref, ?, ?, 'active', unixepoch()
                FROM starter_charges c
                JOIN starter_orders o ON o.id = c.order_id
                LEFT JOIN starter_subscription_periods p
                  ON p.order_id = c.order_id AND p.subscription_ref = c.subscription_ref AND p.cycle_ref = c.cycle_ref
               WHERE c.id = ? AND o.id = ? AND o.kind = 'subscription' AND c.refunded = 0
                 AND c.subscription_ref = o.subscription_ref
                 AND COALESCE(o.subscription_status, 'active') NOT IN ('paused', 'ended')
                 AND p.conflict_event_ref IS NULL`,
            approved.starts, approved.expires, approved.chargeId, order.id),
          )
        }
        for (const item of reconciliation.acceptedPendings) {
          if (!item.window) continue
          windowStatements.push(
            sql(db, `INSERT OR IGNORE INTO starter_active_service_windows(
                id, order_id, charge_id, cycle_ref, starts_at, expires_at, status, created_at
              )
              SELECT c.id, c.order_id, c.id, c.cycle_ref, ?, ?, 'active', unixepoch()
                FROM starter_charges c
                JOIN starter_orders o ON o.id = c.order_id
                JOIN starter_pending_renewals pr ON pr.order_id = o.id AND pr.payment_ref = c.payment_ref
                LEFT JOIN starter_subscription_periods p
                  ON p.order_id = c.order_id AND p.subscription_ref = c.subscription_ref AND p.cycle_ref = c.cycle_ref
               WHERE pr.id = ? AND pr.status = 'applied' AND pr.claimed_event_ref = ?
                 AND o.id = ? AND o.kind = 'subscription' AND c.refunded = 0
                 AND c.subscription_ref = o.subscription_ref
                 AND COALESCE(o.subscription_status, 'active') NOT IN ('paused', 'ended')
                 AND p.conflict_event_ref IS NULL`,
            item.window.starts, item.window.expires, item.pending.id, eventId, order.id),
          )
        }
      }

      const mainCasStatement = deletedPendingOverlap
        ? buildGuardedOrderCasStatement(db, {
            orderId: order.id,
            expectedRevision: Number(order.revision ?? 0),
            requireUnresolvedPendingOverlap: {
              provider,
              environment,
              eventRef: deletedPendingOverlap.eventRef,
              reviewReason: deletedPendingOverlap.reviewReason,
            },
            requireUnlockedCycle: eventPeriod
              ? {
                  provider,
                  environment,
                  subscriptionRef: targetSubRef,
                  cycleRef: eventPeriod.cycle,
                }
              : null,
          })
        : casOrder(order)

      try {
        await commitEventBatch([
          ...claimEvent(order.id, eventExtraDetails),
          mainCasStatement,
          ...preActivationPatches,
          ...stateAdvanceStatements,
          ...postActivationPatches,
          ...periodStatements,
          ...conflictReviewStatements,
          ...aggregate(db, order.id),
          ...windowStatements,
          ...(willBeActive ? [grant(db, order.id)] : []),
        ])
        return
      } catch (error) {
        if (attempt < MAX_CAS_RETRIES - 1 && (isOrderRevisionConflictError(error) || isBatchInUseCannotReviseError(error))) {
          continue
        }
        if (error instanceof Error && error.message.includes('pending_renewal_unconsumed') && attempt < MAX_CAS_RETRIES - 1) {
          continue
        }
        if (error instanceof Error && error.message.includes('deleted_account_payment')) {
          await commitEventBatch([...claimEvent(order.id), review('deleted_account_payment', order.id)])
          return
        }
        if (error instanceof Error && /UNIQUE constraint failed.*starter_charges/i.test(error.message)) {
          const allMatch = reconciliation.acceptedPendings.length > 0 && (await Promise.all(
            reconciliation.acceptedPendings.map(async item => {
              const existing = await sql(db, `SELECT order_id, payment_ref, minor_amount, currency, cycle_ref
                FROM starter_charges WHERE provider = ? AND environment = ? AND payment_ref = ?`,
              provider, environment, item.pending.payment_ref)
                .first<{ order_id: string; payment_ref: string; minor_amount: number; currency: string; cycle_ref: string }>()
              return Boolean(
                existing &&
                existing.order_id === item.pending.order_id &&
                existing.payment_ref === item.pending.payment_ref &&
                existing.minor_amount === item.pending.amount_minor &&
                existing.currency === item.pending.currency &&
                existing.cycle_ref === item.pending.cycle_ref,
              )
            }),
          )).every(Boolean)
          if (allMatch && attempt < MAX_CAS_RETRIES - 1) {
            continue
          }
          await commitEventBatch([...claimEvent(order.id), review('payment_or_cycle_conflict', order.id)])
          return
        }
        if (error instanceof Error && (error.message.includes('overlapping_service_period') || error.message.includes('overlapping_subscription_period'))) {
          if (attempt < MAX_CAS_RETRIES - 1) continue
          await commitEventBatch([
            ...claimEvent(order.id),
            ...stateAdvanceStatements,
            review('overlapping_period_review', order.id),
          ])
          return
        }
        throw error
      }
    }
    return
  }

  // Never auto-grant credits or activate entitlements for late/raced payments on a deleted personal account.
  if (await isDeletedPersonalAccount(db, order.account_id)) {
    await commitEventBatch([...claimEvent(order.id), review('deleted_account_payment', order.id)])
    return
  }

  // Mid-cycle proration invoices always route to manual review to prevent double-granting overlapping periods.
  if (event.proration !== undefined) {
    await commitEventBatch([...claimEvent(order.id), review('proration_requires_review', order.id)])
    return
  }

  const products = catalog(env).products
  const resolution = (policy.resolvePayment ?? defaultProviderPolicy.resolvePayment!)(event, order, products)
  const { changedProduct, mismatch, resolvedEvent } = resolution
  const effective = resolvedEvent ?? event
  if (!mismatch && policy.beforePaymentApply) {
    await policy.beforePaymentApply(db, effective, order, changedProduct)
  }

  const expectedList = changedProduct?.amount ?? order.minor_amount
  const discountAllowed = changedProduct ? Boolean(changedProduct.discount) : Boolean(order.allow_discount)
  const taxAmount = effective.taxAmount ?? 0
  const discountAmount = effective.discountAmount ?? 0
  const netAmount = effective.netAmount ?? (effective.due - taxAmount)
  const amountsConsistent =
    !effective.evidenceIncomplete &&
    price(effective.amount) &&
    price(effective.list) &&
    price(effective.due) &&
    price(taxAmount) &&
    price(discountAmount) &&
    price(netAmount) &&
    effective.list === expectedList &&
    effective.amount === effective.due &&
    netAmount + taxAmount === effective.due &&
    netAmount <= expectedList &&
    (effective.discountAmount === undefined || expectedList - discountAmount === netAmount)

  // Discount eligibility is strictly evaluated pre-tax so tax never masks an unauthorized discount.
  const discountApplied = Boolean(effective.hasDiscount) || discountAmount > 0 || netAmount < expectedList
  const unauthorizedDiscount = !discountAllowed && discountApplied

  if (mismatch || !amountsConsistent || unauthorizedDiscount ||
      effective.currency !== order.currency || (order.kind === 'subscription') !== Boolean(effective.subscription) ||
      (order.subscription_ref && effective.subscription && order.subscription_ref !== effective.subscription) ||
      (order.customer_ref && effective.customer && order.customer_ref !== effective.customer)) {
    await commitEventBatch([...claimEvent(order.id), review('payment_details_mismatch', order.id)])
    return
  }

  const subscription = effective.subscription ? checkedRef(effective.subscription) : null
  const payment = checkedRef(effective.payment)
  const cycleRef = order.kind === 'subscription' ? checkedRef(effective.cycle) : 'one'
  const period = validPeriod(effective.starts, effective.expires)

  for (let paymentAttempt = 0; paymentAttempt < MAX_CAS_RETRIES; paymentAttempt++) {
    if (paymentAttempt > 0) {
      const refreshed = await findOrder(order.id)
      if (!refreshed) return
      order = refreshed
      if (await isDeletedPersonalAccount(db, order.account_id)) {
        await commitEventBatch([...claimEvent(order.id), review('deleted_account_payment', order.id)])
        return
      }
      if ((order.subscription_ref && subscription && order.subscription_ref !== subscription) ||
          (order.customer_ref && effective.customer && order.customer_ref !== effective.customer)) {
        await commitEventBatch([...claimEvent(order.id), review('payment_details_mismatch', order.id)])
        return
      }
    }

    // Idempotent replay of an already-recorded charge or pending renewal must never create a new pending renewal.
    const existingCharge = await sql(db, `SELECT id FROM starter_charges
      WHERE provider = ? AND environment = ? AND payment_ref = ?`, provider, environment, payment).first<{ id: string }>()
    const existingPending = !existingCharge
      ? await sql(db, `SELECT id FROM starter_pending_renewals
          WHERE provider = ? AND environment = ? AND payment_ref = ?`, provider, environment, payment).first<{ id: string }>()
      : null
    if (existingPending) {
      await commitEventBatch(claimEvent(order.id))
      return
    }

    // B2: A brand-new positive payment arriving while subscription_status = 'ended' is held as a pending renewal
    // (blocking concurrent account deletion) until a validated 'active' event atomically applies it,
    // unless a matching confirmed full refund already arrived earlier (starter_early_refunds).
    // Recorded in unified Unix milliseconds (event.at if provided, else Date.now()).
    if (!existingCharge && order.kind === 'subscription' && order.subscription_status === 'ended') {
      const pendingPayload = JSON.stringify({
        customer: effective.customer ?? null,
        subscription,
        feature: changedProduct ? changedProduct.feature ?? null : order.feature,
        portalLoginHash: effective.portalLoginHash ?? null,
      })
      const pendingTimeMs = normalizeEpochMs(effective.at) ?? Date.now()
      const earlyRefund = await sql(db, `SELECT refund_ref, amount_minor, currency FROM starter_early_refunds
        WHERE provider = ? AND environment = ? AND payment_ref = ? AND matched_at IS NULL`,
      provider, environment, payment).first<{ refund_ref: string; amount_minor: number; currency: string }>()
      const matchesEarlyRefund = Boolean(
        earlyRefund && earlyRefund.amount_minor === effective.amount && earlyRefund.currency === effective.currency,
      )
      const pendingId = crypto.randomUUID()
      const resolvedNow = now()
      try {
        if (matchesEarlyRefund && earlyRefund) {
          await commitEventBatch([
            ...claimEvent(order.id),
            casOrder(order),
            sql(db, `INSERT INTO starter_pending_renewals(
                id, order_id, provider, environment, payment_ref, event_ref, cycle_ref,
                starts_at, expires_at, amount_minor, currency, credits, payload_json, status, created_at, resolved_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'resolved', ?, ?)`,
            pendingId, order.id, provider, environment, payment, eventId, cycleRef,
            period ? effective.starts! : null, period ? effective.expires! : null,
            effective.amount, effective.currency, changedProduct?.units ?? order.units, pendingPayload,
            pendingTimeMs, resolvedNow),
            sql(db, `UPDATE starter_early_refunds SET order_id = ?, matched_at = ?
              WHERE provider = ? AND environment = ? AND payment_ref = ? AND matched_at IS NULL`,
            order.id, resolvedNow, provider, environment, payment),
            sql(db, `UPDATE starter_refunds SET status = 'applied'
              WHERE provider = ? AND environment = ? AND refund_ref = ? AND full_confirmed = 1`,
            provider, environment, earlyRefund.refund_ref),
          ])
          return
        }
        await commitEventBatch([
          ...claimEvent(order.id),
          casOrder(order),
          sql(db, `INSERT INTO starter_pending_renewals(
              id, order_id, provider, environment, payment_ref, event_ref, cycle_ref,
              starts_at, expires_at, amount_minor, currency, credits, payload_json, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          pendingId, order.id, provider, environment, payment, eventId, cycleRef,
          period ? effective.starts! : null, period ? effective.expires! : null,
          effective.amount, effective.currency, changedProduct?.units ?? order.units, pendingPayload, pendingTimeMs),
          review('pending_renewal_confirmation', order.id),
        ])
        return
      } catch (error) {
        if (paymentAttempt < MAX_CAS_RETRIES - 1 && isOrderRevisionConflictError(error)) {
          continue
        }
        if (error instanceof Error && error.message.includes('deleted_account_payment')) {
          await commitEventBatch([...claimEvent(order.id), review('deleted_account_payment', order.id)])
          return
        }
        if (paymentAttempt < MAX_CAS_RETRIES - 1 && error instanceof Error &&
            (error.message.includes('early_refund_exists') || error.message.includes('order_not_ended'))) {
          continue
        }
        if (error instanceof Error && /UNIQUE constraint failed.*starter_pending_renewals/i.test(error.message)) {
          // Concurrent duplicate payment_ref raced to create the same pending renewal: read back and return idempotently.
          const concurrentPending = await sql(db, `SELECT id FROM starter_pending_renewals
            WHERE provider = ? AND environment = ? AND payment_ref = ?`, provider, environment, payment).first<{ id: string }>()
          if (concurrentPending) {
            await commitEventBatch(claimEvent(order.id))
            return
          }
        }
        throw error
      }
    }

    // Guard against overlapping subscription service periods across all active windows
    // (respecting unresolved overlap reviews, unresolved cycle period conflicts, and the single authoritative business-time period selector).
    let cycleHasUnresolvedPeriodConflict = false
    if (!existingCharge && order.kind === 'subscription' && subscription) {
      const unresolvedOverlapPaymentRefs = await loadUnresolvedOverlapPaymentRefs(db, provider, environment, order.id)
      if (unresolvedOverlapPaymentRefs.has(payment)) {
        try {
          await commitEventBatch([...claimEvent(order.id), casOrder(order)])
          return
        } catch (error) {
          if (paymentAttempt < MAX_CAS_RETRIES - 1 && isOrderRevisionConflictError(error)) continue
          throw error
        }
      }
      const storedPeriod = await sql(db, `SELECT starts, expires, observed_at, source_event_ref, conflict_event_ref, conflict_details
        FROM starter_subscription_periods
       WHERE order_id = ? AND subscription_ref = ? AND cycle_ref = ?`,
      order.id, subscription, cycleRef).first<StoredPeriodRow>()
      cycleHasUnresolvedPeriodConflict = Boolean(storedPeriod?.conflict_event_ref)
      if (!cycleHasUnresolvedPeriodConflict) {
        const periodDecision = period
          ? selectAuthoritativePeriod(null, { starts: effective.starts!, expires: effective.expires! }, effective.at ?? null)
          : selectAuthoritativePeriod(storedPeriod, null, null)
        const candidatePeriod = periodDecision?.kind === 'selected' ? periodDecision.period : null
        if (candidatePeriod && candidatePeriod.expires > candidatePeriod.starts) {
          const overlapping = await sql(db, `SELECT 1 FROM starter_active_service_windows
            WHERE order_id = ? AND status = 'active'
              AND starts_at < ? AND expires_at > ?
            LIMIT 1`, order.id, candidatePeriod.expires, candidatePeriod.starts).first()
          if (overlapping) {
            try {
              await commitEventBatch([...claimEvent(order.id), casOrder(order), review('overlapping_period_review', order.id)])
              return
            } catch (error) {
              if (paymentAttempt < MAX_CAS_RETRIES - 1 && isOrderRevisionConflictError(error)) continue
              throw error
            }
          }
        }
      }
    }

    const extraStatements = policy.afterPaymentStatements ? policy.afterPaymentStatements(db, effective, order, payment) : []
    try {
      const insertChargeStmt = sql(db, `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref,
        minor_amount, currency, period_start, period_end, feature, units, subscription_ref)
        SELECT ?, id, provider, environment, ?, ?, ?, currency, ?, ?, ?, ?, ?
          FROM starter_orders WHERE id = ? AND subscription_ref IS ?
            AND (customer_ref IS NULL OR ? IS NULL OR customer_ref = ?)
            AND NOT EXISTS (SELECT 1 FROM starter_charges ec WHERE ec.provider = ? AND ec.environment = ? AND ec.payment_ref = ?)
        ON CONFLICT DO NOTHING`,
      crypto.randomUUID(), payment, cycleRef, effective.amount,
      period ? effective.starts! : null, period ? effective.expires! : null, changedProduct ? changedProduct.feature ?? null : order.feature,
      changedProduct?.units ?? order.units, subscription, order.id, subscription, effective.customer ?? null, effective.customer ?? null,
      provider, environment, payment)
      const settledOutcome = await commitEventBatch([
        ...claimEvent(order.id),
        casOrder(order),
        sql(db, `UPDATE starter_orders SET subscription_ref = COALESCE(subscription_ref, ?), customer_ref = COALESCE(customer_ref, ?)
          WHERE id = ? AND (subscription_ref IS NULL OR subscription_ref = ?)
            AND (customer_ref IS NULL OR ? IS NULL OR customer_ref = ?)`,
        subscription, effective.customer ?? null, order.id, subscription, effective.customer ?? null, effective.customer ?? null),
        insertChargeStmt,
        trackReviewStatement(
          sql(db, `INSERT OR IGNORE INTO starter_billing_reviews
            SELECT ?, ?, ?, ?, 'payment_or_cycle_conflict', ? WHERE NOT EXISTS (SELECT 1 FROM starter_charges
            WHERE order_id = ? AND payment_ref = ? AND minor_amount = ?)`,
          provider, environment, eventId, order.id, now(), order.id, payment, effective.amount),
          'payment_or_cycle_conflict',
          order.id,
          eventId,
        ),
        sql(db, `UPDATE starter_orders SET status = 'paid' WHERE id = ? AND status <> 'refunded'
          AND EXISTS (SELECT 1 FROM starter_charges WHERE order_id = ? AND payment_ref = ?)`, order.id, order.id, payment),
        ...extraStatements,
        ...aggregate(db, order.id),
        ...(cycleHasUnresolvedPeriodConflict ? [] : [insertActiveServiceWindowForPayment(db, order.id, payment)]),
        grant(db, order.id),
      ])
      if (settledOutcome === 'committed') {
        const chargeInsertIdx = lastBatchStatements.indexOf(insertChargeStmt)
        const chargeInserted = chargeInsertIdx >= 0 && changesOf(lastBatchResults[chargeInsertIdx]) > 0
        const receiptUrl = secureReceiptUrl(effective.receiptUrl, provider)
        if (receiptUrl) {
          await persistChargeReceiptBestEffort(db, provider, environment, order.id, payment, receiptUrl, effective.receiptKind ?? 'receipt')
        }
        if (chargeInserted && lastBatchReviewInserts === 0) {
          await fireLifecycleHook('onChargeSettled', {
            env,
            provider,
            environment,
            orderId: order.id,
            accountId: order.account_id,
            sku: changedProduct?.sku ?? order.sku,
            amountMinor: effective.amount,
            currency: effective.currency,
            paymentRef: payment,
          }, waitUntil)
        }
      }
      return
    } catch (error) {
      if (paymentAttempt < MAX_CAS_RETRIES - 1 && isOrderRevisionConflictError(error)) {
        continue
      }
      if (error instanceof Error && error.message.includes('order_ended_during_payment') && paymentAttempt < MAX_CAS_RETRIES - 1) {
        // R5-1: Order transitioned to 'ended' after our pre-read; atomic batch rolled back cleanly.
        // Reload order and re-route through the pending_renewal path.
        continue
      }
      if (error instanceof Error && error.message.includes('deleted_account_payment')) {
        await commitEventBatch([...claimEvent(order.id), review('deleted_account_payment', order.id)])
        return
      }
      if (error instanceof Error && (error.message.includes('overlapping_service_period') || error.message.includes('overlapping_subscription_period'))) {
        if (paymentAttempt < MAX_CAS_RETRIES - 1) continue
        await commitEventBatch([...claimEvent(order.id), review('overlapping_period_review', order.id)])
        return
      }
      throw error
    }
  }
}
