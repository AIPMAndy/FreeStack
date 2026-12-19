import {
  assertLastOwnerInvariant,
  assertWithinCeiling,
} from '../admin/control-plane/ceiling.ts'
import {
  AdminOperationError,
  type AdminDatabase,
  type AdminPrincipal,
} from '../admin/control-plane/contracts.ts'
import { readReport } from '../admin/report.ts'
import { TIMELINE_KIND_RANK } from '../admin/timeline.ts'
import type { AdminTimelineProvider, TimelineEvent } from '../kernel/contracts.ts'
import { emailFingerprint, type IdentityEnv } from './accounts.ts'
import {
  catalog,
  deriveDisplayNewerCandidate,
  extractQueuedPeriodEvents,
  parsePeriodConflictDetails,
  resolvePeriodConflict,
  type BillingEnv,
  type Mode,
} from './billing.ts'
import { toDisputeDto } from './billing/dispute.ts'
import { AVAILABLE_CREDIT_BATCH_PREDICATES } from './credit-balance.ts'
import type { Database } from './db.ts'
import { hashPassword, validatePasswordStrength } from './password.ts'

const FUNNEL_DIMENSIONS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'country',
  'locale',
] as const

export type FunnelDimension = typeof FUNNEL_DIMENSIONS[number]

const FUNNEL_COL_MAP: Readonly<Record<FunnelDimension, string>> = {
  utm_source: 'a.utm_source',
  utm_medium: 'a.utm_medium',
  utm_campaign: 'a.utm_campaign',
  utm_term: 'a.utm_term',
  utm_content: 'a.utm_content',
  country: 'a.country',
  locale: 'a.locale',
}

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{12,128}$/
const AVAILABLE_BALANCE_SUBQUERY = `SELECT COALESCE(SUM(b.available), 0) AS units FROM starter_batch_balance b
  JOIN starter_charges c ON c.id = b.id JOIN starter_orders o ON o.id = c.order_id
  WHERE b.account_id = ? AND o.environment = ? AND ${AVAILABLE_CREDIT_BATCH_PREDICATES}`

function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table:\s*(?:main\.)?starter_/i.test(error.message)
}

function cleanReason(reason: string, max = 200): string {
  const trimmed = reason.trim()
  if (trimmed.length < 2 || trimmed.length > max || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AdminOperationError('invalid_reason', `Reason must be 2..${max} printable characters`, 400)
  }
  return trimmed
}

async function resolveConfiguredOwnerHash(
  env?: (IdentityEnv & Record<string, unknown>) | null,
): Promise<string | null> {
  if (!env) return null
  const raw = typeof env.A7S_OWNER_EMAIL === 'string' ? env.A7S_OWNER_EMAIL.trim() : ''
  if (!raw) return null
  return (await emailFingerprint(env, raw)) ?? null
}

async function isConfiguredRootOwner(
  db: AdminDatabase,
  env: (IdentityEnv & Record<string, unknown>) | null | undefined,
  userId: string,
  targetLoginHash?: string | null,
): Promise<{ isRootOwner: boolean; ownerHash: string | null }> {
  const ownerHash = await resolveConfiguredOwnerHash(env)
  if (!ownerHash) return { isRootOwner: false, ownerHash: null }
  if (targetLoginHash && targetLoginHash === ownerHash) {
    return { isRootOwner: true, ownerHash }
  }
  if (!targetLoginHash) {
    const userRow = await db
      .prepare('SELECT login_hash AS loginHash FROM starter_users WHERE id = ?')
      .bind(userId)
      .first<{ loginHash: string }>()
    if (userRow?.loginHash === ownerHash) {
      return { isRootOwner: true, ownerHash }
    }
  }
  try {
    const identityHit = await db
      .prepare('SELECT 1 AS found FROM starter_identities WHERE user_id = ? AND email_hash = ? LIMIT 1')
      .bind(userId, ownerHash)
      .first<{ found: number }>()
    if (identityHit) return { isRootOwner: true, ownerHash }
  } catch (error) {
    if (!isMissingTable(error)) throw error
  }
  return { isRootOwner: false, ownerHash }
}

