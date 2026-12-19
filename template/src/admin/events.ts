import type { AdminTimelineProvider, TimelineEvent } from '../kernel/contracts.ts'
import type { AdminDatabase } from './control-plane/contracts.ts'
import { TIMELINE_KIND_RANK } from './timeline.ts'

export interface EventDefinition {
  readonly name: string
  readonly label: string
  readonly client: boolean
}

export const EVENT_DEFINITIONS: Readonly<Record<string, EventDefinition>> = {
  paywall_hit: { name: 'paywall_hit', label: 'Paywall reached', client: true },
  pricing_viewed: { name: 'pricing_viewed', label: 'Pricing viewed', client: true },
  checkout_started: { name: 'checkout_started', label: 'Checkout started', client: true },
  feature_tried: { name: 'feature_tried', label: 'Feature tried', client: true },
  support_opened: { name: 'support_opened', label: 'Support opened', client: true },
  onboarding_completed: { name: 'onboarding_completed', label: 'Onboarding completed', client: true },
  risk_flagged: { name: 'risk_flagged', label: 'Risk flagged', client: false },
  plan_granted: { name: 'plan_granted', label: 'Plan granted by admin', client: false },
  refund_initiated: { name: 'refund_initiated', label: 'Proactive refund initiated', client: false },
}

export const CLIENT_ALLOWED_EVENTS: ReadonlySet<string> = new Set(
  Object.values(EVENT_DEFINITIONS)
    .filter(def => def.client)
    .map(def => def.name),
)

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const KEY_RE = /^[a-zA-Z0-9_.-]{1,48}$/
const MAX_PAYLOAD_KEYS = 10
const MAX_VALUE_LENGTH = 200

export type SanitizedEventPayload = Record<string, string | number | boolean | null>

/**
 * Flattens and strictly sanitizes event metadata:
 * max 10 scalar keys, string values <= 200 chars, rejects nested objects & prototype pollution keys.
 */
export function sanitizeEventPayload(raw: unknown): SanitizedEventPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: SanitizedEventPayload = {}
  let count = 0
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_PAYLOAD_KEYS) break
    if (FORBIDDEN_KEYS.has(key) || !KEY_RE.test(key)) continue
    if (value === null) {
      out[key] = null
      count += 1
    } else if (typeof value === 'boolean') {
      out[key] = value
      count += 1
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value
      count += 1
    } else if (typeof value === 'string') {
      const cleaned = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, MAX_VALUE_LENGTH)
      out[key] = cleaned
      count += 1
    }
  }
  return out
}

export async function recordClientEvent(
  db: AdminDatabase,
  params: {
    userId: string
    accountId?: string | null
    eventName: string
    detail?: unknown
    nowSec?: number
  },
): Promise<{ ok: boolean; id?: string; reason?: string }> {
  const cleanName = params.eventName.trim()
  if (!CLIENT_ALLOWED_EVENTS.has(cleanName)) {
    return { ok: false, reason: 'event_not_allowed' }
  }
  const id = crypto.randomUUID()
  const detail = sanitizeEventPayload(params.detail)
  const created = params.nowSec ?? Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO starter_user_events(id, user_id, account_id, event_name, source, detail_json, created_at)
       VALUES (?, ?, ?, ?, 'client', ?, ?)`,
    )
    .bind(id, params.userId, params.accountId ?? null, cleanName, JSON.stringify(detail), created)
    .run()
  return { ok: true, id }
}

/**
 * Server-side event recording that never throws to block core business flows.
 */
export async function recordServerEvent(
  db: AdminDatabase | null | undefined,
  params: {
    userId: string
    accountId?: string | null
    eventName: string
    detail?: unknown
    nowSec?: number
  },
): Promise<string | null> {
  if (!db) return null
  const cleanName = params.eventName.trim()
  if (!cleanName || cleanName.length > 64) return null
  try {
    const id = crypto.randomUUID()
    const detail = sanitizeEventPayload(params.detail)
    const created = params.nowSec ?? Math.floor(Date.now() / 1000)
    await db
      .prepare(
        `INSERT INTO starter_user_events(id, user_id, account_id, event_name, source, detail_json, created_at)
         VALUES (?, ?, ?, ?, 'server', ?, ?)`,
      )
      .bind(id, params.userId, params.accountId ?? null, cleanName, JSON.stringify(detail), created)
      .run()
    return id
  } catch {
    return null
  }
}

export const userEventsTimelineProvider: AdminTimelineProvider = {
  id: 'base.events',
  kindRank: TIMELINE_KIND_RANK.user_event,
  supportedKinds: ['user_event'],
  async fetchEvents(query, env): Promise<TimelineEvent[]> {
    const db = env.COMMERCE_DB as AdminDatabase | undefined
    if (!db || typeof db.prepare !== 'function') return []
    const dir = query.direction === 'desc' ? 'DESC' : 'ASC'
    const boundarySec =
      typeof query.boundaryMs === 'number'
        ? query.direction === 'desc'
          ? Math.ceil(query.boundaryMs / 1000)
          : Math.floor(query.boundaryMs / 1000)
        : null

    const whereBoundary =
      boundarySec === null ? '' : query.direction === 'desc' ? 'AND created_at <= ?' : 'AND created_at >= ?'
    const params: (string | number | null)[] = [query.userId]
    if (boundarySec !== null) params.push(boundarySec)
    params.push(query.limit)

    const { results } = await db
      .prepare(
        `SELECT id, event_name AS eventName, source, detail_json AS detailJson, created_at AS createdAt
           FROM starter_user_events
          WHERE user_id = ? ${whereBoundary}
          ORDER BY created_at ${dir}, id ${dir}
          LIMIT ?`,
      )
      .bind(...params)
      .all<{
        id: string
        eventName: string
        source: string
        detailJson: string
        createdAt: number
      }>()

    return results.map(row => {
      let meta: Record<string, string | number | boolean | null> = { source: row.source, event: row.eventName }
      try {
        const parsed = JSON.parse(row.detailJson) as unknown
        meta = { ...meta, ...sanitizeEventPayload(parsed) }
      } catch {
        // Ignore malformed detail JSON.
      }
      const def = EVENT_DEFINITIONS[row.eventName]
      return {
        id: row.id,
        kind: 'user_event',
        timestampMs: row.createdAt * 1000,
        kindRank: TIMELINE_KIND_RANK.user_event,
        title: def ? def.label : `Event: ${row.eventName}`,
        summary: row.source === 'server' ? `Server · ${row.eventName}` : `Client · ${row.eventName}`,
        meta,
      }
    })
  },
}
