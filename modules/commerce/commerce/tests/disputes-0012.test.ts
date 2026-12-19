import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import type { AdminExecutionContext } from '../../src/admin/control-plane/contracts.ts'
import { createAdminOperationRegistry } from '../../src/admin/operations/index.ts'
import { commerceAdminOperations } from '../../src/commerce/admin-operations.ts'
import {
  applyEvent,
  checkout,
  entitlements,
  paymentProof,
  registerPaymentLifecycleHooks,
  type Adapter,
  type Order,
  type PaymentEvent,
  type Product,
} from '../../src/commerce/billing.ts'
import {
  getAccountDisputeSummary,
  listAdminDisputes,
} from '../../src/commerce/billing/dispute.ts'
import {
  findSubscriptionConflict,
  listAccountSubscriptionStates,
  OPEN_CHECKOUT_WINDOW_SECONDS,
} from '../../src/commerce/billing/subscription-guard.ts'
import { now } from '../../src/commerce/db.ts'
import { dodoAdapter } from '../../src/commerce/providers/dodo.ts'
import { stripeAdapter } from '../../src/commerce/providers/stripe.ts'
import { waffoAdapter } from '../../src/commerce/providers/waffo.ts'
import { executeProactiveRefund } from '../../src/commerce/refund-claim.ts'
import { reserveTask } from '../../src/commerce/tasks.ts'
import { commerce } from '../../src/commerce/worker.ts'
import { REQUIRED_0008_SCHEMA_CONTRACT, REQUIRED_0012_SCHEMA_CONTRACT, inspectRequiredSchemaContract } from '../preflight.mjs'
import { fixture, origin, request, seedIdentity, setting } from './fixture.ts'

const providerDouble: Adapter = {
  async create(order) {
    return { id: 'session_' + order.id, url: 'https://payments.example.test/' + order.id }
  },
  async read() {
    throw new Error('send_normalized_fixture')
  },
  async portal() {
    return 'https://payments.example.test/portal'
  },
}

const refundDouble: Adapter = {
  ...providerDouble,
  async refund(input) {
    return { refundRef: 'ref_' + input.paymentRef, status: 'succeeded' as const }
  },
}

function addCatalogProduct(f: ReturnType<typeof fixture>, product: Product, defaultProvider = 'stripe') {
  const current = f.env.COMMERCE_CATALOG ? JSON.parse(f.env.COMMERCE_CATALOG) as { products: Product[] } : { products: [] }
  const products = current.products.filter(p => p.sku !== product.sku)
  products.push(product)
  f.env.COMMERCE_CATALOG = JSON.stringify({ defaultProvider, products })
}

async function buyAndSettlePack(
  f: ReturnType<typeof fixture>,
  context: Awaited<ReturnType<typeof seedIdentity>>['context'],
  options: { sku: string; units: number; amount: number; key: string; paymentRef: string; feature?: string },
) {
  const { db, env, sqlite } = f
  addCatalogProduct(f, setting({
    sku: options.sku,
    kind: options.feature ? 'feature' : 'pack',
    units: options.feature ? 0 : options.units,
    amount: options.amount,
    refs: { stripe: 'price_' + options.sku },
    ...(options.feature ? { feature: options.feature } : {}),
  }))
  const ordered = await checkout(db, env, { stripe: providerDouble }, context, options.sku, options.key, 'en')
  const order = sqlite.prepare('SELECT * FROM starter_orders WHERE id = ?').get(ordered.order) as unknown as Order
  const event: PaymentEvent = {
    type: 'payment',
    order: { id: order.id, proof: await paymentProof(env, order) },
    payment: options.paymentRef,
    cycle: 'one',
    currency: 'USD',
    product: order.product_ref,
    amount: options.amount,
    list: options.amount,
    due: options.amount,
    customer: 'cus_' + options.sku,
  }
  await applyEvent(db, env, 'stripe', 'test', 'evt_pay_' + options.paymentRef, event)
  const charge = sqlite.prepare('SELECT id FROM starter_charges WHERE payment_ref = ?').get(options.paymentRef) as { id: string }
  return { order, chargeId: charge.id, event }
}

function spendCredits(sqlite: DatabaseSync, accountId: string, units: number, key: string) {
  const actor = (sqlite.prepare('SELECT user_id FROM starter_members WHERE account_id = ? LIMIT 1').get(accountId) as { user_id: string }).user_id
  const id = crypto.randomUUID()
  sqlite.prepare(
    `INSERT INTO starter_tasks(id, account_id, actor, task_key, input_hash, units, created) VALUES (?, ?, ?, ?, ?, ?, unixepoch())`,
  ).run(id, accountId, actor, key, 'a'.repeat(64), units)
  sqlite.prepare(`UPDATE starter_tasks SET state = 'spent', completed = unixepoch() WHERE id = ?`).run(id)
  return id
}