async function getTargetUserPermissions(
  db: AdminDatabase,
  userId: string,
  env?: (IdentityEnv & Record<string, unknown>) | null,
  targetLoginHash?: string | null,
): Promise<{ permissions: string[]; isRootOwner: boolean; ownerHash: string | null }> {
  const { isRootOwner, ownerHash } = await isConfiguredRootOwner(db, env, userId, targetLoginHash)
  let rbacPerms: string[] = []
  try {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT rp.permission_code AS code
           FROM starter_admin_user_roles ur
           JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
           JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
          WHERE ur.user_id = ?`,
      )
      .bind(userId)
      .all<{ code: string }>()
    rbacPerms = results.map(r => r.code)
  } catch (error) {
    if (!isMissingTable(error)) throw error
  }
  const permissions = isRootOwner ? [...new Set(['*', ...rbacPerms])] : rbacPerms
  return { permissions, isRootOwner, ownerHash }
}

// ── 1. Overview & 7-Dimension Funnel & Ops Health ────────────────────────────

export async function getAdminOverview(
  db: AdminDatabase | null,
  env: BillingEnv & Record<string, unknown>,
  environment: Mode | null,
  days: 7 | 14 | 30,
  fetchImpl: typeof fetch,
  nowEpoch = Math.floor(Date.now() / 1000),
) {
  const sinceSec = nowEpoch - days * 86400
  const prevSinceSec = sinceSec - days * 86400

  const a7sReport = await readReport(env, days, fetchImpl, new Date(nowEpoch * 1000)).catch(() => ({
    status: 'unavailable' as const,
  }))

  if (!db || !environment) {
    return {
      days,
      hasCommerceDb: false,
      a7s: a7sReport,
      kpis: {
        totalUsers: 0,
        newUsers: 0,
        prevNewUsers: 0,
        activePaidSubscriptions: 0,
        revenueByCurrency: [] as Array<{ currency: string; currentMinor: number; previousMinor: number; paidOrders: number }>,
        pendingReviews: 0,
        openTickets: 0,
      },
      series: [] as Array<{ date: string; signups: number; revenueMinor: number; paidOrders: number }>,
      nextSteps: [
        {
          id: 'connect_db',
          priority: 'medium' as const,
          title: 'Commerce database not bound',
          description: 'Install or bind COMMERCE_DB to unlock user directory, revenue KPIs, and full-funnel drilldowns.',
          href: '/admin/settings',
        },
      ],
    }
  }

  const [
    usersTotalRow,
    newUsersRow,
    prevNewUsersRow,
    activeSubsRow,
    revenueCurrentRes,
    revenuePrevRes,
    signupSeriesRes,
    revenueSeriesRes,
    refundReviewsRow,
    exceptionReviewsRow,
    openTicketsRow,
  ] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS cnt FROM starter_users').bind().first<{ cnt: number }>(),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM starter_user_attributions WHERE created_at >= ?')
      .bind(sinceSec)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM starter_user_attributions WHERE created_at >= ? AND created_at < ?')
      .bind(prevSinceSec, sinceSec)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
    // Strictly exclude direct-grant / redeem providers from paid subscriptions.
    db
      .prepare(
        `SELECT COUNT(DISTINCT o.id) AS cnt
           FROM starter_orders o
          WHERE o.environment = ?
            AND o.kind = 'subscription'
            AND o.provider NOT IN ('admin', 'redeem', 'bonus')
            AND COALESCE(o.subscription_status, 'active') IN ('active', 'trialing', 'canceling')
            AND EXISTS (
              SELECT 1 FROM starter_active_service_windows w
               WHERE w.order_id = o.id AND w.status = 'active' AND w.expires_at > ?
            )`,
      )
      .bind(environment, nowEpoch)
      .first<{ cnt: number }>(),
    // Strictly exclude provider IN ('admin', 'redeem', 'bonus') from net paid revenue.
    db
      .prepare(
        `SELECT c.currency,
                COALESCE(SUM(c.minor_amount), 0) AS totalMinor,
                COUNT(DISTINCT c.id) AS paidCount
           FROM starter_charges c
           JOIN starter_orders o ON o.id = c.order_id
          WHERE c.environment = ?
            AND c.refunded = 0
            AND c.minor_amount > 0
            AND c.provider NOT IN ('admin', 'redeem', 'bonus')
            AND o.provider NOT IN ('admin', 'redeem', 'bonus')
            AND COALESCE(c.period_start, o.created) >= ?
          GROUP BY c.currency
          ORDER BY totalMinor DESC`,
      )
      .bind(environment, sinceSec)
      .all<{ currency: string; totalMinor: number; paidCount: number }>(),
    db
      .prepare(
        `SELECT c.currency, COALESCE(SUM(c.minor_amount), 0) AS totalMinor
           FROM starter_charges c
           JOIN starter_orders o ON o.id = c.order_id
          WHERE c.environment = ?
            AND c.refunded = 0
            AND c.minor_amount > 0
            AND c.provider NOT IN ('admin', 'redeem', 'bonus')
            AND o.provider NOT IN ('admin', 'redeem', 'bonus')
            AND COALESCE(c.period_start, o.created) >= ?
            AND COALESCE(c.period_start, o.created) < ?
          GROUP BY c.currency`,
      )
      .bind(environment, prevSinceSec, sinceSec)
      .all<{ currency: string; totalMinor: number }>(),
    db
      .prepare(
        `SELECT date(created_at, 'unixepoch') AS day, COUNT(*) AS cnt
           FROM starter_user_attributions
          WHERE created_at >= ?
          GROUP BY day ORDER BY day ASC`,
      )
      .bind(sinceSec)
      .all<{ day: string; cnt: number }>()
      .catch(() => ({ results: [] as Array<{ day: string; cnt: number }> })),
    db
      .prepare(
        `SELECT date(COALESCE(c.period_start, o.created), 'unixepoch') AS day,
                COALESCE(SUM(c.minor_amount), 0) AS revenueMinor,
                COUNT(DISTINCT c.id) AS paidOrders
           FROM starter_charges c
           JOIN starter_orders o ON o.id = c.order_id
          WHERE c.environment = ?
            AND c.refunded = 0
            AND c.minor_amount > 0
            AND c.provider NOT IN ('admin', 'redeem', 'bonus')
            AND o.provider NOT IN ('admin', 'redeem', 'bonus')
            AND COALESCE(c.period_start, o.created) >= ?
          GROUP BY day ORDER BY day ASC`,
      )
      .bind(environment, sinceSec)
      .all<{ day: string; revenueMinor: number; paidOrders: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
           FROM starter_refunds r
           LEFT JOIN starter_review_resolutions rr
             ON rr.kind = 'refund' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.refund_ref
          WHERE r.environment = ? AND r.status = 'review' AND rr.resolved_at IS NULL`,
      )
      .bind(environment)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
           FROM starter_billing_reviews r
           LEFT JOIN starter_review_resolutions rr
             ON rr.kind = 'exception' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.event_ref
          WHERE r.environment = ? AND rr.resolved_at IS NULL`,
      )
      .bind(environment)
      .first<{ cnt: number }>(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM starter_support_tickets WHERE status IN ('open', 'pending')")
      .bind()
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
  ])

  const prevMap = new Map(revenuePrevRes.results.map(r => [r.currency, Number(r.totalMinor ?? 0)]))
  const currencies = new Set([
    ...revenueCurrentRes.results.map(r => r.currency),
    ...revenuePrevRes.results.map(r => r.currency),
  ])
  const revenueByCurrency = [...currencies].map(currency => {
    const cur = revenueCurrentRes.results.find(r => r.currency === currency)
    return {
      currency,
      currentMinor: Number(cur?.totalMinor ?? 0),
      previousMinor: prevMap.get(currency) ?? 0,
      paidOrders: Number(cur?.paidCount ?? 0),
    }
  })

  const signupMap = new Map(signupSeriesRes.results.map(r => [r.day, Number(r.cnt ?? 0)]))
  const revMap = new Map(
    revenueSeriesRes.results.map(r => [
      r.day,
      { revenueMinor: Number(r.revenueMinor ?? 0), paidOrders: Number(r.paidOrders ?? 0) },
    ]),
  )

  const series: Array<{ date: string; signups: number; revenueMinor: number; paidOrders: number }> = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const dayStr = new Date((nowEpoch - i * 86400) * 1000).toISOString().slice(0, 10)
    const rev = revMap.get(dayStr)
    series.push({
      date: dayStr,
      signups: signupMap.get(dayStr) ?? 0,
      revenueMinor: rev?.revenueMinor ?? 0,
      paidOrders: rev?.paidOrders ?? 0,
    })
  }

  const pendingReviews = Number(refundReviewsRow?.cnt ?? 0) + Number(exceptionReviewsRow?.cnt ?? 0)
  const openTickets = Number(openTicketsRow?.cnt ?? 0)

  const nextSteps: Array<{ id: string; priority: 'high' | 'medium' | 'low'; title: string; description: string; href: string }> = []
  if (pendingReviews > 0) {
    nextSteps.push({
      id: 'pending_reviews',
      priority: 'high',
      title: `${pendingReviews} billing review(s) need attention`,
      description: 'Inspect refund disputes or subscription period conflicts and record an explicit resolution.',
      href: '/admin/reviews',
    })
  }
  if (openTickets > 0) {
    nextSteps.push({
      id: 'open_tickets',
      priority: 'medium',
      title: `${openTickets} open support ticket(s)`,
      description: 'Respond to customer inquiries directly from the inbox with localized email notifications.',
      href: '/admin/tickets',
    })
  }
  if (a7sReport.status === 'setup') {
    nextSteps.push({
      id: 'setup_a7s',
      priority: 'low',
      title: 'Connect A7s Analytics',
      description: 'Configure A7S_SITE_ID and A7S_STATS_API_KEY in Settings to unlock full visitor-to-revenue attribution.',
      href: '/admin/settings?group=analytics',
    })
  }

  return {
    days,
    hasCommerceDb: true,
    a7s: a7sReport,
    kpis: {
      totalUsers: Number(usersTotalRow?.cnt ?? 0),
      newUsers: Number(newUsersRow?.cnt ?? 0),
      prevNewUsers: Number(prevNewUsersRow?.cnt ?? 0),
      activePaidSubscriptions: Number(activeSubsRow?.cnt ?? 0),
      revenueByCurrency,
      pendingReviews,
      openTickets,
    },
    series,
    nextSteps,
  }
}

export async function getAdminFunnel(
  db: AdminDatabase,
  env: BillingEnv & Record<string, unknown>,
  environment: Mode,
  input: {
    days?: number
    utm_source?: string
    utm_medium?: string
    utm_campaign?: string
    utm_term?: string
    utm_content?: string
    country?: string
    locale?: string
    groupBy?: FunnelDimension
  },
  fetchImpl: typeof fetch,
  nowEpoch = Math.floor(Date.now() / 1000),
) {
  const days = input.days === 7 || input.days === 14 || input.days === 30 ? input.days : 30
  const sinceSec = nowEpoch - days * 86400
  const groupBy: FunnelDimension =
    input.groupBy && (FUNNEL_DIMENSIONS as readonly string[]).includes(input.groupBy)
      ? input.groupBy
      : 'utm_source'
  const groupCol = FUNNEL_COL_MAP[groupBy]

  // Distinguish omitted filter (undefined -> unfiltered) vs explicit empty string ('' -> blank/direct bucket).
  const attrClauses: string[] = ['a.created_at >= ?']
  const attrParams: (string | number | null)[] = [sinceSec]
  const activeFilters: Partial<Record<FunnelDimension, string>> = {}
  for (const dim of FUNNEL_DIMENSIONS) {
    const val = input[dim]
    if (val !== undefined) {
      activeFilters[dim] = val
      const col = FUNNEL_COL_MAP[dim]
      if (val === '') {
        attrClauses.push(`COALESCE(${col}, '') = ''`)
      } else {
        attrClauses.push(`${col} = ?`)
        attrParams.push(val)
      }
    }
  }
  const attrWhere = attrClauses.join(' AND ')

  const [a7sReport, signupsRow, checkoutsRow, paidRow, activeRow, breakdownRes, ...facetResults] = await Promise.all([
    Object.keys(activeFilters).length === 0
      ? readReport(env, days, fetchImpl, new Date(nowEpoch * 1000)).catch(() => ({ status: 'unavailable' as const }))
      : Promise.resolve({ status: 'filtered' as const }),
    db
      .prepare(`SELECT COUNT(DISTINCT a.user_id) AS cnt FROM starter_user_attributions a WHERE ${attrWhere}`)
      .bind(...attrParams)
      .first<{ cnt: number }>(),
    // Step 4: initiated real checkout (strictly excluding admin/redeem providers).
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.user_id) AS cnt
           FROM starter_user_attributions a
           JOIN starter_orders o ON o.buyer_id = a.user_id
          WHERE ${attrWhere}
            AND o.environment = ?
            AND o.provider NOT IN ('admin', 'redeem', 'bonus')`,
      )
      .bind(...attrParams, environment)
      .first<{ cnt: number }>(),
    // Step 5: completed first real payment (cohort semantic: excluding admin/redeem; paid conversion still counts once settled).
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.user_id) AS cnt
           FROM starter_user_attributions a
           JOIN starter_orders o ON o.buyer_id = a.user_id
           JOIN starter_charges c ON c.order_id = o.id
          WHERE ${attrWhere}
            AND o.environment = ?
            AND o.provider NOT IN ('admin', 'redeem', 'bonus')
            AND c.provider NOT IN ('admin', 'redeem', 'bonus')
            AND c.minor_amount > 0`,
      )
      .bind(...attrParams, environment)
      .first<{ cnt: number }>(),
    // Step 3: activated users (at least one product task or tracked business event).
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.user_id) AS cnt
           FROM starter_user_attributions a
          WHERE ${attrWhere}
            AND (
              EXISTS (SELECT 1 FROM starter_tasks t WHERE t.actor = a.user_id AND t.task_kind <> 'admin_adjust')
              OR EXISTS (SELECT 1 FROM starter_user_events e WHERE e.user_id = a.user_id)
            )`,
      )
      .bind(...attrParams)
      .first<{ cnt: number }>(),
    // Dimension drilldown breakdown table for interactive one-click filtering.
    db
      .prepare(
        `SELECT COALESCE(${groupCol}, '') AS value,
                COUNT(DISTINCT a.user_id) AS signups,
                COUNT(DISTINCT CASE
                  WHEN EXISTS (SELECT 1 FROM starter_tasks t WHERE t.actor = a.user_id AND t.task_kind <> 'admin_adjust')
                    OR EXISTS (SELECT 1 FROM starter_user_events e WHERE e.user_id = a.user_id)
                  THEN a.user_id END) AS activated,
                COUNT(DISTINCT CASE
                  WHEN EXISTS (
                    SELECT 1 FROM starter_orders o
                     WHERE o.buyer_id = a.user_id AND o.environment = ? AND o.provider NOT IN ('admin', 'redeem', 'bonus')
                  )
                  THEN a.user_id END) AS checkouts,
                COUNT(DISTINCT CASE
                  WHEN EXISTS (
                    SELECT 1 FROM starter_orders o
                    JOIN starter_charges c ON c.order_id = o.id
                     WHERE o.buyer_id = a.user_id
                       AND o.environment = ?
                       AND o.provider NOT IN ('admin', 'redeem', 'bonus')
                       AND c.provider NOT IN ('admin', 'redeem', 'bonus')
                       AND c.minor_amount > 0
                  )
                  THEN a.user_id END) AS paid
           FROM starter_user_attributions a
          WHERE ${attrWhere}
          GROUP BY COALESCE(${groupCol}, '')
          ORDER BY paid DESC, signups DESC, value ASC
          LIMIT 15`,
      )
      .bind(environment, environment, ...attrParams)
      .all<{ value: string; signups: number; activated: number; checkouts: number; paid: number }>()
      .catch(() => ({ results: [] as Array<{ value: string; signups: number; activated: number; checkouts: number; paid: number }> })),
    // Unfiltered full facet dropdown sets for all 7 dimensions.
    ...FUNNEL_DIMENSIONS.map(dim =>
      db
        .prepare(
          `SELECT COALESCE(${FUNNEL_COL_MAP[dim]}, '') AS value, COUNT(*) AS count
             FROM starter_user_attributions a
            WHERE a.created_at >= ?
            GROUP BY COALESCE(${FUNNEL_COL_MAP[dim]}, '')
            ORDER BY count DESC, value ASC
            LIMIT 50`,
        )
        .bind(sinceSec)
        .all<{ value: string; count: number }>(),
    ),
  ])

  const visitors =
    a7sReport && 'status' in a7sReport && a7sReport.status === 'ok' && 'current' in a7sReport
      ? a7sReport.current.visitors
      : null

  const facets: Record<FunnelDimension, Array<{ value: string; count: number }>> = {
    utm_source: [],
    utm_medium: [],
    utm_campaign: [],
    utm_term: [],
    utm_content: [],
    country: [],
    locale: [],
  }
  FUNNEL_DIMENSIONS.forEach((dim, idx) => {
    facets[dim] = (facetResults[idx]?.results ?? []).map(r => ({
      value: r.value,
      count: Number(r.count ?? 0),
    }))
  })

  const signups = Number(signupsRow?.cnt ?? 0)
  const checkouts = Number(checkoutsRow?.cnt ?? 0)
  const paidUsers = Number(paidRow?.cnt ?? 0)
  const activeUsers = Number(activeRow?.cnt ?? 0)

  const rate = (num: number, den: number | null) =>
    den && den > 0 ? Math.round((num / den) * 10000) / 100 : null

  const breakdown = (breakdownRes.results ?? []).map(row => {
    const s = Number(row.signups ?? 0)
    const a = Number(row.activated ?? 0)
    const ch = Number(row.checkouts ?? 0)
    const p = Number(row.paid ?? 0)
    return {
      value: row.value,
      signups: s,
      activated: a,
      checkouts: ch,
      paid: p,
      signupToPaidPct: s > 0 ? Math.round((p / s) * 10000) / 100 : 0,
    }
  })

  return {
    days,
    groupBy,
    filters: activeFilters,
    steps: [
      { key: 'visitors', label: 'Human Visitors (A7s)', count: visitors, conversionFromPrevPct: null },
      { key: 'signups', label: 'Registered Users', count: signups, conversionFromPrevPct: rate(signups, visitors) },
      { key: 'active', label: 'Activated Users', count: activeUsers, conversionFromPrevPct: rate(activeUsers, signups) },
      { key: 'checkouts', label: 'Checkout Initiated', count: checkouts, conversionFromPrevPct: rate(checkouts, signups) },
      { key: 'paid', label: 'First Paid Order', count: paidUsers, conversionFromPrevPct: rate(paidUsers, checkouts) },
    ],
    breakdown,
    facets,
  }
}

function parseIsoDayUtc(value: string, field: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AdminOperationError('invalid_window', `Field "${field}" must use YYYY-MM-DD format.`, 400)
  }
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new AdminOperationError('invalid_window', `Field "${field}" is not a valid calendar date.`, 400)
  }
  return Math.floor(ms / 1000)
}

function resolveOpsHealthWindow(
  nowEpoch: number,
  windowInput?: { readonly from?: string; readonly to?: string },
): { readonly from: string; readonly to: string; readonly startEpoch: number; readonly endEpoch: number } {
  if (windowInput?.from || windowInput?.to) {
    if (!windowInput.from || !windowInput.to) {
      throw new AdminOperationError('invalid_window', 'Provide both "from" and "to" YYYY-MM-DD dates.', 400)
    }
    const startEpoch = parseIsoDayUtc(windowInput.from, 'from')
    const endDayStart = parseIsoDayUtc(windowInput.to, 'to')
    const days = Math.floor((endDayStart - startEpoch) / 86400) + 1
    if (days < 1 || days > 31) {
      throw new AdminOperationError('invalid_window', 'Health window must span 1 to 31 days.', 400)
    }
    return {
      from: windowInput.from,
      to: windowInput.to,
      startEpoch,
      endEpoch: endDayStart + 86400,
    }
  }
  const startEpoch = nowEpoch - 86400
  return {
    from: new Date(startEpoch * 1000).toISOString().slice(0, 10),
    to: new Date(nowEpoch * 1000).toISOString().slice(0, 10),
    startEpoch,
    endEpoch: nowEpoch + 1,
  }
}

