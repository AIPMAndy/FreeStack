import type { AdminTimelineProvider, TimelineEvent } from '../kernel/contracts.ts'

/**
 * Causality order within identical millisecond timestamps.
 * Ensures a single checkout renders in logical order:
 * order_created -> order_paid -> subscription_started -> credits_granted.
 * Rank 35 is reserved for redeem code application and revocation events.
 */
export const TIMELINE_KIND_RANK: Readonly<Record<string, number>> = {
  user_signup: 5,
  user_registered: 5,
  order_created: 10,
  order_paid: 20,
  order_failed: 25,
  subscription_started: 30,
  subscription_updated: 32,
  redeem_applied: 35,
  redeem_revoked: 36,
  credits_granted: 40,
  credit_adjust: 45,
  credits_adjusted: 45,
  credits_spent: 50,
  media_job: 54,
  media_job_created: 54,
  media_job_succeeded: 56,
  media_job_failed: 58,
  order_refunded: 60,
  credits_reclaimed: 62,
  support_ticket: 70,
  ticket_created: 70,
  ticket_replied: 72,
  waitlist_joined: 75,
  user_event: 80,
  admin_audit: 90,
}

/**
 * Second-precision drift slack (1000 ms) so provider queries widen around cursor boundaries
 * before `notBefore()` clamping and strict cursor filtering eliminate out-of-order drops.
 */
export const TIMELINE_SLACK_MS = 1000

export interface NormalizedTimelineItem {
  readonly id: string
  readonly kind: string
  readonly timestampMs: number
  readonly kindRank: number
  readonly cursorKey: string
  readonly title: string
  readonly summary?: string
  readonly href?: string
  readonly meta?: Record<string, string | number | boolean | null>
}

export interface TimelineCursor {
  readonly timestampMs: number
  readonly key: string
}