test('0012 schema is purely additive, FK=ON safe, matches resources.mjs regex, and exports isolated preflight contract', async t => {
  const dir = new URL('../migrations/', import.meta.url)
  const sqlNames = [
    '0001_identity.sql', '0002_billing.sql', '0003_dodo_portal.sql', '0004_account_settings.sql',
    '0005_resources.sql', '0006_auth_and_audit.sql', '0007_integrity_and_verification.sql',
    '0008_consistency_and_hardening.sql', '0009_admin_platform.sql', '0010_admin_agent_control_plane.sql',
    '0011_redeem_and_invoices.sql',
  ]
  const before = new DatabaseSync(':memory:')
  before.exec('PRAGMA foreign_keys = ON')
  for (const name of sqlNames) before.exec(readFileSync(new URL(name, dir), 'utf8'))
  t.after(() => before.close())

  const count = (db: DatabaseSync, type: string) =>
    (db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = ? AND name NOT LIKE 'sqlite_%'").get(type) as { n: number }).n

  assert.equal(count(before, 'table'), 58)
  assert.equal(count(before, 'trigger'), 32)

  // Pre-migration check on an older 0001..0011 DB keeps passing (0012 is NOT in REQUIRED_0008_SCHEMA_CONTRACT).
  assert.equal(REQUIRED_0008_SCHEMA_CONTRACT.tables.includes('starter_payment_disputes'), false)
  assert.equal(REQUIRED_0012_SCHEMA_CONTRACT.tables.length, 5)
  assert.equal(REQUIRED_0012_SCHEMA_CONTRACT.triggers.length, 5)
  assert.equal(inspectRequiredSchemaContract(q => before.prepare(q).all().map(r => Object.values(r as object))).compatible, true)

  const sql0012 = readFileSync(new URL('0012_disputes_signup_bonus_and_view_as.sql', dir), 'utf8')
  const matched: string[] = []
  for (const m of sql0012.matchAll(/CREATE TABLE IF NOT EXISTS (starter_\w+)\s*\(/gi)) matched.push(m[1]!)
  assert.deepEqual(matched.sort(), [...REQUIRED_0012_SCHEMA_CONTRACT.tables].sort())

  before.exec(sql0012)
  assert.equal(count(before, 'table'), 63)
  assert.equal(count(before, 'trigger'), 37)
  assert.deepEqual(before.prepare('PRAGMA foreign_key_check').all(), [])
  assert.equal(inspectRequiredSchemaContract(q => before.prepare(q).all().map(r => Object.values(r as object))).compatible, true)

  // Built-in sensitive permissions seeded and granted to role_super_admin.
  for (const code of ['admin.redeem.export', 'admin.users.view_as']) {
    const perm = before.prepare('SELECT code, is_sensitive FROM starter_admin_permissions WHERE code = ?').get(code) as { is_sensitive: number }
    assert.equal(perm.is_sensitive, 1)
    const binding = before.prepare('SELECT 1 AS ok FROM starter_admin_role_permissions WHERE role_id = ? AND permission_code = ?').get('role_super_admin', code)
    assert.ok(binding)
  }

  // Tri-state CHECK and reclaim_applied CHECK enforced at DDL level.
  assert.throws(
    () => before.prepare(`INSERT INTO starter_payment_disputes(provider, environment, payment_ref, dispute_ref, status, upstream_at_ms, source_event_ref, created_at, updated_at)
      VALUES ('stripe', 'test', 'pay_ck1', 'du_ck1', 'paused', 1, 'ev1', 1, 1)`).run(),
    /CHECK constraint failed/,
  )
  assert.throws(
    () => before.prepare(`INSERT INTO starter_payment_disputes(provider, environment, payment_ref, dispute_ref, status, reclaim_applied, upstream_at_ms, source_event_ref, created_at, updated_at)
      VALUES ('stripe', 'test', 'pay_ck2', 'du_ck2', 'open', 2, 1, 'ev2', 1, 1)`).run(),
    /CHECK constraint failed/,
  )
  // FK ON: nonexistent charge_id rejected.
  assert.throws(
    () => before.prepare(`INSERT INTO starter_payment_disputes(provider, environment, payment_ref, dispute_ref, charge_id, status, upstream_at_ms, source_event_ref, created_at, updated_at)
      VALUES ('stripe', 'test', 'pay_ck3', 'du_ck3', 'nonexistent-charge', 'open', 1, 'ev3', 1, 1)`).run(),
    /FOREIGN KEY constraint failed/,
  )
})

test('pack synthetic freeze blocks FIFO allocation and proactive refund, then won fully restores and re-open works', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  const user = await seedIdentity(sqlite, 'pack-disp')
  const packA = await buyAndSettlePack(f, user.context, { sku: 'pack100', units: 100, amount: 1000, key: 'pack-key-00000001', paymentRef: 'pay_pack_A' })
  const packB = await buyAndSettlePack(f, user.context, { sku: 'pack50', units: 50, amount: 500, key: 'pack-key-00000002', paymentRef: 'pay_pack_B' })
  assert.equal((await entitlements(db, user.context)).units, 150)

  // Proactive refund works before dispute opens when adapter supports it.
  await applyEvent(db, env, 'stripe', 'test', 'evt_d_open_1', {
    type: 'dispute', payment: 'pay_pack_A', dispute: 'du_pack_A1', status: 'open', amount: 1000, currency: 'USD',
    evidenceDueAt: now() + 7 * 86400, at: 10_000,
  }, undefined)

  // Pack A synthetic window is 'disputed' with cycle_ref 'dispf:' || charge_id, mapped in starter_dispute_freezes.
  const wA = sqlite.prepare('SELECT * FROM starter_active_service_windows WHERE charge_id = ?').get(packA.chargeId) as { status: string; cycle_ref: string }
  assert.equal(wA.status, 'disputed')
  assert.equal(wA.cycle_ref, 'dispf:' + packA.chargeId)
  const freeze = sqlite.prepare('SELECT * FROM starter_dispute_freezes WHERE charge_id = ?').get(packA.chargeId) as { created_window: number }
  assert.equal(freeze.created_window, 1)

  assert.equal((await entitlements(db, user.context)).units, 50)

  // 40-unit task allocates ONLY from unfrozen pack B.
  const taskRes = await reserveTask(db, user.context, { taskKey: 'task-alloc-pack-A-01', inputHash: 'b'.repeat(64), units: 40 })
  assert.ok(taskRes.created)
  const holds = sqlite.prepare('SELECT batch_id, units FROM starter_holds WHERE task_id = ?').all(taskRes.task.id) as Array<{ batch_id: string; units: number }>
  assert.deepEqual(holds.map(h => ({ batch_id: h.batch_id, units: h.units })), [{ batch_id: packB.chargeId, units: 40 }])
  sqlite.prepare("UPDATE starter_tasks SET state = 'released', completed = unixepoch() WHERE id = ?").run(taskRes.task.id)

  // Proactive refund blocked with 409 charge_dispute_open while dispute open.
  const adminDb = db as unknown as Parameters<typeof executeProactiveRefund>[0]
  const principal = { kind: 'human_owner', actorId: 'owner:1', userId: 'owner-user', roles: ['super_admin'], capabilities: new Set(['*']), authMethod: 'account_session', isEnvOwner: true } as unknown as Parameters<typeof executeProactiveRefund>[4]
  await assert.rejects(
    executeProactiveRefund(adminDb, env, 'test', { stripe: refundDouble }, principal, { orderId: packA.order.id, reason: 'manual refund during dispute' }),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'status' in err && err.status === 409 && 'code' in err && err.code === 'charge_dispute_open'),
  )

  // won restores cleanly: synthetic row deleted, freeze mapping deleted, credits restored.
  await applyEvent(db, env, 'stripe', 'test', 'evt_d_won_1', {
    type: 'dispute', payment: 'pay_pack_A', dispute: 'du_pack_A1', status: 'won', stage: 'closed', amount: 1000, currency: 'USD', at: 20_000,
  })
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_active_service_windows WHERE charge_id = ?').get(packA.chargeId).n, 0)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_dispute_freezes').get().n, 0)
  assert.equal((await entitlements(db, user.context)).units, 150)

  // Re-open after won re-freezes cleanly (no INSERT OR IGNORE stale mapping regression).
  await applyEvent(db, env, 'stripe', 'test', 'evt_d_open_2', {
    type: 'dispute', payment: 'pay_pack_A', dispute: 'du_pack_A1', status: 'open', amount: 1000, currency: 'USD', at: 30_000,
  })
  assert.equal((await entitlements(db, user.context)).units, 50)
  const freezeAgain = sqlite.prepare('SELECT created_window FROM starter_dispute_freezes WHERE charge_id = ?').get(packA.chargeId) as { created_window: number }
  assert.equal(freezeAgain.created_window, 1)

  // LWW: stale open/won with older upstream_at_ms cannot override newer state (here newer won at 40_000 after stale lost at 35_000).
  await applyEvent(db, env, 'stripe', 'test', 'evt_d_won_2', {
    type: 'dispute', payment: 'pay_pack_A', dispute: 'du_pack_A1', status: 'won', amount: 1000, currency: 'USD', at: 40_000,
  })
  assert.equal((await entitlements(db, user.context)).units, 150)
  await applyEvent(db, env, 'stripe', 'test', 'evt_d_stale_lost', {
    type: 'dispute', payment: 'pay_pack_A', dispute: 'du_pack_A1', status: 'lost', amount: 1000, currency: 'USD', at: 35_000,
  })
  const dRow = sqlite.prepare('SELECT status, reclaim_applied FROM starter_payment_disputes WHERE payment_ref = ?').get('pay_pack_A') as { status: string; reclaim_applied: number }
  assert.equal(dRow.status, 'won')
  assert.equal(dRow.reclaim_applied, 0)
  assert.equal((await entitlements(db, user.context)).units, 150)

  // Duplicate event_ref delivery is idempotent and adds no extra reviews.
  const reviewsBefore = (sqlite.prepare('SELECT COUNT(*) AS n FROM starter_billing_reviews').get() as { n: number }).n
  await applyEvent(db, env, 'stripe', 'test', 'evt_d_won_2', {
    type: 'dispute', payment: 'pay_pack_A', dispute: 'du_pack_A1', status: 'won', amount: 1000, currency: 'USD', at: 40_000,
  })
  const reviewsAfter = (sqlite.prepare('SELECT COUNT(*) AS n FROM starter_billing_reviews').get() as { n: number }).n
  assert.equal(reviewsAfter, reviewsBefore)
})