export async function getOpsHealthSummary(
  db: AdminDatabase | null,
  mediaDb: AdminDatabase | null,
  environment: Mode | null,
  nowEpoch = Math.floor(Date.now() / 1000),
  windowInput?: { readonly from?: string; readonly to?: string },
  waitlistDb?: AdminDatabase | null,
) {
  const window = resolveOpsHealthWindow(nowEpoch, windowInput)
  const dayAgo = nowEpoch - 86400

  let openRefundReviews = 0
  let openExceptionReviews = 0
  let activePeriodConflicts = 0
  let refundsLast24h = 0
  let paidOrdersLast24h = 0
  let signupsLast24h = 0
  let openTickets = 0
  let windowOrdersTotal = 0
  let windowOrdersPaid = 0
  let windowOrdersFailed = 0
  let windowRefunded = 0

  if (db && environment) {
    const [rr, er, pc, ref24, paid24, sign24, tickets, orderStats, refWindow] = await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM starter_refunds r
           LEFT JOIN starter_review_resolutions rr
             ON rr.kind = 'refund' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.refund_ref
           WHERE r.environment = ? AND r.status = 'review' AND rr.resolved_at IS NULL`,
        )
        .bind(environment)
        .first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM starter_billing_reviews r
           LEFT JOIN starter_review_resolutions rr
             ON rr.kind = 'exception' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.event_ref
           WHERE r.environment = ? AND rr.resolved_at IS NULL`,
        )
        .bind(environment)
        .first<{ cnt: number }>(),
      Promise.resolve()
        .then(() =>
          db
            .prepare(
              `SELECT COUNT(*) AS cnt
                 FROM starter_subscription_periods p
                 JOIN starter_orders o ON o.id = p.order_id
                 LEFT JOIN starter_review_resolutions rr
                   ON rr.kind = 'exception'
                  AND rr.provider = o.provider
                  AND rr.environment = o.environment
                  AND rr.ref = p.conflict_event_ref
                WHERE o.environment = ?
                  AND p.conflict_event_ref IS NOT NULL
                  AND rr.resolved_at IS NULL`,
            )
            .bind(environment)
            .first<{ cnt: number }>(),
        )
        .catch(() => ({ cnt: 0 })),
      db
        .prepare('SELECT COUNT(*) AS cnt FROM starter_refunds WHERE environment = ? AND created >= ?')
        .bind(environment, dayAgo)
        .first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM starter_orders
            WHERE environment = ? AND status = 'paid' AND provider NOT IN ('admin', 'redeem', 'bonus') AND created >= ?`,
        )
        .bind(environment, dayAgo)
        .first<{ cnt: number }>(),
      db
        .prepare('SELECT COUNT(*) AS cnt FROM starter_user_attributions WHERE created_at >= ?')
        .bind(dayAgo)
        .first<{ cnt: number }>()
        .catch(() => ({ cnt: 0 })),
      db
        .prepare("SELECT COUNT(*) AS cnt FROM starter_support_tickets WHERE status IN ('open', 'pending')")
        .bind()
        .first<{ cnt: number }>()
        .catch(() => ({ cnt: 0 })),
      db
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid,
                  SUM(CASE WHEN status IN ('failed', 'canceled', 'expired') THEN 1 ELSE 0 END) AS failed
             FROM starter_orders
            WHERE environment = ?
              AND provider NOT IN ('admin', 'redeem', 'bonus')
              AND created >= ?
              AND created < ?`,
        )
        .bind(environment, window.startEpoch, window.endEpoch)
        .first<{ total: number; paid: number | null; failed: number | null }>(),
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
             FROM starter_refunds
            WHERE environment = ? AND created >= ? AND created < ?`,
        )
        .bind(environment, window.startEpoch, window.endEpoch)
        .first<{ cnt: number }>(),
    ])
    openRefundReviews = Number(rr?.cnt ?? 0)
    openExceptionReviews = Number(er?.cnt ?? 0)
    activePeriodConflicts = Number(pc?.cnt ?? 0)
    refundsLast24h = Number(ref24?.cnt ?? 0)
    paidOrdersLast24h = Number(paid24?.cnt ?? 0)
    signupsLast24h = Number(sign24?.cnt ?? 0)
    openTickets = Number(tickets?.cnt ?? 0)
    windowOrdersTotal = Number(orderStats?.total ?? 0)
    windowOrdersPaid = Number(orderStats?.paid ?? 0)
    windowOrdersFailed = Number(orderStats?.failed ?? 0)
    windowRefunded = Number(refWindow?.cnt ?? 0)
  }

  let failedMediaJobs = 0
  let mediaSummary: {
    readonly totalJobs: number
    readonly succeededJobs: number
    readonly failedJobs: number
    readonly needsReviewJobs: number
    readonly failureRate: number | null
  } | null = null

  const jDb = mediaDb ?? db
  if (jDb) {
    try {
      const [backlogRow, windowRow] = await Promise.all([
        jDb
          .prepare("SELECT COUNT(*) AS cnt FROM starter_media_jobs WHERE status IN ('failed', 'needs_review')")
          .bind()
          .first<{ cnt: number }>(),
        jDb
          .prepare(
            `SELECT COUNT(*) AS totalJobs,
                    SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeededJobs,
                    SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedJobs,
                    SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END) AS needsReviewJobs
               FROM starter_media_jobs
              WHERE created_at >= ? AND created_at < ?`,
          )
          .bind(window.startEpoch * 1000, window.endEpoch * 1000)
          .first<{
            totalJobs: number
            succeededJobs: number | null
            failedJobs: number | null
            needsReviewJobs: number | null
          }>(),
      ])
      failedMediaJobs = Number(backlogRow?.cnt ?? 0)
      const totalJobs = Number(windowRow?.totalJobs ?? 0)
      const succeededJobs = Number(windowRow?.succeededJobs ?? 0)
      const failedJobs = Number(windowRow?.failedJobs ?? 0)
      const needsReviewJobs = Number(windowRow?.needsReviewJobs ?? 0)
      const problematic = failedJobs + needsReviewJobs
      mediaSummary = {
        totalJobs,
        succeededJobs,
        failedJobs,
        needsReviewJobs,
        failureRate: totalJobs > 0 ? Math.round((problematic / totalJobs) * 10000) / 10000 : null,
      }
    } catch {
      mediaSummary = null
    }
  }

  let waitlistSummary: { readonly newSubscribers: number } | null = null
  const wDb = waitlistDb ?? db
  if (wDb) {
    try {
      const wRow = await wDb
        .prepare('SELECT COUNT(*) AS cnt FROM starter_marketing_waitlist WHERE created_at >= ? AND created_at < ?')
        .bind(window.startEpoch, window.endEpoch)
        .first<{ cnt: number }>()
      waitlistSummary = { newSubscribers: Number(wRow?.cnt ?? 0) }
    } catch {
      waitlistSummary = null
    }
  }

  const paidRate =
    windowOrdersTotal > 0 ? Math.round((windowOrdersPaid / windowOrdersTotal) * 10000) / 10000 : null
  const failureRate =
    windowOrdersTotal > 0 ? Math.round((windowOrdersFailed / windowOrdersTotal) * 10000) / 10000 : null

  return {
    environment,
    databaseBound: Boolean(db),
    pendingReviews: openRefundReviews + openExceptionReviews,
    openTickets,
    failedMediaJobs,
    refundsLast24h,
    paidOrdersLast24h,
    signupsLast24h,
    window: { from: window.from, to: window.to },
    orders: {
      total: windowOrdersTotal,
      paid: windowOrdersPaid,
      failed: windowOrdersFailed,
      refunded: windowRefunded,
      paidRate,
      failureRate,
    },
    reviews: {
      openRefundReviews,
      openExceptionReviews,
      activePeriodConflicts,
    },
    media: mediaSummary,
    waitlist: waitlistSummary,
  }
}

// ── 2. Users Directory (Zero N+1 Single GROUP BY) & 360° Detail ──────────────

/**
 * Escapes SQL LIKE wildcard metacharacters (\, %, _) in user-supplied search terms.
 * Pair every pattern built from this helper with `ESCAPE '\'` in SQL.
 */
export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, char => '\\' + char)
}

function likeSearchPattern(raw: string, maxChars = 120): string {
  return `%${escapeSqlLike(raw.slice(0, maxChars))}%`
}

