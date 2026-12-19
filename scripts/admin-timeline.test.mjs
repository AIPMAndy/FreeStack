import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  CLIENT_ALLOWED_EVENTS,
  recordClientEvent,
  sanitizeEventPayload,
  userEventsTimelineProvider,
} from '../template/src/admin/events.ts'
import {
  notBefore,
  queryMergedTimeline,
  sanitizeInternalHref,
  TIMELINE_KIND_RANK,
} from '../template/src/admin/timeline.ts'

test('queryMergedTimeline produces exact mirror parity between asc and desc with zero drops or duplicates', async () => {
  const sameTs = 1_750_000_000_000
  const allA = [
    { id: '1', kind: 'user_signup', timestampMs: sameTs, title: 'Signed up', href: '/admin/users/u1' },
    { id: '2', kind: 'order_created', timestampMs: sameTs, title: 'Order created', href: '/admin/orders?id=2' },
    { id: '3', kind: 'order_paid', timestampMs: sameTs + 500, title: 'Order paid', href: 'https://evil.example/phish' },
    { id: '4', kind: 'credit_adjust', timestampMs: sameTs + 1500, title: 'Credit grant', href: '//evil.example' },
  ]
  const allB = [
    { id: '5', kind: 'media_job', timestampMs: sameTs + 500, title: 'Media job', href: '/admin/media-jobs' },
    { id: '6', kind: 'support_ticket', timestampMs: sameTs + 2500, title: 'Support ticket', href: 'javascript:alert(1)' },
    { id: '7', kind: 'admin_audit', timestampMs: sameTs + 3500, title: 'Admin audit', href: '/admin/audit' },
  ]

  const makeProvider = (id, events) => ({
    id,
    async fetchEvents(query) {
      return events.filter(ev => {
        if (typeof query.boundaryMs !== 'number') return true
        return query.direction === 'asc' ? ev.timestampMs >= query.boundaryMs : ev.timestampMs <= query.boundaryMs
      })
    },
  })

  const providers = [makeProvider('p-a', allA), makeProvider('p-b', allB)]

  async function drain(direction) {
    const collected = []
    let cursor = null
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await queryMergedTimeline(providers, { userId: 'u1', direction, cursor, limit: 2 }, {})
      collected.push(...page.items)
      if (!page.hasMore || !page.nextCursor) break
      cursor = page.nextCursor
    }
    return collected
  }

  const ascItems = await drain('asc')
  const descItems = await drain('desc')

  assert.equal(ascItems.length, 7)
  assert.equal(descItems.length, 7)
  // Exact reverse mirror parity with zero duplicates and zero lost items.
  assert.deepEqual(
    ascItems.map(i => i.cursorKey),
    [...descItems].reverse().map(i => i.cursorKey),
  )

  // Deterministic KIND_RANK tie-breaking at identical timestamps.
  assert.equal(ascItems[0].kind, 'user_signup')
  assert.equal(ascItems[1].kind, 'order_created')
  assert.ok(TIMELINE_KIND_RANK.user_signup < TIMELINE_KIND_RANK.order_created)

  // Open-redirect hrefs must be stripped while safe internal paths remain intact.
  const byId = new Map(ascItems.map(i => [i.id, i]))
  assert.equal(byId.get('1').href, '/admin/users/u1')
  assert.equal(byId.get('3').href, undefined)
  assert.equal(byId.get('4').href, undefined)
  assert.equal(byId.get('6').href, undefined)
  assert.equal(byId.get('7').href, '/admin/audit')
})

test('sanitizeInternalHref and notBefore enforce security and chronological boundaries', () => {
  assert.equal(sanitizeInternalHref('/admin/orders?id=1'), '/admin/orders?id=1')
  assert.equal(sanitizeInternalHref('https://attacker.test/x'), undefined)
  assert.equal(sanitizeInternalHref('//attacker.test/x'), undefined)
  assert.equal(sanitizeInternalHref('/foo\\bar'), undefined)
  assert.equal(sanitizeInternalHref('javascript:alert(1)'), undefined)
  assert.equal(notBefore(1000, 2000), 2000)
  assert.equal(notBefore(3000, 2000), 3000)
})