test('feature SKU entitlements freeze during open and restore on won while warning stage never freezes', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  const user = await seedIdentity(sqlite, 'feat-disp')
  await buyAndSettlePack(f, user.context, { sku: 'feat_pro', units: 0, amount: 2000, key: 'feat-key-00000001', paymentRef: 'pay_feat_1', feature: 'watermark_free' })
  assert.ok((await entitlements(db, user.context)).features.includes('watermark_free'))

  // Warning stage (Stripe pre-dispute warning) does NOT freeze entitlements or credits.
  await applyEvent(db, env, 'stripe', 'test', 'evt_warn_1', {
    type: 'dispute', payment: 'pay_feat_1', dispute: 'du_warn_1', status: 'open', stage: 'warning', amount: 2000, currency: 'USD', at: 10_000,
  })
  assert.ok((await entitlements(db, user.context)).features.includes('watermark_free'))
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_dispute_freezes').get().n, 0)
  const warnRow = sqlite.prepare('SELECT status, stage FROM starter_payment_disputes WHERE payment_ref = ?').get('pay_feat_1') as { status: string; stage: string }
  assert.equal(warnRow.stage, 'warning')

  // Formal open freezes feature entitlement even without a credit window.
  await applyEvent(db, env, 'stripe', 'test', 'evt_formal_open_1', {
    type: 'dispute', payment: 'pay_feat_1', dispute: 'du_feat_1', status: 'open', stage: 'formal', amount: 2000, currency: 'USD', at: 20_000,
  })
  assert.ok(!(await entitlements(db, user.context)).features.includes('watermark_free'))

  await applyEvent(db, env, 'stripe', 'test', 'evt_formal_won_1', {
    type: 'dispute', payment: 'pay_feat_1', dispute: 'du_feat_1', status: 'won', amount: 2000, currency: 'USD', at: 30_000,
  })
  assert.ok((await entitlements(db, user.context)).features.includes('watermark_free'))
})