export async function listAdminUsers(
  db: AdminDatabase,
  env: IdentityEnv,
  environment: Mode,
  input: {
    search?: string
    status?: 'all' | 'active' | 'banned' | 'deleted'
    role?: string
    utmSource?: string
    page?: number
    pageSize?: number
  },
) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20))
  const offset = (page - 1) * pageSize

  const conditions: string[] = []
  const params: (string | number | null)[] = []

  const search = input.search?.trim() ?? ''
  if (search) {
    if (search.includes('@')) {
      const fp = await emailFingerprint(env, search)
      if (fp) {
        conditions.push('u.login_hash = ?')
        params.push(fp)
      } else {
        return { items: [], total: 0, page, pageSize }
      }
    } else {
      const like = likeSearchPattern(search)
      conditions.push("(u.id LIKE ? ESCAPE '\\' OR a.id LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')")
      params.push(like, like, like)
    }
  }

  if (input.status === 'banned') {
    conditions.push('st.banned_at IS NOT NULL AND (st.banned_until IS NULL OR st.banned_until > unixepoch()) AND st.deleted_at IS NULL')
  } else if (input.status === 'deleted') {
    conditions.push("st.deleted_at IS NOT NULL OR u.login_hash LIKE 'deleted:%'")
  } else if (input.status === 'active') {
    conditions.push(
      "st.deleted_at IS NULL AND u.login_hash NOT LIKE 'deleted:%' AND (st.banned_at IS NULL OR (st.banned_until IS NOT NULL AND st.banned_until <= unixepoch()))",
    )
  }

  if (input.role?.trim()) {
    conditions.push(
      `EXISTS (
         SELECT 1 FROM starter_admin_user_roles ur
         JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
        WHERE ur.user_id = u.id AND r.code = ?
       )`,
    )
    params.push(input.role.trim())
  }

  if (input.utmSource !== undefined) {
    if (input.utmSource === '') {
      conditions.push("COALESCE(attr.utm_source, '') = ''")
    } else {
      conditions.push('attr.utm_source = ?')
      params.push(input.utmSource)
    }
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  const [countRow, rowsRes] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(DISTINCT u.id) AS total
           FROM starter_users u
           LEFT JOIN starter_accounts a ON a.personal_user = u.id
           LEFT JOIN starter_preferences p ON p.user_id = u.id
           LEFT JOIN starter_user_status st ON st.user_id = u.id
           LEFT JOIN starter_user_attributions attr ON attr.user_id = u.id
           ${where}`,
      )
      .bind(...params)
      .first<{ total: number }>(),
    // Single aggregated CTE query — strictly zero N+1 balance lookups.
    db
      .prepare(
        `WITH account_balances AS (
           SELECT b.account_id, COALESCE(SUM(b.available), 0) AS balance
             FROM starter_batch_balance b
             JOIN starter_charges c ON c.id = b.id
             JOIN starter_orders o ON o.id = c.order_id
            WHERE o.environment = ? AND ${AVAILABLE_CREDIT_BATCH_PREDICATES}
            GROUP BY b.account_id
         ),
         user_roles AS (
           SELECT ur.user_id, GROUP_CONCAT(r.code, ',') AS roles_csv
             FROM starter_admin_user_roles ur
             JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
            GROUP BY ur.user_id
         ),
         user_spend AS (
           SELECT o.buyer_id AS user_id,
                  COUNT(DISTINCT CASE WHEN c.refunded = 0 AND c.minor_amount > 0 AND c.provider NOT IN ('admin', 'redeem', 'bonus') THEN o.id END) AS paid_orders,
                  COALESCE(SUM(CASE WHEN c.refunded = 0 AND c.minor_amount > 0 AND c.provider NOT IN ('admin', 'redeem', 'bonus') THEN c.minor_amount ELSE 0 END), 0) AS paid_minor,
                  MAX(CASE WHEN c.refunded = 0 AND c.minor_amount > 0 AND c.provider NOT IN ('admin', 'redeem', 'bonus') THEN c.currency END) AS paid_currency
             FROM starter_orders o
             LEFT JOIN starter_charges c ON c.order_id = o.id
            WHERE o.environment = ?
            GROUP BY o.buyer_id
         )
         SELECT u.id AS userId,
                a.id AS accountId,
                p.display_name AS displayName,
                u.email_verified AS emailVerified,
                CASE WHEN u.login_hash LIKE 'google:%' THEN 'google'
                     WHEN u.login_hash LIKE 'deleted:%' THEN 'deleted'
                     ELSE 'email' END AS authKind,
                st.banned_at AS bannedAt,
                st.banned_until AS bannedUntil,
                st.ban_reason AS banReason,
                st.deleted_at AS deletedAt,
                COALESCE(ab.balance, 0) AS balance,
                COALESCE(us.paid_orders, 0) AS paidOrders,
                COALESCE(us.paid_minor, 0) AS paidMinor,
                COALESCE(us.paid_currency, 'USD') AS paidCurrency,
                ur.roles_csv AS rolesCsv,
                attr.utm_source AS utmSource,
                attr.country AS country,
                attr.locale AS locale,
                attr.created_at AS createdAt
           FROM starter_users u
           LEFT JOIN starter_accounts a ON a.personal_user = u.id
           LEFT JOIN starter_preferences p ON p.user_id = u.id
           LEFT JOIN starter_user_status st ON st.user_id = u.id
           LEFT JOIN starter_user_attributions attr ON attr.user_id = u.id
           LEFT JOIN account_balances ab ON ab.account_id = a.id
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN user_spend us ON us.user_id = u.id
           ${where}
          ORDER BY COALESCE(attr.created_at, 0) DESC, u.id DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(environment, environment, ...params, pageSize, offset)
      .all<{
        userId: string
        accountId: string | null
        displayName: string | null
        emailVerified: number
        authKind: string
        bannedAt: number | null
        bannedUntil: number | null
        banReason: string | null
        deletedAt: number | null
        balance: number
        paidOrders: number
        paidMinor: number
        paidCurrency: string
        rolesCsv: string | null
        utmSource: string | null
        country: string | null
        locale: string | null
        createdAt: number | null
      }>(),
  ])

  const nowSec = Math.floor(Date.now() / 1000)
  return {
    items: rowsRes.results.map(r => {
      const isDeleted = r.deletedAt !== null || r.authKind === 'deleted'
      const isBanned = !isDeleted && r.bannedAt !== null && (r.bannedUntil === null || r.bannedUntil > nowSec)
      return {
        userId: r.userId,
        accountId: r.accountId,
        displayName: r.displayName,
        emailVerified: r.emailVerified === 1,
        authKind: r.authKind,
        status: isDeleted ? ('deleted' as const) : isBanned ? ('banned' as const) : ('active' as const),
        bannedAt: r.bannedAt,
        bannedUntil: r.bannedUntil,
        banReason: r.banReason,
        balance: Number(r.balance ?? 0),
        paidOrders: Number(r.paidOrders ?? 0),
        paidMinor: Number(r.paidMinor ?? 0),
        paidCurrency: r.paidCurrency || 'USD',
        roles: r.rolesCsv ? r.rolesCsv.split(',').filter(Boolean) : [],
        attribution: {
          utmSource: r.utmSource,
          country: r.country,
          locale: r.locale,
        },
        createdAt: r.createdAt,
      }
    }),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export async function listUserSources(db: AdminDatabase) {
  const [utmRes, countryRes] = await Promise.all([
    db
      .prepare(
        `SELECT COALESCE(utm_source, '') AS value, COUNT(*) AS count
           FROM starter_user_attributions
          GROUP BY COALESCE(utm_source, '')
          ORDER BY count DESC LIMIT 50`,
      )
      .bind()
      .all<{ value: string; count: number }>()
      .catch(() => ({ results: [] as Array<{ value: string; count: number }> })),
    db
      .prepare(
        `SELECT COALESCE(country, '') AS value, COUNT(*) AS count
           FROM starter_user_attributions
          GROUP BY COALESCE(country, '')
          ORDER BY count DESC LIMIT 50`,
      )
      .bind()
      .all<{ value: string; count: number }>()
      .catch(() => ({ results: [] as Array<{ value: string; count: number }> })),
  ])
  return {
    utmSources: utmRes.results.map(r => ({ value: r.value, count: Number(r.count ?? 0) })),
    countries: countryRes.results.map(r => ({ value: r.value, count: Number(r.count ?? 0) })),
  }
}

export async function getAdminUserDetail(
  db: AdminDatabase,
  env: BillingEnv,
  environment: Mode,
  userId: string,
) {
  const user = await db
    .prepare(
      `SELECT u.id AS userId, u.email_verified AS emailVerified,
              CASE WHEN u.login_hash LIKE 'google:%' THEN 'google'
                   WHEN u.login_hash LIKE 'deleted:%' THEN 'deleted'
                   ELSE 'email' END AS authKind,
              p.display_name AS displayName,
              st.banned_at AS bannedAt, st.banned_until AS bannedUntil,
              st.ban_reason AS banReason, st.deleted_at AS deletedAt,
              (SELECT COUNT(*) FROM starter_sessions s WHERE s.user_id = u.id AND s.expires > unixepoch()) AS activeSessions,
              (SELECT 1 FROM starter_password_credentials pc WHERE pc.user_id = u.id) AS hasPassword
         FROM starter_users u
         LEFT JOIN starter_preferences p ON p.user_id = u.id
         LEFT JOIN starter_user_status st ON st.user_id = u.id
        WHERE u.id = ?`,
    )
    .bind(userId)
    .first<{
      userId: string
      emailVerified: number
      authKind: string
      displayName: string | null
      bannedAt: number | null
      bannedUntil: number | null
      banReason: string | null
      deletedAt: number | null
      activeSessions: number
      hasPassword: number | null
    }>()

  if (!user) {
    throw new AdminOperationError('user_not_found', 'User not found', 404)
  }

  const [accountsRes, rolesRes, attrRow, subsRes, ordersRes, ticketsCount] = await Promise.all([
    db
      .prepare(
        `SELECT a.id AS accountId, a.kind, m.role,
                COALESCE((
                  SELECT SUM(b.available)
                    FROM starter_batch_balance b
                    JOIN starter_charges c ON c.id = b.id
                    JOIN starter_orders o ON o.id = c.order_id
                   WHERE b.account_id = a.id AND o.environment = ? AND ${AVAILABLE_CREDIT_BATCH_PREDICATES}
                ), 0) AS balance
           FROM starter_members m
           JOIN starter_accounts a ON a.id = m.account_id
          WHERE m.user_id = ?
          ORDER BY a.kind ASC, a.id ASC`,
      )
      .bind(environment, userId)
      .all<{ accountId: string; kind: string; role: string; balance: number }>(),
    db
      .prepare(
        `SELECT r.id, r.code, r.name, ur.granted_by AS assignedBy, ur.granted_at AS assignedAt
           FROM starter_admin_user_roles ur
           JOIN starter_admin_roles r ON r.id = ur.role_id
          WHERE ur.user_id = ?
          ORDER BY r.is_system DESC, r.code ASC`,
      )
      .bind(userId)
      .all<{ id: string; code: string; name: string; assignedBy: string; assignedAt: number }>()
      .catch(() => ({ results: [] as Array<{ id: string; code: string; name: string; assignedBy: string; assignedAt: number }> })),
    db
      .prepare(
        `SELECT utm_source AS utmSource, utm_medium AS utmMedium, utm_campaign AS utmCampaign,
                utm_term AS utmTerm, utm_content AS utmContent, referrer, country, locale, created_at AS createdAt
           FROM starter_user_attributions WHERE user_id = ?`,
      )
      .bind(userId)
      .first<Record<string, unknown>>()
      .catch(() => null),
    db
      .prepare(
        `SELECT o.id, o.account_id AS accountId, o.sku, o.provider, o.status,
                o.subscription_ref AS subscriptionRef, o.subscription_status AS subscriptionStatus,
                MAX(w.expires_at) AS currentPeriodEnd, o.created
           FROM starter_orders o
           LEFT JOIN starter_active_service_windows w ON w.order_id = o.id AND w.status = 'active'
          WHERE o.environment = ? AND o.kind = 'subscription'
            AND o.account_id IN (SELECT account_id FROM starter_members WHERE user_id = ?)
          GROUP BY o.id
          ORDER BY o.created DESC LIMIT 20`,
      )
      .bind(environment, userId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, account_id AS accountId, sku, kind, provider, status,
                minor_amount AS minorAmount, currency, units, created
           FROM starter_orders
          WHERE environment = ? AND buyer_id = ?
          ORDER BY created DESC LIMIT 20`,
      )
      .bind(environment, userId)
      .all<Record<string, unknown>>(),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM starter_support_tickets WHERE user_id = ?')
      .bind(userId)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
  ])

  let catalogProducts: Array<{ sku: string; kind: string; units: number; currency: string; amount: number; interval?: string }> = []
  try {
    catalogProducts = catalog(env).products.map(p => ({
      sku: p.sku,
      kind: p.kind,
      units: p.units,
      currency: p.currency,
      amount: p.amount,
      interval: p.interval,
    }))
  } catch {
    catalogProducts = []
  }

  const [claimRow, aliasCountRow, rootOwnerInfo] = await Promise.all([
    db
      .prepare('SELECT benefit_code, units, order_id, charge_id, created_at FROM starter_benefit_claims WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
      .bind(userId)
      .first<{ benefit_code: string; units: number; order_id: string; charge_id: string; created_at: number }>()
      .catch(() => null),
    db
      .prepare('SELECT COUNT(*) AS aliasCount FROM starter_email_aliases WHERE user_id = ?')
      .bind(userId)
      .first<{ aliasCount: number }>()
      .catch(() => null),
    isConfiguredRootOwner(db, env as Record<string, unknown>, userId).catch(() => ({ isRootOwner: false, ownerHash: null })),
  ])

  const nowSec = Math.floor(Date.now() / 1000)
  const isDeleted = user.deletedAt !== null || user.authKind === 'deleted'
  const isBanned = !isDeleted && user.bannedAt !== null && (user.bannedUntil === null || user.bannedUntil > nowSec)

  return {
    user: {
      userId: user.userId,
      displayName: user.displayName,
      emailVerified: user.emailVerified === 1,
      authKind: user.authKind,
      hasPassword: user.hasPassword === 1,
      activeSessions: Number(user.activeSessions ?? 0),
      status: isDeleted ? ('deleted' as const) : isBanned ? ('banned' as const) : ('active' as const),
      bannedAt: user.bannedAt,
      bannedUntil: user.bannedUntil,
      banReason: user.banReason,
      deletedAt: user.deletedAt,
      isRootOwner: rootOwnerInfo.isRootOwner,
    },
    accounts: accountsRes.results.map(a => ({ ...a, balance: Number(a.balance ?? 0) })),
    roles: rolesRes.results,
    attribution: attrRow,
    subscriptions: subsRes.results,
    recentOrders: ordersRes.results,
    ticketCount: Number(ticketsCount?.cnt ?? 0),
    catalogProducts,
    antiAbuse: {
      aliasNormalizationEnabled: env.EMAIL_ALIAS_NORMALIZATION_ENABLED !== 'false',
      emailVerified: user.emailVerified === 1,
      aliasCount: Number(aliasCountRow?.aliasCount ?? 0),
    },
    welcomeBonus: {
      enabled: env.SIGNUP_BONUS_ENABLED === 'true',
      claimed: Boolean(claimRow),
      benefitCode: claimRow?.benefit_code ?? 'signup_bonus_v1',
      units: Number(claimRow?.units ?? 0),
      orderId: claimRow?.order_id ?? null,
      chargeId: claimRow?.charge_id ?? null,
      claimedAt: claimRow?.created_at ?? null,
    },
  }
}

// ── 3. Rescue Actions (Password Reset, Ban/Unban, Credit Adjust) ─────────────

export async function adminSetUserPassword(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { userId: string; newPassword: string; reason: string },
  env?: (IdentityEnv & Record<string, unknown>) | null,
) {
  if (principal.kind === 'admin_agent') {
    throw new AdminOperationError('human_only_operation', 'Password resets can only be performed by human administrators', 403)
  }
  const reason = cleanReason(input.reason)
  let validPassword: string
  try {
    validPassword = validatePasswordStrength(input.newPassword)
  } catch {
    throw new AdminOperationError(
      'weak_password',
      'Password must be 10..128 characters and include at least one letter and one digit',
      400,
    )
  }

  const target = await db
    .prepare('SELECT id, login_hash AS loginHash FROM starter_users WHERE id = ?')
    .bind(input.userId)
    .first<{ id: string; loginHash: string }>()
  if (!target) throw new AdminOperationError('user_not_found', 'User not found', 404)
  if (target.loginHash.startsWith('deleted:')) {
    throw new AdminOperationError('user_deleted', 'Cannot set password for a deleted user', 409)
  }
  if (target.loginHash.startsWith('google:') || target.loginHash.startsWith('merged:')) {
    throw new AdminOperationError(
      'password_identity_missing',
      'Account has no email login identity; bind and verify an email before setting a password.',
      409,
    )
  }

  // Enforce Root Owner isolation & permission ceiling:
  // - Configured A7S_OWNER_EMAIL root owner password may ONLY be reset by the env root owner themselves.
  // - Any other privileged target must remain within caller ceiling.
  const { permissions: targetPerms, isRootOwner } = await getTargetUserPermissions(db, target.id, env, target.loginHash)
  if (isRootOwner && !(principal.kind === 'human_owner' && principal.isEnvOwner)) {
    throw new AdminOperationError(
      'root_owner_protected',
      'Only the configured environment root owner can reset the root owner password.',
      403,
    )
  }
  if (targetPerms.length > 0) {
    assertWithinCeiling(principal, targetPerms)
  }

  const hashed = await hashPassword(validPassword)
  const ts = Math.floor(Date.now() / 1000)
  const auditId = crypto.randomUUID()

  await db.batch([
    db
      .prepare(
        `INSERT INTO starter_password_credentials(user_id, password_hash, salt, iterations, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           password_hash = excluded.password_hash,
           salt = excluded.salt,
           iterations = excluded.iterations,
           updated_at = excluded.updated_at`,
      )
      .bind(target.id, hashed.hash, hashed.salt, hashed.iterations, ts),
    // Immediately invalidate all browser sessions and agent keys on all devices.
    db.prepare('DELETE FROM starter_sessions WHERE user_id = ?').bind(target.id),
    db.prepare('DELETE FROM starter_agent_tokens WHERE user_id = ?').bind(target.id),
    db.prepare('DELETE FROM starter_password_resets WHERE user_id = ?').bind(target.id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'admin_password_set', 'user', ?, ?, ?)`,
      )
      .bind(auditId, principal.actorId, target.id, JSON.stringify({ reason, sessionsRevoked: true }), ts),
  ])

  return { ok: true, userId: target.id, sessionsRevoked: true, auditId }
}

export async function adminBanOrUnbanUser(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: {
    userId: string
    action: 'ban' | 'unban'
    reason: string
    expiresAt?: number | null
  },
  env?: (IdentityEnv & Record<string, unknown>) | null,
) {
  const reason = cleanReason(input.reason)
  const callerUserId = 'userId' in principal ? principal.userId : undefined
  if (input.action === 'ban' && callerUserId && callerUserId === input.userId) {
    throw new AdminOperationError('cannot_ban_self', 'Administrators cannot ban their own account', 400)
  }

  const target = await db
    .prepare('SELECT id, login_hash AS loginHash FROM starter_users WHERE id = ?')
    .bind(input.userId)
    .first<{ id: string; loginHash: string }>()
  if (!target) throw new AdminOperationError('user_not_found', 'User not found', 404)

  const { permissions: targetPerms, isRootOwner, ownerHash } = await getTargetUserPermissions(
    db,
    target.id,
    env,
    target.loginHash,
  )
  if (isRootOwner && input.action === 'ban') {
    throw new AdminOperationError(
      'root_owner_protected',
      'The configured environment root owner account cannot be banned.',
      409,
    )
  }
  if (targetPerms.length > 0) {
    assertWithinCeiling(principal, targetPerms)
  }

  const ts = Math.floor(Date.now() / 1000)
  let expiresAt: number | null = null
  if (input.action === 'ban') {
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= ts) {
        throw new AdminOperationError('invalid_expires_at', 'expiresAt must be a future Unix epoch timestamp', 400)
      }
      expiresAt = input.expiresAt
    }
    await assertLastOwnerInvariant(db, {
      excludeUserId: target.id,
      envOwnerLoginHash: ownerHash,
      targetUserLoginHash: target.loginHash,
    })
  }

  const auditId = crypto.randomUUID()
  try {
    if (input.action === 'ban') {
      await db.batch([
        db
          .prepare(
            `INSERT INTO starter_user_status(user_id, banned_at, banned_until, ban_reason)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET
               banned_at = excluded.banned_at,
               banned_until = excluded.banned_until,
               ban_reason = excluded.ban_reason`,
          )
          .bind(target.id, ts, expiresAt, reason),
        db.prepare('DELETE FROM starter_sessions WHERE user_id = ?').bind(target.id),
        db.prepare('DELETE FROM starter_agent_tokens WHERE user_id = ?').bind(target.id),
        db
          .prepare(
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             VALUES (?, ?, 'user_ban', 'user', ?, ?, ?)`,
          )
          .bind(auditId, principal.actorId, target.id, JSON.stringify({ reason, expiresAt }), ts),
      ])
    } else {
      await db.batch([
        db
          .prepare(
            `INSERT INTO starter_user_status(user_id, banned_at, banned_until, ban_reason)
             VALUES (?, NULL, NULL, NULL)
             ON CONFLICT(user_id) DO UPDATE SET banned_at = NULL, banned_until = NULL, ban_reason = NULL`,
          )
          .bind(target.id),
        db
          .prepare(
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             VALUES (?, ?, 'user_unban', 'user', ?, ?, ?)`,
          )
          .bind(auditId, principal.actorId, target.id, JSON.stringify({ reason }), ts),
      ])
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('last_owner_protected')) {
      throw new AdminOperationError(
        'last_owner_protected',
        'Cannot suspend the last active verified super_admin user.',
        409,
      )
    }
    throw error
  }

  return { ok: true, userId: target.id, status: input.action === 'ban' ? 'banned' : 'active', auditId }
}