test('dual-path client track() enforces allowlist, sanitizes payloads, and feeds timeline provider', async t => {
  const sqlite = new DatabaseSync(':memory:')
  t.after(() => sqlite.close())
  for (const file of [
    '0001_identity.sql',
    '0002_billing.sql',
    '0003_dodo_portal.sql',
    '0004_account_settings.sql',
    '0005_resources.sql',
    '0006_auth_and_audit.sql',
    '0007_integrity_and_verification.sql',
    '0008_consistency_and_hardening.sql',
    '0009_admin_platform.sql',
  ]) {
    sqlite.exec(readFileSync(new URL(`../modules/commerce/commerce/migrations/${file}`, import.meta.url), 'utf8'))
  }
  sqlite.prepare("INSERT INTO starter_users(id, login_hash) VALUES ('u-ev', 'h-ev')").run()

  const wrap = (query, values = []) => {
    const stmt = sqlite.prepare(query)
    return {
      bind: (...next) => wrap(query, next),
      first: async () => stmt.get(...values) ?? null,
      all: async () => ({ results: stmt.all(...values) }),
      run: async () => ({ meta: { changes: Number(stmt.run(...values).changes) } }),
    }
  }
  const db = { prepare: q => wrap(q), batch: async () => [] }

  // Reject arbitrary/unlisted event names.
  const denied = await recordClientEvent(db, {
    userId: 'u-ev',
    eventName: 'admin.secret.injected',
    detail: { foo: 'bar' },
  })
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'event_not_allowed')

  // Sanitize nested/oversized payloads to flat primitives.
  const cleaned = sanitizeEventPayload({
    plan: 'pro',
    count: 3,
    nested: { drop: true },
    __proto__: 'evil',
    long: 'x'.repeat(500),
  })
  assert.equal(cleaned.plan, 'pro')
  assert.equal(cleaned.count, 3)
  assert.equal('nested' in cleaned, false)
  assert.ok(String(cleaned.long).length <= 240)

  const allowedName = [...CLIENT_ALLOWED_EVENTS][0]
  const recorded = await recordClientEvent(db, {
    userId: 'u-ev',
    eventName: allowedName,
    detail: { step: 'pricing' },
    nowSec: 1_750_000_100,
  })
  assert.equal(recorded.ok, true)

  const page = await queryMergedTimeline([userEventsTimelineProvider], { userId: 'u-ev', direction: 'desc' }, { COMMERCE_DB: db })
  assert.equal(page.items.length, 1)
  assert.equal(page.items[0].kind, 'user_event')
})

test('built-in TIMELINE_KIND_RANK overrides provider default rank so same-second causality never inverts', async () => {
  const ts = 1_760_000_000_000
  const identityProvider = {
    id: 'commerce.identity',
    kindRank: TIMELINE_KIND_RANK.user_signup,
    async fetchEvents() {
      return [
        { id: 'audit-1', kind: 'admin_audit', timestampMs: ts, title: 'Admin audit' },
        { id: 'signup-1', kind: 'user_signup', timestampMs: ts, title: 'User signed up' },
      ]
    },
  }
  const billingProvider = {
    id: 'commerce.billing',
    kindRank: TIMELINE_KIND_RANK.order_paid,
    async fetchEvents() {
      return [
        { id: 'adj-1', kind: 'credit_adjust', timestampMs: ts, title: 'Credits adjusted' },
        { id: 'ord-1', kind: 'order_created', timestampMs: ts, title: 'Order created' },
        { id: 'paid-1', kind: 'order_paid', timestampMs: ts, title: 'Order paid' },
      ]
    },
  }

  const res = await queryMergedTimeline([identityProvider, billingProvider], { userId: 'u1', direction: 'asc', limit: 20 }, {})
  assert.deepEqual(
    res.items.map(i => i.kind),
    ['user_signup', 'order_created', 'order_paid', 'credit_adjust', 'admin_audit'],
  )
})