test('lost delegates reclaim to 0008 trigger, records exact reclaimed/shortfall, emits review and never auto-bans', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  const user = await seedIdentity(sqlite, 'lost-reclaim')
  const packA = await buyAndSettlePack(f, user.context, { sku: 'pack300', units: 300, amount: 3000, key: 'lost-key-00000001', paymentRef: 'pay_lost_1' })
  await buyAndSettlePack(f, user.context, { sku: 'pack_other', units: 40, amount: 400, key: 'lost-key-00000002', paymentRef: 'pay_other_1' })
  spendCredits(sqlite, user.context.accountId, 120, 'spend-task-lost-001') // FIFO spends from packA first (starts equal -> by id, let's verify spent total)

  const spentRow = sqlite.prepare("SELECT COALESCE(SUM(units), 0) AS u FROM starter_credit_ledger WHERE action = 'spend'").get() as { u: number }
  assert.equal(spentRow.u, 120)
  const spentOnA = (sqlite.prepare("SELECT COALESCE(SUM(units), 0) AS u FROM starter_credit_ledger WHERE batch_id = ? AND action = 'spend'").get(packA.chargeId) as { u: number }).u
  const batchUnitsA = (sqlite.prepare('SELECT units FROM starter_credit_batches WHERE id = ?').get(packA.chargeId) as { units: number }).units

  const reviewEvents: Array<{ reason: string; evidenceDueAt?: number | null }> = []
  const unregister = registerPaymentLifecycleHooks({
    id: 'dispute-test-hooks',
    onReviewCreated(ev) {
      reviewEvents.push({ reason: ev.reason, ...(ev.evidenceDueAt !== undefined ? { evidenceDueAt: ev.evidenceDueAt } : {}) })
    },
  })

  try {
    const dueAt = now() + 6 * 86400
    await applyEvent(db, env, 'stripe', 'test', 'evt_lr_open', {
      type: 'dispute', payment: 'pay_lost_1', dispute: 'du_lost_1', status: 'open', amount: 3000, currency: 'USD',
      evidenceDueAt: dueAt, at: 10_000,
    })
    assert.ok(reviewEvents.some(r => r.reason === 'dispute_open' && r.evidenceDueAt === dueAt))

    await applyEvent(db, env, 'stripe', 'test', 'evt_lr_lost', {
      type: 'dispute', payment: 'pay_lost_1', dispute: 'du_lost_1', status: 'lost', amount: 3000, currency: 'USD', at: 20_000,
    })
  } finally {
    unregister()
  }

  const reclaimRows = sqlite.prepare("SELECT units FROM starter_credit_ledger WHERE batch_id = ? AND action = 'reclaim'").all(packA.chargeId) as Array<{ units: number }>
  assert.equal(reclaimRows.length, 1)
  const expectedReclaimed = batchUnitsA - spentOnA
  assert.equal(reclaimRows[0]!.units, expectedReclaimed)

  const dRow = sqlite.prepare('SELECT * FROM starter_payment_disputes WHERE payment_ref = ?').get('pay_lost_1') as {
    status: string; reclaim_applied: number; reclaimed_credits: number; shortfall_credits: number
  }
  assert.equal(dRow.status, 'lost')
  assert.equal(dRow.reclaim_applied, 1)
  assert.equal(dRow.reclaimed_credits, expectedReclaimed)
  assert.equal(dRow.shortfall_credits, batchUnitsA - expectedReclaimed)
  assert.equal(sqlite.prepare('SELECT revoked FROM starter_credit_batches WHERE id = ?').get(packA.chargeId).revoked, 1)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_dispute_freezes').get().n, 0)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_user_status WHERE user_id = ? AND banned_at IS NOT NULL').get(user.context.userId).n, 0)

  const reviewRow = sqlite.prepare("SELECT reason FROM starter_billing_reviews WHERE reason = 'dispute_shortfall' LIMIT 1").get()
  if (dRow.shortfall_credits > 0) assert.ok(reviewRow)
  assert.ok(reviewEvents.some(r => r.reason === (dRow.shortfall_credits > 0 ? 'dispute_shortfall' : 'dispute_lost')))

  // Other clean pack is untouched (no negative cross-batch debt lock).
  const summary = await getAccountDisputeSummary(db, user.context.accountId, 'test')
  assert.equal(summary.frozenDisputeCredits, 0)
  assert.equal(summary.openDisputes.length, 0)
  assert.ok((await entitlements(db, user.context)).units <= 40 && (await entitlements(db, user.context)).units >= 0)
})

test('both lost->refund and refund->lost orders converge with exactly 1 reclaim ledger row and zero PK collision', async () => {
  for (const order of ['lost-first', 'refund-first'] as const) {
    const f = fixture()
    const { db, env, sqlite } = f
    const user = await seedIdentity(sqlite, 'conv-' + order)
    const pack = await buyAndSettlePack(f, user.context, { sku: 'pack100', units: 100, amount: 1000, key: 'conv-key-000000001', paymentRef: 'pay_conv_' + order })
    spendCredits(sqlite, user.context.accountId, 20, 'spend-conv-' + order)

    if (order === 'lost-first') {
      await applyEvent(db, env, 'stripe', 'test', 'evt_c_open_' + order, {
        type: 'dispute', payment: pack.event.payment, dispute: 'du_' + order, status: 'open', amount: 1000, at: 10_000,
      })
      await applyEvent(db, env, 'stripe', 'test', 'evt_c_lost_' + order, {
        type: 'dispute', payment: pack.event.payment, dispute: 'du_' + order, status: 'lost', amount: 1000, at: 20_000,
      })
      // Late true refund webhook (e.g. Visa RDR or subsequent refund) must NOT re-trigger reclaim PK collision.
      await applyEvent(db, env, 'stripe', 'test', 'evt_c_ref_' + order, {
        type: 'refund', refund: 'ref_' + order, payment: pack.event.payment, currency: 'USD', amount: 1000, full: true,
      })
    } else {
      await applyEvent(db, env, 'stripe', 'test', 'evt_c_ref_' + order, {
        type: 'refund', refund: 'ref_' + order, payment: pack.event.payment, currency: 'USD', amount: 1000, full: true,
      })
      await applyEvent(db, env, 'stripe', 'test', 'evt_c_lost_' + order, {
        type: 'dispute', payment: pack.event.payment, dispute: 'du_' + order, status: 'lost', amount: 1000, at: 30_000,
      })
    }

    const reclaimRows = sqlite.prepare("SELECT units FROM starter_credit_ledger WHERE batch_id = ? AND action = 'reclaim'").all(pack.chargeId) as Array<{ units: number }>
    assert.equal(reclaimRows.length, 1, `${order}: exactly one reclaim ledger row`)
    assert.equal(reclaimRows[0]!.units, 80, `${order}: 100 granted - 20 spent = 80 reclaimed`)
    const dRow = sqlite.prepare('SELECT reclaim_applied, reclaimed_credits, shortfall_credits FROM starter_payment_disputes WHERE payment_ref = ?').get(pack.event.payment) as {
      reclaim_applied: number; reclaimed_credits: number; shortfall_credits: number
    }
    assert.equal(dRow.reclaim_applied, 1)
    assert.equal(dRow.reclaimed_credits, 80)
    assert.equal(dRow.shortfall_credits, 20)
    assert.equal((sqlite.prepare('SELECT status FROM starter_refunds WHERE refund_ref = ?').get('ref_' + order) as { status: string }).status, 'applied')
  }
})