export async function adminAdjustAccountCredits(
  db: AdminDatabase,
  environment: Mode,
  principal: AdminPrincipal,
  input: {
    accountId: string
    delta: number
    reason: string
    requestId?: string
    previewOnly?: boolean
  },
) {
  if (!Number.isSafeInteger(input.delta) || input.delta === 0 || Math.abs(input.delta) > 1_000_000) {
    throw new AdminOperationError('invalid_delta', 'delta must be a non-zero integer within ±1,000,000', 400)
  }
  const reason = cleanReason(input.reason)
  const requestId = input.requestId?.trim() || null
  if (requestId && !REQUEST_ID_RE.test(requestId)) {
    throw new AdminOperationError('invalid_request_id', 'requestId must match /^[A-Za-z0-9_-]{12,128}$/', 400)
  }

  const account = await db
    .prepare(
      `SELECT a.id, COALESCE(a.personal_user, (
         SELECT m.user_id FROM starter_members m WHERE m.account_id = a.id AND m.role = 'owner' LIMIT 1
       )) AS ownerUserId
         FROM starter_accounts a WHERE a.id = ?`,
    )
    .bind(input.accountId)
    .first<{ id: string; ownerUserId: string | null }>()
  if (!account?.ownerUserId) {
    throw new AdminOperationError('account_not_found', 'Account not found', 404)
  }

  if (input.previewOnly) {
    const curr = await db
      .prepare(AVAILABLE_BALANCE_SUBQUERY)
      .bind(account.id, environment)
      .first<{ units: number }>()
    const balanceBefore = Number(curr?.units ?? 0)
    const balanceAfter = balanceBefore + input.delta
    if (balanceAfter < 0) {
      throw new AdminOperationError('insufficient_credits', 'Deduction exceeds current available balance', 409)
    }
    return {
      ok: true,
      preview: true,
      accountId: account.id,
      delta: input.delta,
      balanceBefore,
      balanceAfter,
    }
  }

  const lookupExisting = async (reqId: string) => {
    const row = await db
      .prepare(
        `SELECT a.id AS adjustId, a.account_id AS accountId, a.delta, a.balance_before AS balanceBefore,
                a.balance_after AS balanceAfter, a.ref_id AS refId
           FROM starter_admin_credit_adjustments a
          WHERE a.request_id = ?`,
      )
      .bind(reqId)
      .first<{
        adjustId: string
        accountId: string
        delta: number
        balanceBefore: number
        balanceAfter: number
        refId: string
      }>()
    if (!row) return null
    if (row.accountId !== account.id || row.delta !== input.delta) {
      throw new AdminOperationError('idempotency_conflict', 'requestId was already used for a different adjustment', 409)
    }
    return {
      ok: true,
      adjustId: row.adjustId,
      accountId: row.accountId,
      delta: row.delta,
      balanceBefore: Number(row.balanceBefore),
      balanceAfter: Number(row.balanceAfter),
      requestId: reqId,
      deduplicated: true,
    }
  }

  if (requestId) {
    const replay = await lookupExisting(requestId)
    if (replay) return replay
  }

  const adjustId = crypto.randomUUID()
  const auditId = crypto.randomUUID()

  try {
    if (input.delta > 0) {
      const orderId = `admin-ord-${adjustId}`
      const chargeId = `admin-chg-${adjustId}`
      await db.batch([
        db
          .prepare(
            `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku,
               product_ref, kind, units, minor_amount, currency, status, created)
             VALUES (?, ?, ?, ?, 'admin', ?, 'admin-adjust', 'admin_adjust', 'pack', ?, 0, 'USD', 'paid', unixepoch())`,
          )
          .bind(orderId, account.id, account.ownerUserId, `admin-adjust-${adjustId}`, environment, input.delta),
        db
          .prepare(
            `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref,
               minor_amount, currency, units)
             VALUES (?, ?, 'admin', ?, ?, 'one', 0, 'USD', ?)`,
          )
          .bind(chargeId, orderId, environment, `admin-pay-${adjustId}`, input.delta),
        db
          .prepare('INSERT INTO starter_credit_batches(id, account_id, units, starts) VALUES (?, ?, ?, unixepoch())')
          .bind(chargeId, account.id, input.delta),
        db
          .prepare(
            `INSERT INTO starter_admin_credit_adjustments(id, account_id, action, delta, balance_before,
               balance_after, reason, actor, ref_id, created, request_id)
             SELECT ?, ?, 'admin_adjust', ?, MAX(0, curr.units - ?), curr.units, ?, ?, ?, unixepoch(), ?
               FROM (${AVAILABLE_BALANCE_SUBQUERY}) curr`,
          )
          .bind(
            adjustId,
            account.id,
            input.delta,
            input.delta,
            reason,
            principal.actorId,
            chargeId,
            requestId,
            account.id,
            environment,
          ),
        db
          .prepare(
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             SELECT ?, ?, 'admin_adjust', 'account', account_id,
                    json_object('delta', delta, 'balanceBefore', balance_before, 'balanceAfter', balance_after,
                      'reason', reason, 'refId', ref_id, 'requestId', request_id),
                    created
               FROM starter_admin_credit_adjustments WHERE id = ?`,
          )
          .bind(auditId, principal.actorId, adjustId),
      ])
    } else {
      const deduct = -input.delta
      const taskId = crypto.randomUUID()
      await db.batch([
        db
          .prepare(
            `INSERT INTO starter_tasks(id, account_id, actor, task_key, input_hash, units, state, created, task_kind)
             VALUES (?, ?, ?, ?, ?, ?, 'held', unixepoch(), 'admin_adjust')`,
          )
          .bind(taskId, account.id, account.ownerUserId, `admin-adjust-${adjustId}`, '0'.repeat(64), deduct),
        db
          .prepare("UPDATE starter_tasks SET state = 'spent', completed = unixepoch() WHERE id = ? AND state = 'held'")
          .bind(taskId),
        db
          .prepare(
            `INSERT INTO starter_admin_credit_adjustments(id, account_id, action, delta, balance_before,
               balance_after, reason, actor, ref_id, created, request_id)
             SELECT ?, ?, 'admin_adjust', ?, curr.units + ?, curr.units, ?, ?, ?, unixepoch(), ?
               FROM (${AVAILABLE_BALANCE_SUBQUERY}) curr`,
          )
          .bind(
            adjustId,
            account.id,
            input.delta,
            deduct,
            reason,
            principal.actorId,
            taskId,
            requestId,
            account.id,
            environment,
          ),
        db
          .prepare(
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             SELECT ?, ?, 'admin_adjust', 'account', account_id,
                    json_object('delta', delta, 'balanceBefore', balance_before, 'balanceAfter', balance_after,
                      'reason', reason, 'refId', ref_id, 'requestId', request_id),
                    created
               FROM starter_admin_credit_adjustments WHERE id = ?`,
          )
          .bind(auditId, principal.actorId, adjustId),
      ])
    }
  } catch (error) {
    if (requestId) {
      const replay = await lookupExisting(requestId)
      if (replay) return replay
    }
    if (error instanceof Error && error.message.includes('starter_insufficient_credits')) {
      throw new AdminOperationError('insufficient_credits', 'Deduction exceeds available credit balance', 409)
    }
    throw error
  }

  const snapshot = await db
    .prepare('SELECT balance_before AS balanceBefore, balance_after AS balanceAfter FROM starter_admin_credit_adjustments WHERE id = ?')
    .bind(adjustId)
    .first<{ balanceBefore: number; balanceAfter: number }>()

  return {
    ok: true,
    adjustId,
    auditId,
    accountId: account.id,
    delta: input.delta,
    balanceBefore: Number(snapshot?.balanceBefore ?? 0),
    balanceAfter: Number(snapshot?.balanceAfter ?? 0),
    ...(requestId ? { requestId } : {}),
  }
}

// ── 4. Orders, Subscriptions, Credit Ledger, Reviews, Audit ──────────────────

