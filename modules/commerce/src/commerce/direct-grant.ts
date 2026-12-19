import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from '../admin/control-plane/contracts.ts'
import { catalog, type BillingEnv, type Mode, type Product } from './billing.ts'
import { DEFAULT_SUBSCRIPTION_GROUP, findSubscriptionConflict, listAccountSubscriptionStates, resolveSubscriptionGroup } from './billing/subscription-guard.ts'

export interface DirectGrantInput {
  readonly accountId: string
  readonly sku: string
  readonly periods: number
  readonly reason: string
  readonly requestId?: string
}

export interface DirectGrantResult {
  readonly ok: true
  readonly orderId: string
  readonly sku: string
  readonly kind: Product['kind']
  readonly periods: number
  readonly grantedUnits: number
  readonly subscriptionRef: string | null
  readonly startsAt: number | null
  readonly expiresAt: number | null
  readonly extended: boolean
  readonly auditId: string
}

function intervalSeconds(interval: Product['interval']): number {
  switch (interval) {
    case 'weekly':
      return 7 * 86400
    case 'quarterly':
      return 90 * 86400
    case 'yearly':
      return 365 * 86400
    default:
      return 30 * 86400
  }
}

/**
 * Deterministic non-null subscription_ref for direct-granted subscriptions.
 * Ensures SQLite `c.subscription_ref = o.subscription_ref` and migration 0008 window triggers pass cleanly.
 */
export function buildDirectGrantSubscriptionRef(accountId: string, sku: string): string {
  return `admin:${accountId}:${sku}`
}