test('lost -> won never auto-mints credits and opens dispute_post_reclaim_won_review; partial loss keeps frozen for review', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  const user = await seedIdentity(sqlite, 'post-reclaim')
  const p1 = await buyAndSettlePack(f, user.context, { sku: 'p100', units: 100, amount: 1000, key: 'pr-key-0000000001', paymentRef: 'pay_pr_1' })
  spendCredits(sqlite, user.context.accountId, 30, 'pr-spend-task-001')

  await applyEvent(db, env, 'stripe', 'test', 'evt_pr_open', {
    type: 'dispute', payment: 'pay_pr_1', dispute: 'du_pr_1', status: 'open', amount: 1000, at: 10_000,
  })
  await applyEvent(db, env, 'stripe', 'test', 'evt_pr_lost', {
    type: 'dispute', payment: 'pay_pr_1', dispute: 'du_pr_1', status: 'lost', amount: 1000, at: 20_000,
  })
  const ledgerBefore = sqlite.prepare('SELECT COUNT(*) AS n FROM starter_credit_ledger').get().n
  await applyEvent(db, env, 'stripe', 'test', 'evt_pr_won_late', {
    type: 'dispute', payment: 'pay_pr_1', dispute: 'du_pr_1', status: 'won', amount: 1000, at: 30_000,
  })
  const ledgerAfter = sqlite.prepare('SELECT COUNT(*) AS n FROM starter_credit_ledger').get().n
  assert.equal(ledgerAfter, ledgerBefore, 'no credits minted or reclaimed again after post-reclaim won')
  assert.equal(sqlite.prepare('SELECT refunded FROM starter_charges WHERE id = ?').get(p1.chargeId).refunded, 1)
  assert.equal(sqlite.prepare('SELECT reclaim_applied FROM starter_payment_disputes WHERE payment_ref = ?').get('pay_pr_1').reclaim_applied, 1)
  assert.ok(sqlite.prepare("SELECT 1 FROM starter_billing_reviews WHERE reason = 'dispute_post_reclaim_won_review'").get())

  // Partial loss case on separate charge.
  const p2 = await buyAndSettlePack(f, user.context, { sku: 'p100_b', units: 200, amount: 2000, key: 'pr-key-0000000002', paymentRef: 'pay_pr_2' })
  await applyEvent(db, env, 'stripe', 'test', 'evt_part_open', {
    type: 'dispute', payment: 'pay_pr_2', dispute: 'du_part_1', status: 'open', amount: 2000, at: 40_000,
  })
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_active_service_windows WHERE charge_id = ? AND status = ?').get(p2.chargeId, 'disputed').n, 1)

  await applyEvent(db, env, 'stripe', 'test', 'evt_part_lost', {
    type: 'dispute', payment: 'pay_pr_2', dispute: 'du_part_1', status: 'lost', amount: 500, currency: 'USD', at: 50_000,
  })
  const partCharge = sqlite.prepare('SELECT refunded FROM starter_charges WHERE id = ?').get(p2.chargeId) as { refunded: number }
  const partDispute = sqlite.prepare('SELECT reclaim_applied FROM starter_payment_disputes WHERE payment_ref = ?').get('pay_pr_2') as { reclaim_applied: number }
  assert.equal(partCharge.refunded, 0, 'partial loss never flips charge refunded')
  assert.equal(partDispute.reclaim_applied, 0)
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM starter_credit_ledger WHERE batch_id = ? AND action = 'reclaim'").get(p2.chargeId).n, 0)
  // Stays frozen pending human review.
  assert.equal(sqlite.prepare('SELECT status FROM starter_active_service_windows WHERE charge_id = ?').get(p2.chargeId).status, 'disputed')
  assert.ok(sqlite.prepare("SELECT 1 FROM starter_billing_reviews WHERE reason = 'dispute_partial_loss_review'").get())
})

test('parallel active subscription checkout returns 409 subscription_already_active and subscriptionGroup allows OCP coexistence', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  const user = await seedIdentity(sqlite, 'sub-guard')
  const proMonthly = setting({ sku: 'pro-monthly', kind: 'subscription', feature: 'pro', units: 100, amount: 1000, interval: 'monthly', refs: { stripe: 'price_pro_monthly' } })
  const proYearly = setting({ sku: 'pro-yearly', kind: 'subscription', feature: 'pro_y', units: 1200, amount: 10000, interval: 'yearly', refs: { stripe: 'price_pro_yearly' } })
  const addonMonthly = setting({ sku: 'addon-monthly', kind: 'subscription', feature: 'addon', units: 20, amount: 300, interval: 'monthly', subscriptionGroup: 'addons', refs: { stripe: 'price_addon_monthly' } })
  for (const p of [proMonthly, proYearly, addonMonthly]) addCatalogProduct(f, p)

  const first = await checkout(db, env, { stripe: providerDouble }, user.context, 'pro-monthly', 'sub-checkout-key-01', 'en')
  const order = sqlite.prepare('SELECT * FROM starter_orders WHERE id = ?').get(first.order) as unknown as Order
  const starts = now() - 30
  const expires = now() + 30 * 86400
  await applyEvent(db, env, 'stripe', 'test', 'evt_sub_pay_1', {
    type: 'payment',
    order: { id: order.id, proof: await paymentProof(env, order) },
    payment: 'pay_sub_1', cycle: String(starts), subscription: 'sub_ext_1', product: order.product_ref,
    currency: 'USD', amount: 1000, list: 1000, due: 1000, customer: 'cus_sub', starts, expires,
  })
  assert.ok((await entitlements(db, user.context)).subscriptions.includes(order.id))

  await assert.rejects(
    checkout(db, env, { stripe: providerDouble }, user.context, 'pro-monthly', 'sub-checkout-key-02', 'en'),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'subscription_already_active' && 'status' in err && err.status === 409),
  )
  await assert.rejects(
    checkout(db, env, { stripe: providerDouble }, user.context, 'pro-yearly', 'sub-checkout-key-03', 'en'),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'subscription_already_active' && err.status === 409),
  )

  // Different subscriptionGroup coexists cleanly.
  const addonOrder = await checkout(db, env, { stripe: providerDouble }, user.context, 'addon-monthly', 'sub-checkout-key-04', 'en')
  assert.ok(addonOrder.order)

  // Cross-request_key fresh open checkout blocks a second parallel checkout in the same subscriptionGroup.
  const user2 = await seedIdentity(sqlite, 'sub-open-window')
  const openFirst = await checkout(db, env, { stripe: providerDouble }, user2.context, 'pro-monthly', 'open-checkout-key-01', 'en')
  assert.ok(openFirst.order)
  await assert.rejects(
    checkout(db, env, { stripe: providerDouble }, user2.context, 'pro-monthly', 'open-checkout-key-02', 'en'),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'subscription_already_active' && 'status' in err && err.status === 409),
  )
  const states = await listAccountSubscriptionStates(db, user2.context.accountId, 'test')
  const openConflict = findSubscriptionConflict(states, { sku: 'pro-yearly', mode: 'checkout', catalogProducts: [proMonthly, proYearly, addonMonthly] })
  assert.equal(openConflict?.kind, 'open_checkout')
  // Expired open checkout (older than OPEN_CHECKOUT_WINDOW_SECONDS) no longer blocks.
  sqlite.prepare('UPDATE starter_orders SET created = ? WHERE id = ?').run(now() - OPEN_CHECKOUT_WINDOW_SECONDS - 5, openFirst.order)
  const afterExpiry = await checkout(db, env, { stripe: providerDouble }, user2.context, 'pro-monthly', 'open-checkout-key-03', 'en')
  assert.ok(afterExpiry.order)
})