export async function listAdminOrders(
  db: AdminDatabase,
  environment: Mode,
  input: {
    search?: string
    provider?: string
    status?: string
    kind?: string
    includeInternal?: boolean
    page?: number
    pageSize?: number
  },
) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20))
  const offset = (page - 1) * pageSize

  const conditions = ['o.environment = ?']
  const params: (string | number | null)[] = [environment]
  if (!input.includeInternal) {
    conditions.push("o.provider <> 'admin'")
  }
  if (input.provider === 'paid') {
    conditions.push("o.provider NOT IN ('admin', 'redeem', 'bonus')")
  } else if (input.provider === 'internal') {
    conditions.push("o.provider IN ('admin', 'redeem', 'bonus')")
  } else if (input.provider) {
    conditions.push('o.provider = ?')
    params.push(input.provider)
  }
  if (input.status) {
    conditions.push('o.status = ?')
    params.push(input.status)
  }
  if (input.kind) {
    conditions.push('o.kind = ?')
    params.push(input.kind)
  }
  if (input.search?.trim()) {
    const like = likeSearchPattern(input.search.trim())
    conditions.push("(o.id LIKE ? ESCAPE '\\' OR o.account_id LIKE ? ESCAPE '\\' OR o.buyer_id LIKE ? ESCAPE '\\' OR o.sku LIKE ? ESCAPE '\\')")
    params.push(like, like, like, like)
  }

  const where = `WHERE ${conditions.join(' AND ')}`
  const [countRow, rowsRes] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS total FROM starter_orders o ${where}`).bind(...params).first<{ total: number }>(),
    db
      .prepare(
        `SELECT o.id, o.account_id AS accountId, o.buyer_id AS buyerId,
                p.display_name AS buyerName,
                o.provider, o.sku, o.kind, o.units, o.minor_amount AS minorAmount,
                o.currency, o.status, o.subscription_status AS subscriptionStatus,
                o.created,
                (SELECT c.id FROM starter_charges c WHERE c.order_id = o.id AND c.refunded = 0 AND c.minor_amount > 0 ORDER BY c.rowid DESC LIMIT 1) AS refundableChargeId,
                (SELECT rc.status FROM starter_order_refund_claims rc WHERE rc.order_id = o.id ORDER BY rc.updated_at DESC LIMIT 1) AS refundClaimStatus
           FROM starter_orders o
           LEFT JOIN starter_preferences p ON p.user_id = o.buyer_id
           ${where}
          ORDER BY o.created DESC, o.id DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<Record<string, unknown>>(),
  ])

  return {
    items: rowsRes.results,
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export async function getAdminOrderDetail(db: AdminDatabase, environment: Mode, orderId: string) {
  const order = await db
    .prepare('SELECT * FROM starter_orders WHERE id = ? AND environment = ?')
    .bind(orderId, environment)
    .first<Record<string, unknown>>()
  if (!order) throw new AdminOperationError('order_not_found', 'Order not found', 404)

  const [chargesRes, refundsRes, claimsRes] = await Promise.all([
    db
      .prepare(
        `SELECT c.id, c.payment_ref AS paymentRef, c.cycle_ref AS cycleRef,
                c.minor_amount AS minorAmount, c.currency, c.units, c.refunded,
                c.period_start AS periodStart, c.period_end AS periodEnd,
                COALESCE(b.spent, 0) AS spentUnits, COALESCE(b.available, 0) AS availableUnits
           FROM starter_charges c
           LEFT JOIN starter_batch_balance b ON b.id = c.id
          WHERE c.order_id = ?
          ORDER BY c.rowid DESC`,
      )
      .bind(orderId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT r.refund_ref AS refundRef, r.payment_ref AS paymentRef, r.amount,
                r.currency, r.status, r.full_confirmed AS fullConfirmed, r.created
           FROM starter_refunds r
          WHERE r.environment = ?
            AND r.payment_ref IN (SELECT payment_ref FROM starter_charges WHERE order_id = ?)
          ORDER BY r.created DESC`,
      )
      .bind(environment, orderId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT charge_id AS chargeId, status, idempotency_key AS idempotencyKey,
                refund_ref AS refundRef, actor, reason, error_code AS errorCode,
                created_at AS createdAt, updated_at AS updatedAt
           FROM starter_order_refund_claims WHERE order_id = ? ORDER BY updated_at DESC`,
      )
      .bind(orderId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
  ])

  return {
    order,
    charges: chargesRes.results,
    refunds: refundsRes.results,
    refundClaims: claimsRes.results,
  }
}

export async function listAdminSubscriptions(
  db: AdminDatabase,
  environment: Mode,
  input: { search?: string; status?: string; provider?: string; page?: number; pageSize?: number },
) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20))
  const offset = (page - 1) * pageSize

  const conditions = ["o.environment = ?", "o.kind = 'subscription'"]
  const params: (string | number | null)[] = [environment]
  if (input.status) {
    conditions.push("COALESCE(o.subscription_status, 'active') = ?")
    params.push(input.status)
  }
  if (input.provider === 'paid') {
    conditions.push("o.provider NOT IN ('admin', 'redeem', 'bonus')")
  } else if (input.provider === 'internal') {
    conditions.push("o.provider IN ('admin', 'redeem', 'bonus')")
  } else if (input.provider) {
    conditions.push('o.provider = ?')
    params.push(input.provider)
  }
  if (input.search?.trim()) {
    const like = likeSearchPattern(input.search.trim())
    conditions.push("(o.id LIKE ? ESCAPE '\\' OR o.account_id LIKE ? ESCAPE '\\' OR o.buyer_id LIKE ? ESCAPE '\\' OR o.sku LIKE ? ESCAPE '\\' OR o.subscription_ref LIKE ? ESCAPE '\\')")
    params.push(like, like, like, like, like)
  }
  const where = `WHERE ${conditions.join(' AND ')}`

  const [countRow, rowsRes] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS total FROM starter_orders o ${where}`).bind(...params).first<{ total: number }>(),
    db
      .prepare(
        `SELECT o.id, o.account_id AS accountId, o.buyer_id AS buyerId,
                p.display_name AS buyerName,
                o.provider, o.sku, o.units, o.minor_amount AS minorAmount, o.currency,
                o.subscription_ref AS subscriptionRef,
                COALESCE(o.subscription_status, 'active') AS subscriptionStatus,
                o.created,
                MIN(w.starts_at) AS currentPeriodStart,
                MAX(w.expires_at) AS currentPeriodEnd,
                (SELECT COUNT(*) FROM starter_subscription_periods sp WHERE sp.order_id = o.id AND sp.conflict_event_ref IS NOT NULL) AS periodConflicts
           FROM starter_orders o
           LEFT JOIN starter_preferences p ON p.user_id = o.buyer_id
           LEFT JOIN starter_active_service_windows w ON w.order_id = o.id AND w.status = 'active'
           ${where}
          GROUP BY o.id
          ORDER BY o.created DESC, o.id DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<Record<string, unknown>>(),
  ])

  return {
    items: rowsRes.results,
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export async function listAdminCreditLedger(
  db: AdminDatabase,
  environment: Mode,
  input: { accountId?: string; action?: string; page?: number; pageSize?: number },
) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25))
  const offset = (page - 1) * pageSize

  const conditions = ['o.environment = ?']
  const params: (string | number | null)[] = [environment]
  if (input.accountId?.trim()) {
    conditions.push('b.account_id = ?')
    params.push(input.accountId.trim())
  }
  if (input.action?.trim()) {
    conditions.push('l.action = ?')
    params.push(input.action.trim())
  }
  const where = `WHERE ${conditions.join(' AND ')}`

  const [countRow, rowsRes, adjustRes] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total
           FROM starter_credit_ledger l
           JOIN starter_credit_batches b ON b.id = l.batch_id
           JOIN starter_charges c ON c.id = b.id
           JOIN starter_orders o ON o.id = c.order_id
           ${where}`,
      )
      .bind(...params)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT (l.batch_id || ':' || l.task_id || ':' || l.action) AS id,
                l.batch_id AS batchId, b.account_id AS accountId, o.buyer_id AS userId,
                l.task_id AS taskId, l.action, l.units,
                CASE WHEN l.action IN ('spend', 'reclaim') OR (l.action = 'admin_adjust' AND l.task_id <> '')
                     THEN -l.units ELSE l.units END AS signedUnits,
                a.reason AS adjustReason,
                a.balance_before AS balanceBefore,
                a.balance_after AS balanceAfter,
                l.created, o.sku, o.provider
           FROM starter_credit_ledger l
           JOIN starter_credit_batches b ON b.id = l.batch_id
           JOIN starter_charges c ON c.id = b.id
           JOIN starter_orders o ON o.id = c.order_id
           LEFT JOIN starter_admin_credit_adjustments a
             ON a.ref_id = CASE WHEN l.task_id <> '' THEN l.task_id ELSE l.batch_id END
           ${where}
          ORDER BY l.created DESC, l.batch_id DESC, l.task_id DESC, l.action DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, account_id AS accountId, delta, balance_before AS balanceBefore,
                balance_after AS balanceAfter, reason, actor, ref_id AS refId, created
           FROM starter_admin_credit_adjustments
          ${input.accountId?.trim() ? 'WHERE account_id = ?' : ''}
          ORDER BY created DESC, id DESC LIMIT 20`,
      )
      .bind(...(input.accountId?.trim() ? [input.accountId.trim()] : []))
      .all<Record<string, unknown>>(),
  ])

  return {
    items: rowsRes.results,
    recentAdjustments: adjustRes.results,
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export async function listAdminReviews(
  db: AdminDatabase,
  environment: Mode,
  input: { status?: 'unresolved' | 'resolved' | 'all'; page?: number; pageSize?: number },
) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25))
  const offset = (page - 1) * pageSize
  const filter = input.status ?? 'unresolved'

  const unionSql = `
    SELECT o.buyer_id AS userId, o.account_id AS accountId, o.id AS orderId, r.created,
           r.provider, r.status, COALESCE(b.spent, 0) AS spent, NULL AS reason,
           r.amount, r.currency,
           c.minor_amount AS chargeMinorAmount,
           (SELECT COALESCE(SUM(COALESCE(r2.amount, 0)), 0)
              FROM starter_refunds r2
             WHERE r2.provider = r.provider AND r2.environment = r.environment AND r2.payment_ref = r.payment_ref) AS cumulativeRefundedAmount,
           COALESCE(b.available, 0) + COALESCE(b.held, 0) AS unspentCredits,
           COALESCE(c.refunded, 0) AS chargeRefunded,
           (SELECT SUM(l.units) FROM starter_credit_ledger l WHERE l.batch_id = b.id AND l.action = 'reclaim') AS reclaimed,
           'refund' AS reviewKind, r.refund_ref AS ref,
           rr.resolved_at AS resolvedAt, rr.resolved_by AS resolvedBy, rr.note AS resolutionNote
      FROM starter_refunds r
      LEFT JOIN starter_charges c
        ON c.provider = r.provider AND c.environment = r.environment AND c.payment_ref = r.payment_ref
      LEFT JOIN starter_orders o ON o.id = c.order_id
      LEFT JOIN starter_batch_balance b ON b.id = c.id
      LEFT JOIN starter_review_resolutions rr
        ON rr.kind = 'refund' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.refund_ref
     WHERE r.environment = ?
    UNION ALL
    SELECT o.buyer_id AS userId, o.account_id AS accountId, o.id AS orderId, r.created,
           r.provider, 'review' AS status, 0 AS spent, r.reason,
           json_extract(ped.details, '$.amount') AS amount,
           json_extract(ped.details, '$.currency') AS currency,
           NULL AS chargeMinorAmount,
           NULL AS cumulativeRefundedAmount,
           0 AS unspentCredits,
           0 AS chargeRefunded,
           NULL AS reclaimed,
           'exception' AS reviewKind, r.event_ref AS ref,
           CASE
             WHEN EXISTS (
               SELECT 1 FROM starter_subscription_periods p
                WHERE p.order_id = r.order_id AND p.conflict_event_ref = r.event_ref
             ) THEN NULL
             ELSE rr.resolved_at
           END AS resolvedAt,
           rr.resolved_by AS resolvedBy,
           CASE
             WHEN EXISTS (
               SELECT 1 FROM starter_subscription_periods p
                WHERE p.order_id = r.order_id AND p.conflict_event_ref = r.event_ref
             ) THEN NULL
             ELSE rr.note
           END AS resolutionNote
      FROM starter_billing_reviews r
      LEFT JOIN starter_orders o ON o.id = r.order_id
      LEFT JOIN starter_payment_event_details ped
        ON ped.provider = r.provider AND ped.environment = r.environment AND ped.event_ref = r.event_ref
      LEFT JOIN starter_review_resolutions rr
        ON rr.kind = 'exception' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.event_ref
     WHERE r.environment = ?
  `

  const where =
    filter === 'unresolved'
      ? 'WHERE resolvedAt IS NULL'
      : filter === 'resolved'
        ? 'WHERE resolvedAt IS NOT NULL'
        : ''

  const [countRow, rowsRes] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS total FROM (${unionSql}) ${where}`).bind(environment, environment).first<{ total: number }>(),
    db
      .prepare(`SELECT * FROM (${unionSql}) ${where} ORDER BY created DESC, ref DESC LIMIT ? OFFSET ?`)
      .bind(environment, environment, pageSize, offset)
      .all<Record<string, unknown>>(),
  ])

  // Attach CAS same-millisecond period conflict details for visual adjudication.
  const enriched = await Promise.all(
    rowsRes.results.map(async item => {
      if (item.reviewKind !== 'exception' || typeof item.provider !== 'string' || typeof item.ref !== 'string') {
        return item
      }
      const row = await db
        .prepare(
          `SELECT p.order_id, p.subscription_ref, p.cycle_ref, p.conflict_event_ref, p.conflict_details
             FROM starter_subscription_periods p
             JOIN starter_orders o ON o.id = p.order_id
            WHERE o.provider = ? AND o.environment = ? AND p.conflict_event_ref = ?
            LIMIT 1`,
        )
        .bind(item.provider, environment, item.ref)
        .first<{
          order_id: string
          subscription_ref: string
          cycle_ref: string
          conflict_event_ref: string
          conflict_details: string | null
        }>()
      if (!row) return item
      const cd = parsePeriodConflictDetails(row.conflict_details)
      if (!cd) return item
      const queuedEvents = extractQueuedPeriodEvents(cd)
      const displayNewer = deriveDisplayNewerCandidate(cd)
      return {
        ...item,
        periodConflict: {
          orderId: row.order_id,
          subscriptionRef: row.subscription_ref,
          cycleRef: row.cycle_ref,
          conflictEventRef: row.conflict_event_ref,
          observedAt: cd.observed_at,
          candidates: [
            { role: 'first', starts: cd.first_starts, expires: cd.first_expires, observedAt: cd.observed_at, eventRef: cd.first_event_ref },
            { role: 'second', starts: cd.second_starts, expires: cd.second_expires, observedAt: cd.observed_at, eventRef: cd.second_event_ref },
          ],
          newerCandidate: displayNewer
            ? {
                starts: displayNewer.starts,
                expires: displayNewer.expires,
                observedAt: displayNewer.observed_at,
                eventRef: displayNewer.event_ref,
              }
            : null,
          queuedEventsCount: queuedEvents.length,
        },
      }
    }),
  )

  // Attach dispute counts and nested dispute DTOs (purely additive fields on existing review items).
  const disputeCounts = { total: 0, open: 0, won: 0, lost: 0, warning: 0 }
  let disputesForPage: Record<string, unknown>[] = []
  try {
    const countsRows = await db
      .prepare(
        `SELECT status, stage, COUNT(*) AS cnt FROM starter_payment_disputes WHERE environment = ? GROUP BY status, stage`,
      )
      .bind(environment)
      .all<{ status: string; stage: string; cnt: number }>()
      .catch(() => ({ results: [] as Array<{ status: string; stage: string; cnt: number }> }))
    for (const r of countsRows.results) {
      disputeCounts.total += Number(r.cnt)
      if (r.status === 'open') disputeCounts.open += Number(r.cnt)
      else if (r.status === 'won') disputeCounts.won += Number(r.cnt)
      else if (r.status === 'lost') disputeCounts.lost += Number(r.cnt)
      if (r.stage === 'warning') disputeCounts.warning += Number(r.cnt)
    }

    const orderIds = [...new Set(enriched.map(item => item.orderId).filter((v): v is string => typeof v === 'string' && v.length > 0))].slice(0, 50)
    const refs = [...new Set(enriched.map(item => item.ref).filter((v): v is string => typeof v === 'string' && v.length > 0))].slice(0, 50)
    const clauses: string[] = []
    const params: (string | number)[] = [environment]
    if (orderIds.length) {
      clauses.push(`o.id IN (${orderIds.map(() => '?').join(', ')})`)
      params.push(...orderIds)
    }
    if (refs.length) {
      clauses.push(`(d.dispute_ref IN (${refs.map(() => '?').join(', ')}) OR d.source_event_ref IN (${refs.map(() => '?').join(', ')}))`)
      params.push(...refs, ...refs)
    }
    if (clauses.length) {
      const res = await db
        .prepare(
          `SELECT d.*, o.sku AS sku FROM starter_payment_disputes d
             LEFT JOIN starter_orders o ON o.id = d.order_id
            WHERE d.environment = ? AND (${clauses.join(' OR ')})`,
        )
        .bind(...params)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Record<string, unknown>[] }))
      disputesForPage = res.results
    }
  } catch {
    disputesForPage = []
  }

  const itemsWithDispute = enriched.map(item => {
    let matched: Record<string, unknown> | undefined
    if (disputesForPage.length) {
      const byRef = disputesForPage.find(d => d.dispute_ref === item.ref || d.source_event_ref === item.ref)
      if (byRef) matched = byRef
      else if (item.orderId) {
        const sameOrder = disputesForPage.filter(d => d.order_id === item.orderId)
        matched = sameOrder.find(d => d.status === 'open') ?? sameOrder[0]
      }
    }
    return {
      ...item,
      dispute: matched ? toDisputeDto(matched) : null,
    }
  })

  return {
    items: itemsWithDispute,
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
    disputeCounts,
  }
}

export async function resolveAdminReview(
  db: AdminDatabase,
  environment: Mode,
  principal: AdminPrincipal,
  input: {
    kind: 'refund' | 'exception'
    provider: string
    ref: string
    note: string
    creditAction?: 'none' | 'reclaim_unspent'
    selectedStarts?: number
    selectedExpires?: number
    expectedConflictEventRef?: string
  },
) {
  const note = cleanReason(input.note)
  const ts = Math.floor(Date.now() / 1000)

  if (input.kind === 'refund') {
    const creditAction = input.creditAction ?? 'none'
    const refundRow = await db
      .prepare(
        `SELECT r.payment_ref AS paymentRef, c.id AS chargeId, c.order_id AS orderId,
                c.refunded AS chargeRefunded, o.revision AS orderRevision
           FROM starter_refunds r
           LEFT JOIN starter_charges c
             ON c.provider = r.provider AND c.environment = r.environment AND c.payment_ref = r.payment_ref
           LEFT JOIN starter_orders o ON o.id = c.order_id
          WHERE r.provider = ? AND r.environment = ? AND r.refund_ref = ?`,
      )
      .bind(input.provider, environment, input.ref)
      .first<{
        paymentRef: string
        chargeId: string | null
        orderId: string | null
        chargeRefunded: number | null
        orderRevision: number | null
      }>()
    if (!refundRow) throw new AdminOperationError('review_not_found', 'Refund review record not found', 404)

    const existingRes = await db
      .prepare(
        `SELECT resolved_at AS resolvedAt
           FROM starter_review_resolutions
          WHERE kind = 'refund' AND provider = ? AND environment = ? AND ref = ?
            AND resolved_at IS NOT NULL`,
      )
      .bind(input.provider, environment, input.ref)
      .first<{ resolvedAt: number }>()
    if (existingRes) {
      const existingAudit = await db
        .prepare(
          `SELECT id FROM starter_admin_audit
            WHERE action = 'review_resolve' AND target_type = 'refund' AND target_id = ?
            ORDER BY created DESC, id DESC LIMIT 1`,
        )
        .bind(`${input.provider}:${input.ref}`)
        .first<{ id: string }>()
        .catch(() => null)
      return {
        ok: true,
        auditId: existingAudit?.id ?? '',
        resolvedAt: Number(existingRes.resolvedAt),
        idempotent: true,
        creditAction,
        reclaimedCredits: 0,
      }
    }

    const maxAttempts = 3
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const latestOrder = refundRow.orderId
        ? await db
            .prepare('SELECT id, revision FROM starter_orders WHERE id = ?')
            .bind(refundRow.orderId)
            .first<{ id: string; revision: number }>()
        : null
      const auditId = crypto.randomUUID()
      const notYetResolvedGuard = `NOT EXISTS (
        SELECT 1 FROM starter_review_resolutions rr
         WHERE rr.kind = 'refund' AND rr.provider = ? AND rr.environment = ? AND rr.ref = ?
           AND rr.resolved_at IS NOT NULL
      )`
      const stmts = []
      if (latestOrder) {
        stmts.push(
          db
            .prepare('UPDATE starter_orders SET revision = ? WHERE id = ?')
            .bind(Number(latestOrder.revision ?? 0) + 1, latestOrder.id),
        )
      }
      if (creditAction === 'reclaim_unspent' && refundRow.chargeId) {
        stmts.push(
          db
            .prepare(
              `UPDATE starter_charges
                  SET refunded = 1
                WHERE id = ? AND refunded = 0 AND ${notYetResolvedGuard}`,
            )
            .bind(refundRow.chargeId, input.provider, environment, input.ref),
          db
            .prepare(
              `UPDATE starter_refunds
                  SET status = 'applied'
                WHERE provider = ? AND environment = ? AND payment_ref = ? AND status = 'review'
                  AND EXISTS (SELECT 1 FROM starter_charges WHERE id = ? AND refunded = 1)`,
            )
            .bind(input.provider, environment, refundRow.paymentRef, refundRow.chargeId),
        )
        if (refundRow.orderId) {
          stmts.push(
            db
              .prepare(
                `UPDATE starter_orders
                    SET status = 'refunded'
                  WHERE id = ? AND kind <> 'subscription'
                    AND EXISTS (SELECT 1 FROM starter_charges WHERE id = ? AND refunded = 1)`,
              )
              .bind(refundRow.orderId, refundRow.chargeId),
          )
        }
      }
      const auditReclaimedExpr =
        creditAction === 'reclaim_unspent' && refundRow.chargeId
          ? "COALESCE((SELECT l.units FROM starter_credit_ledger l WHERE l.batch_id = ? AND l.action = 'reclaim'), 0)"
          : '0'
      const resInsertIdx = stmts.length
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO starter_review_resolutions(kind, provider, environment, ref, resolved_by, note, resolved_at)
             VALUES ('refund', ?, ?, ?, ?, ?, ?)`,
          )
          .bind(input.provider, environment, input.ref, principal.actorId, note, ts),
        creditAction === 'reclaim_unspent' && refundRow.chargeId
          ? db
              .prepare(
                `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
                 SELECT ?, ?, 'review_resolve', 'refund', ?,
                        json_object('note', ?, 'creditAction', ?, 'reclaimedCredits', ${auditReclaimedExpr}),
                        ?
                  WHERE EXISTS (
                    SELECT 1 FROM starter_review_resolutions rr
                     WHERE rr.kind = 'refund' AND rr.provider = ? AND rr.environment = ? AND rr.ref = ?
                       AND rr.resolved_by = ? AND rr.resolved_at = ?
                  )`,
              )
              .bind(
                auditId,
                principal.actorId,
                `${input.provider}:${input.ref}`,
                note,
                creditAction,
                refundRow.chargeId,
                ts,
                input.provider,
                environment,
                input.ref,
                principal.actorId,
                ts,
              )
          : db
              .prepare(
                `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
                 SELECT ?, ?, 'review_resolve', 'refund', ?,
                        json_object('note', ?, 'creditAction', ?, 'reclaimedCredits', 0),
                        ?
                  WHERE EXISTS (
                    SELECT 1 FROM starter_review_resolutions rr
                     WHERE rr.kind = 'refund' AND rr.provider = ? AND rr.environment = ? AND rr.ref = ?
                       AND rr.resolved_by = ? AND rr.resolved_at = ?
                  )`,
              )
              .bind(
                auditId,
                principal.actorId,
                `${input.provider}:${input.ref}`,
                note,
                creditAction,
                ts,
                input.provider,
                environment,
                input.ref,
                principal.actorId,
                ts,
              ),
      )

      try {
        const results = await db.batch<{ meta?: { changes?: number } }>(stmts)
        const inserted = Number(results[resInsertIdx]?.meta?.changes ?? 0) > 0
        if (!inserted) {
          const raceRes = await db
            .prepare(
              `SELECT resolved_at AS resolvedAt FROM starter_review_resolutions
                WHERE kind = 'refund' AND provider = ? AND environment = ? AND ref = ?`,
            )
            .bind(input.provider, environment, input.ref)
            .first<{ resolvedAt: number }>()
          return {
            ok: true,
            auditId: '',
            resolvedAt: Number(raceRes?.resolvedAt ?? ts),
            idempotent: true,
            creditAction,
            reclaimedCredits: 0,
          }
        }
        let reclaimedCredits = 0
        if (creditAction === 'reclaim_unspent' && refundRow.chargeId) {
          const ledger = await db
            .prepare("SELECT COALESCE(units, 0) AS units FROM starter_credit_ledger WHERE batch_id = ? AND action = 'reclaim'")
            .bind(refundRow.chargeId)
            .first<{ units: number }>()
          reclaimedCredits = Number(ledger?.units ?? 0)
        }
        return { ok: true, auditId, resolvedAt: ts, creditAction, reclaimedCredits }
      } catch (error) {
        if (attempt < maxAttempts - 1 && error instanceof Error && error.message.includes('order_revision_conflict')) {
          continue
        }
        throw error
      }
    }
    throw new AdminOperationError('review_conflict_retry', 'Concurrent review resolution conflict; please retry.', 409)
  }

  const reviewRow = await db
    .prepare('SELECT order_id, reason FROM starter_billing_reviews WHERE provider = ? AND environment = ? AND event_ref = ?')
    .bind(input.provider, environment, input.ref)
    .first<{ order_id: string | null; reason: string }>()
  if (!reviewRow) throw new AdminOperationError('review_not_found', 'Exception review record not found', 404)
  if (reviewRow.reason === 'pending_renewal_confirmation') {
    throw new AdminOperationError(
      'review_pending_auto_resolution',
      'Pending renewal confirmation is auto-managed by webhook settlement',
      409,
    )
  }

  // Check if bound to an active same-millisecond period conflict -> strictly delegate to billing.ts CAS resolver.
  const activeConflict = await db
    .prepare(
      `SELECT p.order_id, p.subscription_ref, p.cycle_ref
         FROM starter_subscription_periods p
         JOIN starter_orders o ON o.id = p.order_id
        WHERE o.provider = ? AND o.environment = ? AND p.conflict_event_ref = ?
        LIMIT 1`,
    )
    .bind(input.provider, environment, input.ref)
    .first<{ order_id: string; subscription_ref: string; cycle_ref: string }>()

  if (activeConflict) {
    if (
      typeof input.selectedStarts !== 'number' ||
      typeof input.selectedExpires !== 'number' ||
      !input.expectedConflictEventRef
    ) {
      throw new AdminOperationError(
        'period_selection_required',
        'Period conflict resolution requires selectedStarts, selectedExpires, and expectedConflictEventRef',
        400,
      )
    }
    return resolvePeriodConflict(db as unknown as Database, {
      orderId: activeConflict.order_id,
      subscriptionRef: activeConflict.subscription_ref,
      cycleRef: activeConflict.cycle_ref,
      starts: input.selectedStarts,
      expires: input.selectedExpires,
      expectedConflictEventRef: input.expectedConflictEventRef,
      actor: principal.actorId,
      note,
    })
  }

  const existingExceptionRes = await db
    .prepare(
      `SELECT resolved_at AS resolvedAt
         FROM starter_review_resolutions
        WHERE kind = 'exception' AND provider = ? AND environment = ? AND ref = ?
          AND resolved_at IS NOT NULL`,
    )
    .bind(input.provider, environment, input.ref)
    .first<{ resolvedAt: number }>()
  if (existingExceptionRes) {
    const existingAudit = await db
      .prepare(
        `SELECT id FROM starter_admin_audit
          WHERE action IN ('review_resolve', 'period_conflict_resolve')
            AND target_id = ?
          ORDER BY created DESC, id DESC LIMIT 1`,
      )
      .bind(`${input.provider}:${input.ref}`)
      .first<{ id: string }>()
      .catch(() => null)
    return {
      ok: true,
      auditId: existingAudit?.id ?? '',
      resolvedAt: Number(existingExceptionRes.resolvedAt),
      idempotent: true,
    }
  }

  const maxAttempts = 3
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const latestOrder = reviewRow.order_id
      ? await db
          .prepare('SELECT id, revision FROM starter_orders WHERE id = ?')
          .bind(reviewRow.order_id)
          .first<{ id: string; revision: number }>()
      : null
    const auditId = crypto.randomUUID()
    const stmts = []
    if (latestOrder) {
      stmts.push(
        db
          .prepare('UPDATE starter_orders SET revision = ? WHERE id = ?')
          .bind(Number(latestOrder.revision ?? 0) + 1, latestOrder.id),
      )
    }
    const resInsertIdx = stmts.length
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO starter_review_resolutions(kind, provider, environment, ref, resolved_by, note, resolved_at)
           VALUES ('exception', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(input.provider, environment, input.ref, principal.actorId, note, ts),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           SELECT ?, ?, 'review_resolve', 'exception', ?, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM starter_review_resolutions rr
               WHERE rr.kind = 'exception' AND rr.provider = ? AND rr.environment = ? AND rr.ref = ?
                 AND rr.resolved_by = ? AND rr.resolved_at = ?
            )`,
        )
        .bind(
          auditId,
          principal.actorId,
          `${input.provider}:${input.ref}`,
          JSON.stringify({ note }),
          ts,
          input.provider,
          environment,
          input.ref,
          principal.actorId,
          ts,
        ),
    )
    try {
      const results = await db.batch<{ meta?: { changes?: number } }>(stmts)
      const inserted = Number(results[resInsertIdx]?.meta?.changes ?? 0) > 0
      if (!inserted) {
        const raceRes = await db
          .prepare(
            `SELECT resolved_at AS resolvedAt FROM starter_review_resolutions
              WHERE kind = 'exception' AND provider = ? AND environment = ? AND ref = ?`,
          )
          .bind(input.provider, environment, input.ref)
          .first<{ resolvedAt: number }>()
        return {
          ok: true,
          auditId: '',
          resolvedAt: Number(raceRes?.resolvedAt ?? ts),
          idempotent: true,
        }
      }
      return { ok: true, auditId, resolvedAt: ts }
    } catch (error) {
      if (attempt < maxAttempts - 1 && error instanceof Error && error.message.includes('order_revision_conflict')) {
        continue
      }
      throw error
    }
  }
  throw new AdminOperationError('review_conflict_retry', 'Concurrent review resolution conflict; please retry.', 409)
}

export async function listAdminAuditLogs(
  db: AdminDatabase,
  input: { search?: string; action?: string; targetType?: string; page?: number; pageSize?: number },
) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 30))
  const offset = (page - 1) * pageSize

  const conditions: string[] = []
  const params: (string | number | null)[] = []
  if (input.action?.trim()) {
    conditions.push('action = ?')
    params.push(input.action.trim())
  }
  if (input.targetType?.trim()) {
    conditions.push('target_type = ?')
    params.push(input.targetType.trim())
  }
  if (input.search?.trim()) {
    const like = likeSearchPattern(input.search.trim())
    conditions.push("(actor LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR target_id LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')")
    params.push(like, like, like, like)
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  const [countRow, rowsRes] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS total FROM starter_admin_audit ${where}`).bind(...params).first<{ total: number }>(),
    db
      .prepare(
        `SELECT id, actor, action, target_type AS targetType, target_id AS targetId, detail, created
           FROM starter_admin_audit ${where}
          ORDER BY created DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<Record<string, unknown>>(),
  ])

  return {
    items: rowsRes.results.map(r => {
      let parsedDetail: unknown = r.detail
      if (typeof r.detail === 'string') {
        try {
          parsedDetail = JSON.parse(r.detail)
        } catch {
          parsedDetail = r.detail
        }
      }
      return { ...r, detail: parsedDetail }
    }),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

// ── 5. Pluggable User 360° Timeline Providers ────────────────────────────────

export const commerceIdentityTimelineProvider: AdminTimelineProvider = {
  id: 'commerce.identity',
  kindRank: TIMELINE_KIND_RANK.user_signup,
  supportedKinds: ['user_signup', 'admin_audit'],
  async fetchEvents(query, env): Promise<TimelineEvent[]> {
    const db = env.COMMERCE_DB as AdminDatabase | undefined
    if (!db || typeof db.prepare !== 'function') return []
    const items: TimelineEvent[] = []
    try {
      const attr = await db
        .prepare('SELECT utm_source, country, locale, created_at FROM starter_user_attributions WHERE user_id = ?')
        .bind(query.userId)
        .first<{ utm_source: string | null; country: string | null; locale: string | null; created_at: number }>()
      if (attr) {
        const atMs = attr.created_at * 1000
        const inRange =
          typeof query.boundaryMs !== 'number' ||
          (query.direction === 'desc' ? atMs <= query.boundaryMs : atMs >= query.boundaryMs)
        if (inRange) {
          items.push({
            id: `signup:${query.userId}`,
            kind: 'user_signup',
            timestampMs: atMs,
            title: 'Account registered',
            summary: [attr.utm_source ? `utm=${attr.utm_source}` : 'direct', attr.country, attr.locale]
              .filter(Boolean)
              .join(' · '),
            meta: { utmSource: attr.utm_source, country: attr.country, locale: attr.locale },
          })
        }
      }

      const conds = ['(target_id = ? OR target_id IN (SELECT account_id FROM starter_members WHERE user_id = ?))']
      const params: (string | number | null)[] = [query.userId, query.userId]
      if (typeof query.boundaryMs === 'number') {
        conds.push(query.direction === 'desc' ? 'created <= ?' : 'created >= ?')
        params.push(query.direction === 'desc' ? Math.ceil(query.boundaryMs / 1000) : Math.floor(query.boundaryMs / 1000))
      }
      const order = query.direction === 'desc' ? 'DESC' : 'ASC'
      const audits = await db
        .prepare(
          `SELECT id, actor, action, target_type, target_id, created
             FROM starter_admin_audit
            WHERE ${conds.join(' AND ')}
            ORDER BY created ${order}, id ${order}
            LIMIT ?`,
        )
        .bind(...params, query.limit)
        .all<{ id: string; actor: string; action: string; target_type: string; target_id: string; created: number }>()

      for (const row of audits.results) {
        items.push({
          id: `audit:${row.id}`,
          kind: 'admin_audit',
          timestampMs: row.created * 1000,
          title: `Admin action: ${row.action}`,
          summary: `by ${row.actor} (${row.target_type})`,
          href: `/admin/audit?search=${encodeURIComponent(row.target_id)}`,
          meta: { actor: row.actor, action: row.action, targetType: row.target_type },
        })
      }
    } catch {
      // Gracefully skip if tables absent.
    }
    return items
  },
}

export const commerceBillingTimelineProvider: AdminTimelineProvider = {
  id: 'commerce.billing',
  kindRank: TIMELINE_KIND_RANK.order_paid,
  supportedKinds: ['order_paid', 'order_created', 'credit_adjust'],
  async fetchEvents(query, env): Promise<TimelineEvent[]> {
    const db = env.COMMERCE_DB as AdminDatabase | undefined
    if (!db || typeof db.prepare !== 'function') return []
    const items: TimelineEvent[] = []
    const orderDir = query.direction === 'desc' ? 'DESC' : 'ASC'
    const commerceMode = env.COMMERCE_MODE === 'test' || env.COMMERCE_MODE === 'live' ? env.COMMERCE_MODE : null
    try {
      const orderConds = ['buyer_id = ?']
      const orderParams: (string | number | null)[] = [query.userId]
      if (commerceMode) {
        orderConds.push('environment = ?')
        orderParams.push(commerceMode)
      }
      if (typeof query.boundaryMs === 'number') {
        orderConds.push(query.direction === 'desc' ? 'created <= ?' : 'created >= ?')
        orderParams.push(query.direction === 'desc' ? Math.ceil(query.boundaryMs / 1000) : Math.floor(query.boundaryMs / 1000))
      }
      const ordersRes = await db
        .prepare(
          `SELECT id, sku, provider, kind, status, minor_amount, currency, units, created
             FROM starter_orders
            WHERE ${orderConds.join(' AND ')}
            ORDER BY created ${orderDir}, id ${orderDir}
            LIMIT ?`,
        )
        .bind(...orderParams, query.limit)
        .all<{
          id: string
          sku: string
          provider: string
          kind: string
          status: string
          minor_amount: number
          currency: string
          units: number
          created: number
        }>()

      for (const o of ordersRes.results) {
        const amountLabel = o.minor_amount > 0 ? `${(o.minor_amount / 100).toFixed(2)} ${o.currency}` : `${o.units} credits`
        items.push({
          id: `order:${o.id}`,
          kind: o.status === 'paid' ? 'order_paid' : 'order_created',
          timestampMs: o.created * 1000,
          title: `Order ${o.sku} (${o.provider})`,
          summary: `${amountLabel} · ${o.kind} · ${o.status}`,
          href: `/admin/orders?search=${encodeURIComponent(o.id)}`,
          meta: { orderId: o.id, provider: o.provider, sku: o.sku, minorAmount: o.minor_amount, currency: o.currency, status: o.status },
        })
      }

      const adjConds = ['account_id IN (SELECT account_id FROM starter_members WHERE user_id = ?)']
      const adjParams: (string | number | null)[] = [query.userId]
      if (typeof query.boundaryMs === 'number') {
        adjConds.push(query.direction === 'desc' ? 'created <= ?' : 'created >= ?')
        adjParams.push(query.direction === 'desc' ? Math.ceil(query.boundaryMs / 1000) : Math.floor(query.boundaryMs / 1000))
      }
      const adjs = await db
        .prepare(
          `SELECT id, account_id, delta, balance_before, balance_after, reason, actor, created
             FROM starter_admin_credit_adjustments
            WHERE ${adjConds.join(' AND ')}
            ORDER BY created ${orderDir}, id ${orderDir}
            LIMIT ?`,
        )
        .bind(...adjParams, query.limit)
        .all<{
          id: string
          account_id: string
          delta: number
          balance_before: number
          balance_after: number
          reason: string
          actor: string
          created: number
        }>()

      for (const a of adjs.results) {
        items.push({
          id: `credit:${a.id}`,
          kind: 'credit_adjust',
          timestampMs: a.created * 1000,
          title: `Credits adjusted (${a.delta > 0 ? `+${a.delta}` : a.delta})`,
          summary: `${a.balance_before} -> ${a.balance_after} · ${a.reason}`,
          href: `/admin/credits?accountId=${encodeURIComponent(a.account_id)}`,
          meta: { adjustId: a.id, delta: a.delta, actor: a.actor },
        })
      }
    } catch {
      // Gracefully skip if tables absent.
    }
    return items
  },
}