export interface TimelinePageResult {
  readonly items: readonly NormalizedTimelineItem[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
  readonly direction: 'asc' | 'desc'
}

/**
 * Clamps derived timestamps (such as payment or refund webhook timestamps with 1s granularity)
 * so they never render earlier than their causal anchor event (e.g., order creation).
 */
export function notBefore(timestampMs: number, anchorMs: number): number {
  return Math.max(timestampMs, anchorMs)
}

/**
 * Blocks open redirects, protocol-relative URLs (`//evil.example`), and `javascript:` URIs.
 * Only relative internal app paths starting with a single `/` are permitted.
 */
export function sanitizeInternalHref(href: unknown): string | undefined {
  if (typeof href !== 'string') return undefined
  const trimmed = href.trim()
  if (!trimmed || !/^\/(?![/\\])[^\s<>"\\]*$/.test(trimmed)) return undefined
  return trimmed
}

export function resolveKindRank(kind: string, explicitRank?: number): number {
  if (typeof explicitRank === 'number' && Number.isFinite(explicitRank)) {
    return Math.max(0, Math.min(99, Math.trunc(explicitRank)))
  }
  return TIMELINE_KIND_RANK[kind] ?? 85
}

export function buildCanonicalKey(kindRank: number, kind: string, id: string): string {
  return `${String(kindRank).padStart(2, '0')}:${kind}:${id}`
}

export function encodeTimelineCursor(timestampMs: number, key: string): string {
  return `${Math.trunc(timestampMs)}~${key}`
}

export function parseTimelineCursor(raw: string | null | undefined): TimelineCursor | null {
  if (!raw || typeof raw !== 'string') return null
  const sep = raw.indexOf('~')
  if (sep <= 0) return null
  const msPart = raw.slice(0, sep)
  const key = raw.slice(sep + 1)
  if (!/^-?\d+$/.test(msPart) || !key || key.length > 256) return null
  const timestampMs = Number(msPart)
  if (!Number.isSafeInteger(timestampMs)) return null
  return { timestampMs, key }
}

export function compareTimelineItems(
  a: { timestampMs: number; cursorKey: string },
  b: { timestampMs: number; cursorKey: string },
): number {
  if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs
  if (a.cursorKey < b.cursorKey) return -1
  if (a.cursorKey > b.cursorKey) return 1
  return 0
}

function normalizeEvent(event: TimelineEvent, providerRank?: number): NormalizedTimelineItem {
  const timestampMs = Number.isFinite(event.timestampMs) ? Math.trunc(event.timestampMs) : 0
  // Prefer explicit event rank -> built-in canonical TIMELINE_KIND_RANK[kind] -> provider fallback rank -> 85.
  const kindRank = resolveKindRank(event.kind, event.kindRank ?? TIMELINE_KIND_RANK[event.kind] ?? providerRank)
  const cursorKey = buildCanonicalKey(kindRank, event.kind, event.id)
  return {
    id: event.id,
    kind: event.kind,
    timestampMs,
    kindRank,
    cursorKey,
    title: event.title,
    ...(event.summary ? { summary: event.summary } : {}),
    ...(sanitizeInternalHref(event.href) ? { href: sanitizeInternalHref(event.href) } : {}),
    ...(event.meta ? { meta: event.meta } : {}),
  }
}

/**
 * Pure OCP multi-source cursor-paginated timeline merger.
 * Supports strict mirror parity between `asc` (story order from signup) and `desc` (newest first)
 * with zero duplicates and zero dropped boundary events.
 */
export async function queryMergedTimeline(
  providers: readonly AdminTimelineProvider[],
  query: {
    userId: string
    accountId?: string
    accountIds?: readonly string[]
    cursor?: string | null
    direction?: 'asc' | 'desc'
    kinds?: readonly string[]
    limit?: number
  },
  env: Record<string, unknown>,
): Promise<TimelinePageResult> {
  const direction: 'asc' | 'desc' = query.direction === 'desc' ? 'desc' : 'asc'
  const limit = Math.max(1, Math.min(100, Math.trunc(query.limit ?? 30)))
  const parsedCursor = parseTimelineCursor(query.cursor)
  const kindFilter = query.kinds && query.kinds.length > 0 ? new Set(query.kinds) : null

  const boundaryMs = parsedCursor
    ? direction === 'asc'
      ? parsedCursor.timestampMs - TIMELINE_SLACK_MS
      : parsedCursor.timestampMs + TIMELINE_SLACK_MS
    : null

  const activeProviders = providers.filter(provider => {
    if (!kindFilter || !provider.supportedKinds || provider.supportedKinds.length === 0) return true
    return provider.supportedKinds.some(kind => kindFilter.has(kind))
  })

  interface ProviderState {
    boundaryMs: number | null
    perCallLimit: number
    exhausted: boolean
  }

  const states = new Map<string, ProviderState>()
  for (const provider of activeProviders) {
    states.set(provider.id, { boundaryMs, perCallLimit: Math.max(limit + 8, 24), exhausted: false })
  }

  const deduped = new Map<string, NormalizedTimelineItem>()
  const maxRounds = 8

  for (let round = 0; round < maxRounds; round += 1) {
    const pending = activeProviders.filter(p => !states.get(p.id)?.exhausted)
    if (pending.length === 0) break

    const batches = await Promise.all(
      pending.map(async provider => {
        const state = states.get(provider.id)!
        try {
          const events = await provider.fetchEvents(
            {
              userId: query.userId,
              accountId: query.accountId,
              accountIds: query.accountIds,
              cursor: query.cursor ?? null,
              direction,
              boundaryMs: state.boundaryMs,
              kinds: query.kinds,
              limit: state.perCallLimit,
            },
            env,
          )
          return { provider, events, requestedLimit: state.perCallLimit, failed: false }
        } catch {
          return { provider, events: [] as TimelineEvent[], requestedLimit: state.perCallLimit, failed: true }
        }
      }),
    )

    let hasActive = false
    for (const { provider, events, requestedLimit, failed } of batches) {
      const state = states.get(provider.id)!
      if (failed) {
        state.exhausted = true
        continue
      }
      for (const ev of events) {
        const item = normalizeEvent(ev, provider.kindRank)
        const dedupeKey = `${item.timestampMs}~${item.cursorKey}`
        if (!deduped.has(dedupeKey)) deduped.set(dedupeKey, item)
      }
      if (events.length < requestedLimit || requestedLimit >= 512) {
        state.exhausted = true
        continue
      }
      const timestamps = events.map(ev => ev.timestampMs).filter(ts => Number.isFinite(ts))
      const edgeTs = timestamps.length > 0
        ? (direction === 'asc' ? Math.max(...timestamps) : Math.min(...timestamps))
        : state.boundaryMs
      const nextBoundary = edgeTs === null || edgeTs === undefined ? state.boundaryMs : edgeTs
      state.perCallLimit = Math.min(512, requestedLimit * 2)
      if (nextBoundary === state.boundaryMs && state.perCallLimit >= 128) {
        state.exhausted = true
        continue
      }
      state.boundaryMs = nextBoundary
      hasActive = true
    }

    if (!hasActive) break
  }

  const filtered: NormalizedTimelineItem[] = []
  for (const item of deduped.values()) {
    if (kindFilter && !kindFilter.has(item.kind)) continue
    if (parsedCursor) {
      const cmp = compareTimelineItems(item, { timestampMs: parsedCursor.timestampMs, cursorKey: parsedCursor.key })
      if (direction === 'asc' && cmp <= 0) continue
      if (direction === 'desc' && cmp >= 0) continue
    }
    filtered.push(item)
  }

  const sorted = filtered.sort((a, b) =>
    direction === 'asc' ? compareTimelineItems(a, b) : compareTimelineItems(b, a),
  )

  const hasMore = sorted.length > limit
  const items = hasMore ? sorted.slice(0, limit) : sorted
  const last = items.at(-1)
  const nextCursor = hasMore && last ? encodeTimelineCursor(last.timestampMs, last.cursorKey) : null

  return { items, nextCursor, hasMore, direction }
}