test('Waffo, Dodo, and Stripe adapters parse dispute webhooks accurately and full HTTP callbacks apply them', async t => {
  // 1. Waffo: chargeback.filed parsed with disputedAmount; customer ticket dispute.* ignored.
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const store = 'STO_' + 'S'.repeat(22)
  const wAdapter = waffoAdapter('test', 'MER_' + 'M'.repeat(22), privatePem, store, publicPem)

  const waffoBody = (eventType: string, eventId: string, data: Record<string, unknown>) =>
    JSON.stringify({
      eventType, eventId, mode: 'test', storeId: store,
      timestamp: new Date('2026-05-01T10:00:00.123Z').toISOString(),
      data,
    })
  const wReq = (raw: string) => {
    const stamp = Date.now()
    return new Request(origin + '/api/commerce/webhooks/waffo', {
      method: 'POST',
      body: raw,
      headers: { 'X-Waffo-Signature': 't=' + stamp + ',v1=' + sign('RSA-SHA256', Buffer.from(stamp + '.' + raw), privateKey).toString('base64') },
    })
  }

  const cbRaw = waffoBody('chargeback.filed', 'CHB_1-1001', {
    paymentId: 'pay_waffo_1', currency: 'USD', orderId: 'ORD_w1',
    chargeback: { chargebackId: 'CHB_1', status: 'NEEDS_RESPONSE', lifeCycle: 'FIRST_CYCLE', disputedAmount: '29.00', currency: 'USD' },
  })
  const cbParsed = await wAdapter.read(wReq(cbRaw), cbRaw)
  assert.equal(cbParsed.event?.type, 'dispute')
  if (cbParsed.event?.type === 'dispute') {
    assert.equal(cbParsed.event.status, 'open')
    assert.equal(cbParsed.event.amount, 2900)
    assert.equal(cbParsed.event.dispute, 'CHB_1')
    assert.equal(cbParsed.event.payment, 'pay_waffo_1')
  }

  const ticketRaw = waffoBody('dispute.created', 'DSP_1-1', { dispute: { disputeId: 'DSP_1', status: 'open' } })
  const ticketParsed = await wAdapter.read(wReq(ticketRaw), ticketRaw)
  assert.equal(ticketParsed.event, undefined, 'Waffo dispute.* customer service tickets never become financial disputes')

  for (const [rawStatus, expected] of [['WON', 'won'], ['Withdrawn', 'won'], ['LOST', 'lost'], ['Accepted', 'lost'], ['Expired', 'lost'], ['SOMETHING_NEW', 'open']] as const) {
    const raw = waffoBody('chargeback.updated', 'CHB_2-' + rawStatus, {
      paymentId: 'pay_waffo_1', currency: 'USD',
      chargeback: { chargebackId: 'CHB_2', status: rawStatus, lifeCycle: 'SECOND_CYCLE', disputedAmount: '29.00', currency: 'USD' },
    })
    const parsed = await wAdapter.read(wReq(raw), raw)
    assert.equal(parsed.event?.type === 'dispute' ? parsed.event.status : null, expected, rawStatus)
  }

  // 2. Dodo: string amount parsed safely and all 7 official dispute_status values mapped.
  const dodoKey = Buffer.alloc(32, 27)
  const dSecret = 'whsec_' + dodoKey.toString('base64')
  const dodo = dodoAdapter('test', 'api_key', dSecret, 'biz_1', fixture().env)
  const dodoRead = async (eventType: string, data: Record<string, unknown>) => {
    const raw = JSON.stringify({ business_id: 'biz_1', type: eventType, timestamp: '2026-05-01T10:00:01Z', data })
    const stamp = now()
    const id = 'msg_' + eventType.replaceAll('.', '_') + '_' + Math.random().toString(36).slice(2, 8)
    const sig = createHmac('sha256', dodoKey).update(`${id}.${stamp}.${raw}`).digest('base64')
    return dodo.read(new Request(origin + '/api/commerce/webhooks/dodo', {
      method: 'POST', body: raw,
      headers: { 'webhook-id': id, 'webhook-timestamp': String(stamp), 'webhook-signature': 'v1,' + sig },
    }), raw)
  }

  for (const [ds, expected] of [
    ['dispute_opened', 'open'], ['dispute_challenged', 'open'], ['dispute_won', 'won'],
    ['dispute_cancelled', 'won'], ['dispute_accepted', 'lost'], ['dispute_lost', 'lost'], ['dispute_expired', 'lost'],
  ] as const) {
    const eventType = 'dispute.' + ds.slice('dispute_'.length)
    const parsed = await dodoRead(eventType, {
      dispute_id: 'dp_' + ds, payment_id: 'pay_dodo_1', amount: '1999', currency: 'usd', dispute_status: ds, dispute_stage: 'dispute',
    })
    assert.equal(parsed.event?.type, 'dispute')
    if (parsed.event?.type === 'dispute') {
      assert.equal(parsed.event.status, expected, ds)
      assert.equal(parsed.event.amount, 1999, 'string amount must never become NaN')
      assert.ok(!Number.isNaN(parsed.event.amount))
    }
  }

  // 3. Stripe: charge.dispute.closed uses dispute.status (closed != lost), warnings have stage='warning', payment_intent null fallback.
  const signingKey = 'whsec_stripe_disp'
  const stripe = stripeAdapter('test', 'sk_test_disp', signingKey)
  const stripeRead = async (type: string, objData: Record<string, unknown>, created = 1_780_000_000) => {
    const raw = JSON.stringify({ id: 'evt_' + Math.random().toString(36).slice(2), type, created, livemode: false, data: { object: objData } })
    const stamp = now()
    return stripe.read(new Request(origin + '/api/commerce/webhooks/stripe', {
      method: 'POST', body: raw,
      headers: { 'Stripe-Signature': `t=${stamp},v1=${createHmac('sha256', signingKey).update(stamp + '.' + raw).digest('hex')}` },
    }), raw)
  }

  const closedWon = await stripeRead('charge.dispute.closed', { id: 'du_s1', payment_intent: 'pi_s1', amount: 1500, currency: 'usd', status: 'won' })
  assert.equal(closedWon.event?.type === 'dispute' ? closedWon.event.status : null, 'won')
  assert.equal(closedWon.event?.type === 'dispute' ? closedWon.event.amount : null, 1500)

  const closedLost = await stripeRead('charge.dispute.closed', { id: 'du_s2', payment_intent: 'pi_s1', amount: 1500, currency: 'usd', status: 'lost' })
  assert.equal(closedLost.event?.type === 'dispute' ? closedLost.event.status : null, 'lost')

  for (const warningStatus of ['warning_needs_response', 'warning_under_review', 'warning_closed']) {
    const w = await stripeRead('charge.dispute.updated', { id: 'du_w', payment_intent: 'pi_s1', amount: 1500, currency: 'usd', status: warningStatus })
    assert.equal(w.event?.type === 'dispute' ? w.event.stage : null, 'warning')
  }

  // Full Stripe HTTP webhook flow with payment_intent null (fetch charge to resolve payment_intent) and mock fetch.
  const f = fixture()
  const user = await seedIdentity(f.sqlite, 'stripe-http-disp')
  const pack = await buyAndSettlePack(f, user.context, { sku: 'pack100', units: 100, amount: 1000, key: 'stripe-disp-key-01', paymentRef: 'pi_stripe_disp_1' })
  assert.equal(pack.chargeId.length > 0, true)

  t.mock.method(globalThis, 'fetch', async (target: string | URL | Request) => {
    const url = String(target)
    if (url.includes('/v1/charges/ch_stripe_disp_1')) {
      return Response.json({ id: 'ch_stripe_disp_1', payment_intent: 'pi_stripe_disp_1' })
    }
    throw new Error('unexpected fetch ' + url)
  })

  Object.assign(f.env, {
    STRIPE_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_disp', STRIPE_WEBHOOK_SECRET: signingKey,
  })
  const deliverStripe = async (type: string, objData: Record<string, unknown>, created: number) => {
    const raw = JSON.stringify({ id: 'evt_stripe_' + created, type, created, livemode: false, data: { object: objData } })
    const stamp = now()
    return commerce(new Request(origin + '/api/commerce/webhooks/stripe', {
      method: 'POST', body: raw,
      headers: { 'Stripe-Signature': `t=${stamp},v1=${createHmac('sha256', signingKey).update(stamp + '.' + raw).digest('hex')}` },
    }), f.env)
  }

  const openRes = await deliverStripe('charge.dispute.created', {
    id: 'du_http_1', payment_intent: null, charge: 'ch_stripe_disp_1', amount: 1000, currency: 'usd', status: 'needs_response',
    evidence_details: { due_by: now() + 86400 * 5 },
  }, 1_800_000_000)
  assert.equal(openRes.status, 200)
  assert.equal((await entitlements(f.db, user.context)).units, 0)
  const dashOpen = await commerce(request('dashboard', undefined, user.cookie), f.env)
  assert.equal(dashOpen.status, 200)
  const dashBody = await dashOpen.json()
  assert.equal(dashBody.frozenDisputeCredits, 100)
  assert.equal(dashBody.openDisputes.length, 1)
  assert.equal(dashBody.openDisputes[0].disputeRef, 'du_http_1')

  const wonRes = await deliverStripe('charge.dispute.closed', {
    id: 'du_http_1', payment_intent: null, charge: 'ch_stripe_disp_1', amount: 1000, currency: 'usd', status: 'won',
  }, 1_800_000_100)
  assert.equal(wonRes.status, 200)
  assert.equal((await entitlements(f.db, user.context)).units, 100)
})