async function lookupExistingGrant(
  db: AdminDatabase,
  grantId: string,
  environment: Mode,
  input: DirectGrantInput,
  product: Product,
  packStartsAt: number | null,
): Promise<DirectGrantResult | null> {
  const newOrderId = `admin-grant-ord-${grantId}`
  const chargePrefix = `admin-grant-chg-${grantId}`
  const paymentRefSingle = `admin-grant-pay-${grantId}`
  const paymentRefFirst = `admin-grant-pay-${grantId}-1`

  let existing = await db
    .prepare(
      `SELECT id, account_id AS accountId, environment, sku, kind, units,
              subscription_ref AS subscriptionRef, created
         FROM starter_orders
        WHERE id = ?
        LIMIT 1`,
    )
    .bind(newOrderId)
    .first<{
      id: string
      accountId: string
      environment: string
      sku: string
      kind: string
      units: number
      subscriptionRef: string | null
      created: number
    }>()

  if (!existing) {
    const matchedCharge = await db
      .prepare(
        `SELECT order_id AS orderId
           FROM starter_charges
          WHERE provider = 'admin'
            AND (payment_ref = ? OR payment_ref = ?)
          LIMIT 1`,
      )
      .bind(paymentRefSingle, paymentRefFirst)
      .first<{ orderId: string }>()
    if (matchedCharge) {
      existing = await db
        .prepare(
          `SELECT id, account_id AS accountId, environment, sku, kind, units,
                  subscription_ref AS subscriptionRef, created
             FROM starter_orders
            WHERE id = ?
            LIMIT 1`,
        )
        .bind(matchedCharge.orderId)
        .first<{
          id: string
          accountId: string
          environment: string
          sku: string
          kind: string
          units: number
          subscriptionRef: string | null
          created: number
        }>()
    }
  }
  if (!existing) return null

  if (
    existing.accountId !== input.accountId ||
    existing.environment !== environment ||
    existing.sku !== product.sku ||
    existing.kind !== product.kind
  ) {
    throw new AdminOperationError(
      'idempotency_conflict',
      'requestId was already used for a different account, environment, or product.',
      409,
    )
  }

  const audit = await db
    .prepare(
      `SELECT id, detail
         FROM starter_admin_audit
        WHERE action = 'direct_grant'
          AND (
            json_extract(detail, '$.grantId') = ?
            OR (
              json_extract(detail, '$.grantId') IS NULL
              AND json_extract(detail, '$.orderId') = ?
              AND target_id = ?
            )
          )
        ORDER BY CASE WHEN json_extract(detail, '$.grantId') = ? THEN 0 ELSE 1 END ASC, created DESC, id DESC
        LIMIT 1`,
    )
    .bind(grantId, existing.id, existing.accountId, grantId)
    .first<{ id: string; detail: string }>()
    .catch(() => null)

  interface GrantAuditDetail {
    periods?: number
    extended?: boolean
    startsAt?: number | null
    expiresAt?: number | null
  }
  let auditDetail: GrantAuditDetail | null = null
  if (audit?.detail) {
    try {
      auditDetail = JSON.parse(audit.detail) as GrantAuditDetail
    } catch {
      auditDetail = null
    }
  }

  const charges = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN refunded = 0 THEN units ELSE 0 END), 0) AS activeUnits,
              COUNT(*) AS totalCount
         FROM starter_charges
        WHERE order_id = ?
          AND provider = 'admin'
          AND (id = ? OR id LIKE ?)`,
    )
    .bind(existing.id, chargePrefix, `${chargePrefix}-%`)
    .first<{ activeUnits: number; totalCount: number }>()

  const recordedPeriods =
    typeof auditDetail?.periods === 'number'
      ? auditDetail.periods
      : product.kind === 'pack' && product.units > 0
        ? Math.round(Number(existing.units) / product.units)
        : Number(charges?.totalCount ?? 0) > 0
          ? Number(charges?.totalCount)
          : input.periods
  if (recordedPeriods !== input.periods) {
    throw new AdminOperationError(
      'idempotency_conflict',
      'requestId was already used with a different period count.',
      409,
    )
  }

  const windows = await db
    .prepare(
      `SELECT MIN(starts_at) AS startsAt, MAX(expires_at) AS expiresAt
         FROM starter_active_service_windows
        WHERE order_id = ?
          AND (charge_id = ? OR charge_id LIKE ?)`,
    )
    .bind(existing.id, chargePrefix, `${chargePrefix}-%`)
    .first<{ startsAt: number | null; expiresAt: number | null }>()

  const extended =
    typeof auditDetail?.extended === 'boolean'
      ? auditDetail.extended
      : existing.id !== newOrderId

  return {
    auditId: audit?.id ?? '',
    ok: true,
    orderId: existing.id,
    sku: product.sku,
    kind: product.kind,
    periods: recordedPeriods,
    grantedUnits: Number(charges?.activeUnits ?? 0),
    subscriptionRef: existing.subscriptionRef ?? null,
    startsAt:
      product.kind === 'subscription'
        ? (windows?.startsAt ?? auditDetail?.startsAt ?? null)
        : (packStartsAt ?? Number(existing.created)),
    expiresAt:
      product.kind === 'subscription'
        ? (windows?.expiresAt ?? auditDetail?.expiresAt ?? null)
        : null,
    extended,
  }
}

/**
 * Grants a catalog product (subscription, credit pack, or feature unlock) directly to an account.
 * - Blocks granting a subscription if an active external paid subscription exists (409 `has_paid_subscription`).
 * - Blocks switching to a different SKU while another direct/redeem subscription is active (409 `different_plan`).
 * - Seamlessly extends same-SKU active direct-granted subscriptions without overlapping windows.
 * - Atomically commits all records plus an immutable `starter_admin_audit` row via D1 `db.batch()`.
 */
export async function grantPlanToAccount(
  db: AdminDatabase,
  env: BillingEnv,
  environment: Mode,
  principal: AdminPrincipal,
  input: DirectGrantInput,
  nowEpoch = Math.floor(Date.now() / 1000),
): Promise<DirectGrantResult> {
  if (!Number.isSafeInteger(input.periods) || input.periods < 1 || input.periods > 120) {
    throw new AdminOperationError('invalid_periods', 'periods must be an integer between 1 and 120', 400)
  }
  const reason = input.reason.trim()
  if (reason.length < 2 || reason.length > 200 || /[\x00-\x1f\x7f]/.test(reason)) {
    throw new AdminOperationError('invalid_reason', 'reason must be 2..200 printable characters', 400)
  }

  const product = catalog(env).products.find(item => item.sku === input.sku)
  if (!product) {
    throw new AdminOperationError('sku_not_found', `SKU '${input.sku}' is not present in COMMERCE_CATALOG`, 404)
  }

  const account = await db
    .prepare(
      `SELECT a.id, COALESCE(a.personal_user, (
         SELECT m.user_id FROM starter_members m WHERE m.account_id = a.id AND m.role = 'owner' LIMIT 1
       )) AS ownerUserId
         FROM starter_accounts a
        WHERE a.id = ?`,
    )
    .bind(input.accountId)
    .first<{ id: string; ownerUserId: string | null }>()
  if (!account?.ownerUserId) {
    throw new AdminOperationError('account_not_found', 'Target account not found', 404)
  }

  const explicitRequestId = input.requestId?.trim() ?? ''
  const grantId = explicitRequestId || crypto.randomUUID()
  const newOrderId = `admin-grant-ord-${grantId}`
  const auditId = crypto.randomUUID()

  const commitGrantBatch = async (stmts: Parameters<typeof db.batch>[0], packInfo?: { startsAt: number }): Promise<DirectGrantResult | null> => {
    if (explicitRequestId) {
      const replay = await lookupExistingGrant(db, grantId, environment, input, product, packInfo?.startsAt ?? null)
      if (replay) return replay
    }
    try {
      await db.batch(stmts)
      return null
    } catch (error) {
      if (explicitRequestId && error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        const replay = await lookupExistingGrant(db, grantId, environment, input, product, packInfo?.startsAt ?? null)
        if (replay) return replay
        throw new AdminOperationError('idempotency_conflict', 'Grant requestId conflicts with an existing order.', 409)
      }
      throw error
    }
  }

  if (product.kind !== 'subscription') {
    const orderId = newOrderId
    const chargeId = `admin-grant-chg-${grantId}`
    const totalUnits = product.kind === 'pack' ? product.units * input.periods : 0
    const stmts = [
      db
        .prepare(
          `INSERT INTO starter_orders(
             id, account_id, buyer_id, request_key, provider, environment, sku,
             product_ref, kind, units, feature, minor_amount, currency, status, created
           ) VALUES (?, ?, ?, ?, 'admin', ?, ?, ?, ?, ?, ?, 0, ?, 'paid', ?)`,
        )
        .bind(
          orderId,
          account.id,
          account.ownerUserId,
          `admin-grant-${grantId}`,
          environment,
          product.sku,
          `admin:${product.sku}`,
          product.kind,
          totalUnits,
          product.feature ?? null,
          product.currency,
          nowEpoch,
        ),
      db
        .prepare(
          `INSERT INTO starter_charges(
             id, order_id, provider, environment, payment_ref, cycle_ref,
             minor_amount, currency, units, feature, period_start
           ) VALUES (?, ?, 'admin', ?, ?, 'one', 0, ?, ?, ?, ?)`,
        )
        .bind(
          chargeId,
          orderId,
          environment,
          `admin-grant-pay-${grantId}`,
          product.currency,
          totalUnits,
          product.feature ?? null,
          nowEpoch,
        ),
    ]
    if (totalUnits > 0) {
      stmts.push(
        db
          .prepare(
            'INSERT INTO starter_credit_batches(id, account_id, units, starts, expires) VALUES (?, ?, ?, ?, NULL)',
          )
          .bind(chargeId, account.id, totalUnits, nowEpoch),
      )
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'direct_grant', 'account', ?, ?, ?)`,
        )
        .bind(
          auditId,
          principal.actorId,
          account.id,
          JSON.stringify({
            grantId,
            orderId,
            sku: product.sku,
            kind: product.kind,
            periods: input.periods,
            grantedUnits: totalUnits,
            extended: false,
            reason,
          }),
          nowEpoch,
        ),
    )
    const replay = await commitGrantBatch(stmts, { startsAt: nowEpoch })
    if (replay) return replay
    return {
      ok: true,
      orderId,
      sku: product.sku,
      kind: product.kind,
      periods: input.periods,
      grantedUnits: totalUnits,
      subscriptionRef: null,
      startsAt: nowEpoch,
      expiresAt: null,
      extended: false,
      auditId,
    }
  }

  // Subscription direct grant: check existing active subscriptions for conflicts or seamless extension,
  // with optimistic CAS retry on concurrent same-SKU extensions.
  if (explicitRequestId) {
    const replay = await lookupExistingGrant(db, grantId, environment, input, product, null)
    if (replay) return replay
  }

  const maxAttempts = 3
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const catalogProducts = catalog(env).products
    const targetGroup = product.subscriptionGroup?.trim() || DEFAULT_SUBSCRIPTION_GROUP
    const allStates = await listAccountSubscriptionStates(db as unknown as Parameters<typeof listAccountSubscriptionStates>[0], account.id, environment, nowEpoch)
    const conflict = findSubscriptionConflict(
      allStates,
      { sku: product.sku, subscriptionGroup: targetGroup, catalogProducts, mode: 'direct', nowSec: nowEpoch },
      catalogProducts,
    )
    if (conflict) {
      throw new AdminOperationError(
        conflict.code,
        conflict.kind === 'external_paid'
          ? `Account already holds an active ${conflict.existingProvider} subscription (${conflict.existingSku})`
          : `Account already has an active direct/redeem subscription for SKU '${conflict.existingSku}'`,
        409,
        {
          existingOrderId: conflict.existingOrderId,
          existingProvider: conflict.existingProvider,
          existingSku: conflict.existingSku,
        },
      )
    }

    const activeSubsList = allStates.filter(
      sub => !sub.isOpenCheckout && resolveSubscriptionGroup(catalogProducts, sub.sku) === targetGroup,
    )
    const sameSkuExisting = activeSubsList.find(
      sub => sub.sku === product.sku && sub.provider === 'admin',
    )
    const sameSkuActiveWindows = activeSubsList.filter(
      sub => sub.sku === product.sku && (sub.provider === 'admin' || sub.provider === 'redeem'),
    )

    const deterministicRef = buildDirectGrantSubscriptionRef(account.id, product.sku)
    // Also look up any previously expired/ended direct-grant order holding the same deterministic
    // (provider='admin', environment, subscription_ref) key so re-granting after expiry cleanly reactivates
    // the existing order row instead of hitting a UNIQUE constraint violation.
    const priorSameSkuOrder = sameSkuExisting
      ? null
      : await db
          .prepare(
            `SELECT id, subscription_ref AS subscriptionRef, revision
               FROM starter_orders
              WHERE provider = 'admin'
                AND environment = ?
                AND subscription_ref = ?
              LIMIT 1`,
          )
          .bind(environment, deterministicRef)
          .first<{ id: string; subscriptionRef: string; revision: number }>()

    const reusableOrder = sameSkuExisting ?? priorSameSkuOrder
    const subRef = reusableOrder?.subscriptionRef || deterministicRef
    const orderId = reusableOrder ? reusableOrder.id : `admin-grant-ord-${grantId}`
    const periodLen = intervalSeconds(product.interval)
    const maxWindowExpires = sameSkuActiveWindows.reduce(
      (max, item) => Math.max(max, Number(item.maxExpires ?? 0)),
      0,
    )
    const baseStart = Math.max(nowEpoch, maxWindowExpires)
    const isExtended = maxWindowExpires > nowEpoch

    const stmts = []
    if (!reusableOrder) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO starter_orders(
               id, account_id, buyer_id, request_key, provider, environment, sku,
               product_ref, kind, units, feature, minor_amount, currency, status,
               subscription_ref, subscription_status, subscription_checked, created
             ) VALUES (?, ?, ?, ?, 'admin', ?, ?, ?, 'subscription', ?, ?, 0, ?, 'paid', ?, 'active', ?, ?)`,
          )
          .bind(
            orderId,
            account.id,
            account.ownerUserId,
            `admin-grant-${grantId}`,
            environment,
            product.sku,
            `admin:${product.sku}`,
            product.units,
            product.feature ?? null,
            product.currency,
            subRef,
            nowEpoch * 1000,
            nowEpoch,
          ),
      )
    } else {
      const expectedRevision = Number(reusableOrder.revision ?? 0)
      stmts.push(
        db
          .prepare(
            `UPDATE starter_orders
                SET units = ?, feature = ?, currency = ?, status = 'paid',
                    subscription_ref = ?, subscription_status = 'active',
                    subscription_checked = ?, revision = ?
              WHERE id = ?`,
          )
          .bind(
            product.units,
            product.feature ?? null,
            product.currency,
            subRef,
            nowEpoch * 1000,
            expectedRevision + 1,
            orderId,
          ),
      )
    }

    // Create one non-overlapping charge + period + active service window + credit batch per granted period.
    // Keep statements bounded for D1 limits: if periods > 12, collapse into a single contiguous multi-period window.
    const totalGrantedUnits = product.units * input.periods
    const finalExpires = baseStart + periodLen * input.periods

    if (input.periods <= 12) {
      for (let idx = 0; idx < input.periods; idx += 1) {
        const segStart = baseStart + idx * periodLen
        const segEnd = segStart + periodLen
        const chargeId = `admin-grant-chg-${grantId}-${idx + 1}`
        const cycleRef = `grant:${grantId}:${idx + 1}`
        stmts.push(
          db
            .prepare(
              `INSERT INTO starter_charges(
                 id, order_id, provider, environment, payment_ref, cycle_ref,
                 subscription_ref, minor_amount, currency, units, feature, period_start, period_end
               ) VALUES (?, ?, 'admin', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
            )
            .bind(
              chargeId,
              orderId,
              environment,
              `admin-grant-pay-${grantId}-${idx + 1}`,
              cycleRef,
              subRef,
              product.currency,
              product.units,
              product.feature ?? null,
              segStart,
              segEnd,
            ),
          db
            .prepare(
              `INSERT INTO starter_subscription_periods(
                 order_id, subscription_ref, cycle_ref, starts, expires, observed_at, source_event_ref
               ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(orderId, subRef, cycleRef, segStart, segEnd, nowEpoch * 1000, `admin-grant:${grantId}:${idx + 1}`),
          db
            .prepare(
              `INSERT INTO starter_active_service_windows(
                 id, order_id, charge_id, cycle_ref, starts_at, expires_at, status, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
            )
            .bind(chargeId, orderId, chargeId, cycleRef, segStart, segEnd, nowEpoch),
        )
        if (product.units > 0) {
          stmts.push(
            db
              .prepare(
                'INSERT INTO starter_credit_batches(id, account_id, units, starts, expires) VALUES (?, ?, ?, ?, ?)',
              )
              .bind(chargeId, account.id, product.units, segStart, segEnd),
          )
        }
      }
    } else {
      const chargeId = `admin-grant-chg-${grantId}`
      const cycleRef = `grant:${grantId}:span`
      stmts.push(
        db
          .prepare(
            `INSERT INTO starter_charges(
               id, order_id, provider, environment, payment_ref, cycle_ref,
               subscription_ref, minor_amount, currency, units, feature, period_start, period_end
             ) VALUES (?, ?, 'admin', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          )
          .bind(
            chargeId,
            orderId,
            environment,
            `admin-grant-pay-${grantId}`,
            cycleRef,
            subRef,
            product.currency,
            totalGrantedUnits,
            product.feature ?? null,
            baseStart,
            finalExpires,
          ),
        db
          .prepare(
            `INSERT INTO starter_subscription_periods(
               order_id, subscription_ref, cycle_ref, starts, expires, observed_at, source_event_ref
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(orderId, subRef, cycleRef, baseStart, finalExpires, nowEpoch * 1000, `admin-grant:${grantId}`),
        db
          .prepare(
            `INSERT INTO starter_active_service_windows(
               id, order_id, charge_id, cycle_ref, starts_at, expires_at, status, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
          )
          .bind(chargeId, orderId, chargeId, cycleRef, baseStart, finalExpires, nowEpoch),
      )
      if (totalGrantedUnits > 0) {
        stmts.push(
          db
            .prepare(
              'INSERT INTO starter_credit_batches(id, account_id, units, starts, expires) VALUES (?, ?, ?, ?, ?)',
            )
            .bind(chargeId, account.id, totalGrantedUnits, baseStart, finalExpires),
        )
      }
    }

    stmts.push(
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'direct_grant', 'account', ?, ?, ?)`,
        )
        .bind(
          auditId,
          principal.actorId,
          account.id,
          JSON.stringify({
            grantId,
            orderId,
            sku: product.sku,
            kind: product.kind,
            periods: input.periods,
            grantedUnits: totalGrantedUnits,
            subscriptionRef: subRef,
            startsAt: baseStart,
            expiresAt: finalExpires,
            extended: isExtended,
            reason,
          }),
          nowEpoch,
        ),
    )

    try {
      const replay = await commitGrantBatch(stmts)
      if (replay) return replay
      return {
        ok: true,
        orderId,
        sku: product.sku,
        kind: product.kind,
        periods: input.periods,
        grantedUnits: totalGrantedUnits,
        subscriptionRef: subRef,
        startsAt: baseStart,
        expiresAt: finalExpires,
        extended: isExtended,
        auditId,
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : ''
      const retryable =
        msg.includes('order_revision_conflict') ||
        msg.includes('overlapping_service_period') ||
        msg.includes('overlapping_subscription_period')
      if (attempt < maxAttempts - 1 && retryable) {
        continue
      }
      throw error
    }
  }
  throw new AdminOperationError('grant_conflict_retry', 'Concurrent subscription grant conflict; please retry.', 409)
}