test('Admin dispute operations list/get/note never mutate upstream status and reviews.list is enriched', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  const user = await seedIdentity(sqlite, 'admin-disp-dto')
  await buyAndSettlePack(f, user.context, { sku: 'p100', units: 100, amount: 1000, key: 'adm-disp-key-001', paymentRef: 'pay_adm_disp_1' })
  await applyEvent(db, env, 'stripe', 'test', 'evt_adm_d_open', {
    type: 'dispute', payment: 'pay_adm_disp_1', dispute: 'du_adm_1', status: 'open', amount: 1000, currency: 'USD', at: 10_000,
  })

  const registry = createAdminOperationRegistry([...commerceAdminOperations])
  const principal = {
    kind: 'human_owner', actorId: 'owner:test', userId: user.context.userId, roles: ['super_admin'],
    capabilities: new Set(['*']), authMethod: 'account_session', isEnvOwner: true,
  } as const
  const ctx = {
    requestId: 'req-1', principal, channel: 'web', env, db, environment: 'test', origin, nowEpoch: now(),
  } as unknown as AdminExecutionContext

  const listSpec = registry.get('reviews.dispute.list')
  const getSpec = registry.get('reviews.dispute.get')
  const noteSpec = registry.get('reviews.dispute.note')
  assert.ok(listSpec && getSpec && noteSpec)

  const { output: listRes } = await listSpec!.parseAndRun({ status: 'open' }, ctx) as unknown as { output: { items: Array<{ disputeRef: string }>; disputeCounts: { open: number } } }
  assert.equal(listRes.disputeCounts.open, 1)
  assert.equal(listRes.items[0]!.disputeRef, 'du_adm_1')

  // Note spec input schema strictly rejects attempts to mutate upstream status.
  await assert.rejects(
    noteSpec!.parseAndRun({ disputeRef: 'du_adm_1', note: 'contacted bank', status: 'won' }, ctx),
    /unknown_field|Unexpected field/,
  )

  const { output: noteOut } = await noteSpec!.parseAndRun({ disputeRef: 'du_adm_1', note: 'Internal case: evidence submitted' }, ctx) as unknown as { output: { dispute: { adminNote: string; status: string } } }
  assert.equal(noteOut.dispute.adminNote, 'Internal case: evidence submitted')
  assert.equal(noteOut.dispute.status, 'open')

  const { output: getOut } = await getSpec!.parseAndRun({ disputeRef: 'du_adm_1' }, ctx) as unknown as { output: { dispute: { status: string; disputeRef: string } } }
  assert.equal(getOut.dispute.status, 'open')

  // Enriched reviews.list carries disputeCounts and nested dispute DTO.
  const { listAdminReviews } = await import('../../src/commerce/admin-service.ts')
  const reviewsList = await listAdminReviews(db as never, 'test', { status: 'all' })
  assert.ok(reviewsList.disputeCounts.open >= 1)
  const enrichedItem = reviewsList.items.find(item => item.dispute !== null)
  assert.ok(enrichedItem)
})

test('P2 dispute & refund hardenings: accurate onReviewCreated reason, literal LIKE search, and non-schema D1 errors rethrown', async t => {
  const f = fixture()
  const { db, env, sqlite } = f
  const user = await seedIdentity(sqlite, 'p2-harden')
  const reviewReasons: Array<{ eventRef: string; reason: string }> = []
  const unregister = registerPaymentLifecycleHooks({
    id: 'test-dispute-review-reason',
    onReviewCreated(ev) {
      reviewReasons.push({ eventRef: ev.eventRef, reason: ev.reason })
    },
  })
  t.after(unregister)

  // 1. Shortfall lost emits 'dispute_shortfall' to onReviewCreated; clean lost emits 'dispute_lost'.
  await buyAndSettlePack(f, user.context, { sku: 'sf100', units: 100, amount: 1000, key: 'p2-sf-key-000001', paymentRef: 'pay_sf_1' })
  spendCredits(sqlite, user.context.accountId, 40, 'p2-spend-sf')
  await applyEvent(db, env, 'stripe', 'test', 'evt_sf_lost', {
    type: 'dispute', payment: 'pay_sf_1', dispute: 'dp_sf_100_a', status: 'lost', amount: 1000, currency: 'USD', at: 20_000,
  })
  assert.equal(reviewReasons.find(r => r.eventRef === 'evt_sf_lost')?.reason, 'dispute_shortfall')

  await buyAndSettlePack(f, user.context, { sku: 'cl100', units: 100, amount: 1000, key: 'p2-cl-key-000001', paymentRef: 'pay_cl_1' })
  await applyEvent(db, env, 'stripe', 'test', 'evt_cl_lost', {
    type: 'dispute', payment: 'pay_cl_1', dispute: 'dp_cl_plain', status: 'lost', amount: 1000, currency: 'USD', at: 20_001,
  })
  assert.equal(reviewReasons.find(r => r.eventRef === 'evt_cl_lost')?.reason, 'dispute_lost')

  // 2. Literal LIKE search: '%', '_', and '\' must not act as wildcards.
  const pctWildcard = await listAdminDisputes(db as never, 'test', { search: '%' })
  assert.equal(pctWildcard.items.length, 0)
  const underLiteral = await listAdminDisputes(db as never, 'test', { search: 'dp_sf_100_' })
  assert.deepEqual(underLiteral.items.map(i => i.disputeRef), ['dp_sf_100_a'])
  const backslashLiteral = await listAdminDisputes(db as never, 'test', { search: '\\' })
  assert.equal(backslashLiteral.items.length, 0)
  // Also insert a synthetic row containing literal '%' to prove escaped '%' matches only that row.
  sqlite.prepare(
    `INSERT INTO starter_payment_disputes(
      provider, environment, payment_ref, dispute_ref, status, upstream_at_ms, source_event_ref, created_at, updated_at
    ) VALUES ('stripe', 'test', 'pay_pct_lit', 'dp_100%_lit', 'open', 20002, 'evt_pct_lit', 20002, 20002)`,
  ).run()
  const pctExact = await listAdminDisputes(db as never, 'test', { search: '100%' })
  assert.deepEqual(pctExact.items.map(i => i.disputeRef), ['dp_100%_lit'])
  const pctNoMatch = await listAdminDisputes(db as never, 'test', { search: '100X' })
  assert.equal(pctNoMatch.items.length, 0)

  // 3. executeProactiveRefund rethrows real D1 failures instead of swallowing them in dispute precheck.
  const packed = await buyAndSettlePack(f, user.context, { sku: 'rf100', units: 100, amount: 1000, key: 'p2-rf-key-000001', paymentRef: 'pay_rf_err' })
  const faultyDb = {
    prepare(query: string) {
      if (query.includes('FROM starter_payment_disputes')) {
        return {
          bind() {
            return {
              async first() {
                throw new Error('D1_ERROR: internal timeout')
              },
            }
          },
        }
      }
      return db.prepare(query)
    },
    batch: db.batch.bind(db),
  }
  await assert.rejects(
    executeProactiveRefund(
      faultyDb as never,
      env,
      'test',
      { stripe: refundDouble },
      { kind: 'human_owner', actorId: 'owner:test', userId: user.context.userId, roles: ['super_admin'], capabilities: new Set(['*']), authMethod: 'account_session', isEnvOwner: true },
      { orderId: packed.order.id, reason: 'Check D1 error propagation' },
    ),
    /D1_ERROR: internal timeout/,
  )
})
