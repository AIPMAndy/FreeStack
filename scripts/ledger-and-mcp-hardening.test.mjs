import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fixture, origin, seedIdentity, setting } from '../modules/commerce/commerce/tests/fixture.ts'

const rootSrc = new URL('../template/src/', import.meta.url)
const hooks = registerHooks({
  resolve(id, context, next) {
    const parent = context.parentURL ?? ''
    if (parent.includes('/modules/commerce/src/commerce/') || parent.includes('/modules/marketing/src/marketing/')) {
      const m = /^(?:\.\.\/)+((?:admin|kernel|lib|media)\/.+)$/.exec(id)
      if (m) {
        return { url: new URL(m[1], rootSrc).href, shortCircuit: true }
      }
    }
    if (parent.includes('/modules/commerce/src/commerce/') && id === '../server') {
      return { url: new URL('server.ts', rootSrc).href, shortCircuit: true }
    }
    if (id.endsWith('/providers/waffo.ts') || (parent.endsWith('/providers/index.ts') && id === './waffo.ts')) {
      return {
        url: 'data:text/javascript,export function waffoAdapter() { return { id: "waffo-stub" }; }',
        shortCircuit: true,
      }
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url.endsWith('?raw')) {
      return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')) }
    }
    return next(url, context)
  },
})

const accounts = await import('../modules/commerce/src/commerce/accounts.ts')
const { applyEvent, paymentProof, registerPaymentLifecycleHooks } = await import('../modules/commerce/src/commerce/billing.ts')
const { executeProactiveRefund } = await import('../modules/commerce/src/commerce/refund-claim.ts')
const { adminSetUserPassword } = await import('../modules/commerce/src/commerce/admin-service.ts')
const { grantPlanToAccount } = await import('../modules/commerce/src/commerce/direct-grant.ts')
const { createRedeemBatch, revokeRedeemRecord, toggleRedeemCodeStatus } = await import('../modules/commerce/src/commerce/redeem.ts')
const { unassignUserRole } = await import('../template/src/admin/rbac.ts')
const { issueAdminConfirmToken } = await import('../template/src/admin/auth.ts')
const { createAdminAgent, issueAgentKey, revokeAgentKey } = await import('../template/src/admin/control-plane/owner-plane.ts')
const { executeAdminControlPlane } = await import('../template/src/admin/control-plane/executor.ts')
const { evaluateOperationPolicy, resolveAgentCapabilityWhitelist } = await import('../template/src/admin/control-plane/policy.ts')
const { handleOwnerControlPlaneRequest } = await import('../template/src/admin/control-plane/http.ts')
const { handleAdminApiRequest } = await import('../template/src/admin/control-plane/http-adapter.ts')
const { createAdminOperationRegistry } = await import('../template/src/admin/operations/index.ts')
const { defineAdminOperation } = await import('../template/src/admin/control-plane/contracts.ts')
const { queryMergedTimeline } = await import('../template/src/admin/timeline.ts')
const { runStdioMcpBridge, callOperation } = await import('../template/src/admin/control-plane/skill-assets/admin-client.mjs')
const { commerceAdminOperations } = await import('../modules/commerce/src/commerce/admin-operations.ts')
const { marketingAdminOperations } = await import('../modules/marketing/src/marketing/admin-operations.ts')
const { strictObject } = await import('../template/src/admin/control-plane/schema.ts')
hooks.deregister()

const ownerPrincipal = {
  kind: 'human_owner',
  actorId: 'owner:root',
  userId: 'root-user',
  roles: ['super_admin'],
  capabilities: new Set(['*']),
  authMethod: 'account_session',
  isEnvOwner: true,
}

function buildRegistry() {
  return createAdminOperationRegistry([...commerceAdminOperations, ...marketingAdminOperations])
}

async function seedOwnerSession(f, email = 'owner@example.test') {
  const id = await seedIdentity(f.sqlite, 'owner-' + crypto.randomUUID().slice(0, 8))
  const fp = await accounts.emailFingerprint(f.env, email)
  f.sqlite.prepare('UPDATE starter_users SET login_hash = ?, email_verified = 1 WHERE id = ?').run(fp, id.context.userId)
  return { ...id, email, actorId: `owner:${id.context.userId}` }
}

test('A1 Waffo-style proactive refund and subsequent webhook converge to one applied refund row and one reclaim ledger entry', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'waffo-refund')
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created)
       VALUES ('wo1', ?, ?, 'rk-w1', 'waffo', 'test', 'pack', 'prod', 'pack', 100, 5000, 'USD', 'paid', unixepoch())`,
    )
    .run(u.context.accountId, u.context.userId)
  f.sqlite
    .prepare(
      `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, units)
       VALUES ('wc1', 'wo1', 'waffo', 'test', 'wpay1', 'one', 5000, 'USD', 100)`,
    )
    .run()
  f.sqlite.prepare('INSERT INTO starter_credit_batches(id, account_id, units, starts) VALUES (?, ?, 100, unixepoch() - 10)').run('wc1', u.context.accountId)

  const fakeWaffo = { refund: async () => ({ refundRef: 'starter-refund-wc1', status: 'succeeded' }) }
  const first = await executeProactiveRefund(f.db, f.env, 'test', { waffo: fakeWaffo }, ownerPrincipal, { orderId: 'wo1', reason: 'Owner full refund' })
  assert.equal(first.status, 'succeeded')
  assert.equal(first.reclaimedUnits, 100)

  // Simulate asynchronous webhook carrying an entity eventId instead of the refund ticket merchant external id.
  await applyEvent(f.db, f.env, 'waffo', 'test', 'refund.succeeded:evt_after_1', {
    type: 'refund',
    refund: 'evt_after_1',
    payment: 'wpay1',
    currency: 'USD',
    amount: 5000,
    full: true,
  })

  const refundRows = f.sqlite.prepare("SELECT status FROM starter_refunds WHERE payment_ref = 'wpay1'").all()
  assert.equal(refundRows.length, 1, 'duplicate webhook must not create a second refund row')
  assert.equal(refundRows[0].status, 'applied')
  const reclaimRows = f.sqlite.prepare("SELECT units FROM starter_credit_ledger WHERE batch_id = 'wc1' AND action = 'reclaim'").all()
  assert.equal(reclaimRows.length, 1)
  assert.equal(reclaimRows[0].units, 100)
})

test('A2/A3 payment lifecycle hooks fire only on real settlement, real refund application, and unique reviews', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'hooks-user')
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created)
       VALUES ('ho1', ?, ?, 'rk-h1', 'stripe', 'test', 'pack1', 'price_pack', 'pack', 10, 1000, 'USD', 'open', unixepoch())`,
    )
    .run(u.context.accountId, u.context.userId)
  const orderRow = f.sqlite.prepare("SELECT * FROM starter_orders WHERE id = 'ho1'").get()
  const proof = await paymentProof(f.env, orderRow)

  let settled = 0
  let refunded = 0
  const reviews = []
  const unsub = registerPaymentLifecycleHooks({
    onChargeSettled() { settled += 1 },
    onChargeRefunded() { refunded += 1 },
    onReviewCreated(e) { reviews.push(e.reason) },
  })
  try {
    const payEv = { type: 'payment', order: { id: 'ho1', proof }, payment: 'pi_hook_1', cycle: 'one', product: 'price_pack', currency: 'USD', amount: 1000, list: 1000, due: 1000 }
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_pay_1', payEv)
    // New eventId for an already-recorded payment_ref must not emit a second onChargeSettled.
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_pay_resend_2', payEv)
    assert.equal(settled, 1)
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_charges WHERE payment_ref = 'pi_hook_1'").get().n, 1)

    // Partial refund stays in review: onReviewCreated fires, onChargeRefunded does NOT.
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_ref_part', { type: 'refund', refund: 're_part', payment: 'pi_hook_1', currency: 'USD', amount: 400, full: false })
    assert.equal(refunded, 0)
    assert.ok(reviews.includes('refund_requires_review'))

    // Full refund applies once; later duplicate webhook with new refund ref does not double-notify.
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_ref_full', { type: 'refund', refund: 're_full', payment: 'pi_hook_1', currency: 'USD', amount: 1000, full: true })
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_ref_dup', { type: 'refund', refund: 're_other', payment: 'pi_hook_1', currency: 'USD', amount: 1000, full: true })
    assert.equal(refunded, 1)
  } finally {
    unsub()
  }
})

test('A4 direct grant extends after same-SKU redeem window without overlap and requestId is idempotent', async () => {
  const f = fixture()
  f.env.COMMERCE_REDEEM_ENABLED = 'true'
  f.env.COMMERCE_CATALOG = JSON.stringify({
    defaultProvider: 'stripe',
    products: [
      { sku: 'pro-m', kind: 'subscription', amount: 1000, currency: 'USD', units: 50, interval: 'monthly', refs: { stripe: 'price_pro' } },
      setting({ sku: 'pack-c', kind: 'pack', amount: 500, units: 100 }),
    ],
  })
  const u = await seedIdentity(f.sqlite, 'grant-redeem')
  const nowSec = Math.floor(Date.now() / 1000)
  f.sqlite
    .prepare(
      `INSERT INTO starter_redeem_batches(batch_no, name, kind, credits, plan_sku, duration_days, total_codes, prefix, status, environment, created_by, created_at, updated_at)
       VALUES ('B-SUB', 'Sub code', 'subscription', 0, 'pro-m', 30, 1, 'SUB', 'active', 'test', 'owner', ?, ?)`,
    )
    .run(nowSec, nowSec)
  f.sqlite.prepare("INSERT INTO starter_redeem_codes(code, batch_no, status, created_at) VALUES ('SUB-CODE1', 'B-SUB', 'available', ?)").run(nowSec)

  const { redeemCodeForAccount } = await import('../modules/commerce/src/commerce/redeem.ts')
  const r = await redeemCodeForAccount(f.db, f.env, u.context, 'SUB-CODE1')
  const g = await grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, { accountId: u.context.accountId, sku: 'pro-m', periods: 1, reason: 'Extend after redeem' })
  assert.equal(g.startsAt, r.periodExpires, 'direct grant starts after redeem window end')
  const overlap = f.sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM starter_active_service_windows a
        JOIN starter_active_service_windows b ON a.id < b.id
       WHERE a.status = 'active' AND b.status = 'active'
         AND a.starts_at < b.expires_at AND b.starts_at < a.expires_at
         AND a.order_id IN (SELECT id FROM starter_orders WHERE account_id = ?)`,
    )
    .get(u.context.accountId)
  assert.equal(overlap.n, 0, 'no overlapping active service windows on the account')

  // Same requestId pack grant returns idempotent replay without duplicating orders or credits.
  const [p1, p2] = await Promise.all([
    grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, { accountId: u.context.accountId, sku: 'pack-c', periods: 1, reason: 'Gift', requestId: 'req-idem-pack-001' }),
    grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, { accountId: u.context.accountId, sku: 'pack-c', periods: 1, reason: 'Gift', requestId: 'req-idem-pack-001' }),
  ])
  assert.equal(p1.orderId, p2.orderId)
  const ordCount = f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_orders WHERE provider = 'admin' AND sku = 'pack-c' AND account_id = ?").get(u.context.accountId).n
  assert.equal(ordCount, 1)
})

test('A5/A6 chain shift closes period vacuum on revoking earlier unused redemption and input normalization works end-to-end', async () => {
  const f = fixture()
  f.env.COMMERCE_REDEEM_ENABLED = 'true'
  f.env.COMMERCE_CATALOG = JSON.stringify({
    defaultProvider: 'stripe',
    products: [{ sku: 'pro-m', kind: 'subscription', amount: 1000, currency: 'USD', units: 50, interval: 'monthly', refs: { stripe: 'price_pro' } }],
  })
  const u = await seedIdentity(f.sqlite, 'chain-clean')
  const nowSec = 1_800_000_000
  const b1 = await createRedeemBatch(f.db, f.env, 'test', ownerPrincipal, { name: 'C1', kind: 'subscription', planSku: 'pro-m', durationDays: 30, totalCodes: 1 })
  const b2 = await createRedeemBatch(f.db, f.env, 'test', ownerPrincipal, { name: 'C2', kind: 'subscription', planSku: 'pro-m', durationDays: 30, totalCodes: 1 })
  const { redeemCodeForAccount } = await import('../modules/commerce/src/commerce/redeem.ts')

  // A separate account with an active external paid same-SKU subscription is rejected with redeem_paid_subscription_conflict.
  const paidUser = await seedIdentity(f.sqlite, 'paid-conflict-user')
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created, subscription_ref, subscription_status)
       VALUES ('paid-sub-ord', ?, ?, 'rk-paid-sub', 'stripe', 'test', 'pro-m', 'price_pro', 'subscription', 50, 1000, 'USD', 'paid', ?, 'sub_paid_1', 'active')`,
    )
    .run(paidUser.context.accountId, paidUser.context.userId, nowSec - 50)
  f.sqlite
    .prepare(
      `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, units, subscription_ref)
       VALUES ('paid-sub-chg', 'paid-sub-ord', 'stripe', 'test', 'pi_paid_sub', 'c1', 1000, 'USD', 50, 'sub_paid_1')`,
    )
    .run()
  f.sqlite
    .prepare(
      `INSERT INTO starter_active_service_windows(id, order_id, charge_id, cycle_ref, starts_at, expires_at, status, created_at)
       VALUES ('paid-sub-win', 'paid-sub-ord', 'paid-sub-chg', 'c1', ?, ?, 'active', ?)`,
    )
    .run(nowSec - 50, nowSec + 30 * 86400, nowSec)

  const paidCodeBatch = await createRedeemBatch(f.db, f.env, 'test', ownerPrincipal, { name: 'PC', kind: 'subscription', planSku: 'pro-m', durationDays: 30, totalCodes: 1 })
  await assert.rejects(
    redeemCodeForAccount(f.db, f.env, paidUser.context, paidCodeBatch.codes[0], nowSec),
    err => err && err.status === 409 && err.code === 'redeem_paid_subscription_conflict',
  )

  const codePlain = b1.codes[0]
  const spaced = codePlain.slice(0, 2).toLowerCase() + '  ' + codePlain.slice(2).replaceAll('-', ' ')
  const r1 = await redeemCodeForAccount(f.db, f.env, u.context, spaced, nowSec)
  assert.equal(r1.code, codePlain)
  const r2 = await redeemCodeForAccount(f.db, f.env, u.context, b2.codes[0], nowSec + 10)
  assert.equal(r2.periodStarts, r1.periodExpires)

  // Also grant a direct same-SKU pack/plan after redeem chain? Different order chain window:
  // Verify revoking r1 (unused W1) pulls r2 window W2 left so there is zero blackout gap starting at nowSec.
  const rev = await revokeRedeemRecord(f.db, 'test', ownerPrincipal, { recordId: r1.recordId, reason: 'Revoke first unused segment' }, nowSec + 60)
  assert.equal(rev.stoppedOnInUseWindow, false)

  const activeWins = f.sqlite
    .prepare("SELECT starts_at AS startsAt, expires_at AS expiresAt FROM starter_active_service_windows WHERE order_id = (SELECT order_id FROM starter_redeem_records WHERE id = ?) AND status = 'active' ORDER BY starts_at ASC")
    .all(r2.recordId)
  assert.equal(activeWins.length, 1)
  assert.equal(activeWins[0].startsAt, r2.periodStarts - (r1.periodExpires - r1.periodStarts), 'W2 shifted left by revoked segment duration')
  assert.equal(activeWins[0].startsAt, nowSec, 'shifted window starts immediately at nowSec (no 30-day blackout)')

  // Toggle status via spaced/no-hyphen input also resolves canonical code.
  const b3 = await createRedeemBatch(f.db, f.env, 'test', ownerPrincipal, { name: 'C3', kind: 'credits', credits: 20, totalCodes: 1, prefix: 'TOG' })
  const tog = await toggleRedeemCodeStatus(f.db, 'test', ownerPrincipal, { code: b3.codes[0].toLowerCase().replaceAll('-', ' '), enabled: false }, nowSec)
  assert.equal(tog.ok, true)
  assert.equal(tog.status, 'disabled')
})

test('B2 admin password set clears reset tokens and rejects google-only accounts with 409 password_identity_missing', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'pw-user')
  f.sqlite.prepare("INSERT INTO starter_password_resets(token_hash, user_id, expires) VALUES ('tok_reset_old', ?, unixepoch() + 900)").run(u.context.userId)
  await adminSetUserPassword(f.db, ownerPrincipal, { userId: u.context.userId, newPassword: 'NewStrongPass99', reason: 'Admin rescue' })
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_password_resets WHERE user_id = ?').get(u.context.userId).n, 0)

  f.sqlite.prepare("UPDATE starter_users SET login_hash = 'google:only-subject-hash' WHERE id = ?").run(u.context.userId)
  await assert.rejects(
    adminSetUserPassword(f.db, ownerPrincipal, { userId: u.context.userId, newPassword: 'AnotherPass99', reason: 'Should fail' }),
    err => err && err.status === 409 && err.code === 'password_identity_missing',
  )
})

test('B5 Last-Owner BEFORE DELETE trigger protects sole owner even via direct SQL and same-role 2-member rules', async () => {
  const f = fixture()
  const u1 = await seedIdentity(f.sqlite, 'sa-1')
  const u2 = await seedIdentity(f.sqlite, 'sa-2')
  f.sqlite.prepare("INSERT INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at) VALUES (?, 'role_super_admin', 't', unixepoch())").run(u1.context.userId)
  f.sqlite.prepare("INSERT INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at) VALUES (?, 'role_super_admin', 't', unixepoch())").run(u2.context.userId)

  // 2 members sharing super_admin: removing one is allowed (same role_id is NOT excluded from remaining count).
  await unassignUserRole(f.db, ownerPrincipal, { userId: u1.context.userId, roleId: 'role_super_admin' })
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_admin_user_roles WHERE role_id = 'role_super_admin'").get().n, 1)

  // Removing the last member via raw SQL is blocked by DB trigger.
  assert.throws(
    () => f.sqlite.prepare("DELETE FROM starter_admin_user_roles WHERE user_id = ? AND role_id = 'role_super_admin'").run(u2.context.userId),
    /last_owner_protected/,
  )
  // Removing via API maps to clean 409 last_owner_protected (not 500).
  await assert.rejects(
    unassignUserRole(f.db, ownerPrincipal, { userId: u2.context.userId, roleId: 'role_super_admin' }, undefined, f.env),
    err => err && err.status === 409 && err.code === 'last_owner_protected',
  )

  // Non-super role bindings are unaffected by the trigger.
  f.sqlite.prepare("INSERT INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at) VALUES (?, 'role_support', 't', unixepoch())").run(u2.context.userId)
  f.sqlite.prepare("DELETE FROM starter_admin_user_roles WHERE user_id = ? AND role_id = 'role_support'").run(u2.context.userId)
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_admin_user_roles WHERE role_id = 'role_support'").get().n, 0)

  // Sole owner holding two active '*' roles can drop one redundant role, while dropping the remaining one is blocked.
  f.sqlite.prepare("INSERT INTO starter_admin_roles(id, code, name, description, is_system, status, created_at, updated_at) VALUES ('role_owner_backup', 'owner_backup', 'Owner Backup', '', 0, 'active', unixepoch(), unixepoch())").run()
  f.sqlite.prepare("INSERT INTO starter_admin_role_permissions(role_id, permission_code) VALUES ('role_owner_backup', '*')").run()
  f.sqlite.prepare("INSERT INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at) VALUES (?, 'role_owner_backup', 't', unixepoch())").run(u2.context.userId)
  f.sqlite.prepare("DELETE FROM starter_admin_user_roles WHERE user_id = ? AND role_id = 'role_super_admin'").run(u2.context.userId)
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_admin_user_roles WHERE user_id = ? AND role_id = 'role_owner_backup'").get(u2.context.userId).n, 1)
  assert.throws(
    () => f.sqlite.prepare("DELETE FROM starter_admin_user_roles WHERE user_id = ? AND role_id = 'role_owner_backup'").run(u2.context.userId),
    /last_owner_protected/,
  )

  // Unassigning an inactive '*' role is always permitted because it cannot reduce active owners.
  f.sqlite.prepare("INSERT INTO starter_admin_roles(id, code, name, description, is_system, status, created_at, updated_at) VALUES ('role_owner_inactive', 'owner_inactive', 'Owner Inactive', '', 0, 'inactive', unixepoch(), unixepoch())").run()
  f.sqlite.prepare("INSERT INTO starter_admin_role_permissions(role_id, permission_code) VALUES ('role_owner_inactive', '*')").run()
  f.sqlite.prepare("INSERT INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at) VALUES (?, 'role_owner_inactive', 't', unixepoch())").run(u2.context.userId)
  f.sqlite.prepare("DELETE FROM starter_admin_user_roles WHERE user_id = ? AND role_id = 'role_owner_inactive'").run(u2.context.userId)
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_admin_user_roles WHERE role_id = 'role_owner_inactive'").get().n, 0)
})

test('B3/B4 waitlist.export is POST write, paginates beyond 200 rows, audits metadata only, and enforces confirm token', async () => {
  const f = fixture()
  f.sqlite.exec(readFileSync(new URL('../modules/marketing/marketing/migrations/0001_waitlist.sql', import.meta.url), 'utf8'))
  const owner = await seedOwnerSession(f)
  const env = { ...f.env, DEMO_MODE: 'false', A7S_ADMIN_AUTH: 'account', A7S_OWNER_EMAIL: owner.email }

  for (let i = 0; i < 205; i += 1) {
    f.sqlite
      .prepare('INSERT INTO starter_marketing_waitlist(email_hash, email, source, locale, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('hash-' + i, `lead${i}@example.test`, i === 0 ? '=FORMULA' : 'landing', 'en', 1_700_000_000 + i)
  }

  const registry = buildRegistry()
  const baseHeaders = { Cookie: owner.cookie, Origin: origin }

  // GET no longer matches -> 405 with Allow: POST.
  const getRes = await handleAdminApiRequest({
    request: new Request(`${origin}/api/admin/waitlist/export`, { headers: baseHeaders }),
    env, registry, accounts,
  })
  assert.equal(getRes.status, 405)

  // POST without confirm token -> 403 confirm_token_required (fail-closed all writes).
  const noToken = await handleAdminApiRequest({
    request: new Request(`${origin}/api/admin/waitlist/export`, { method: 'POST', headers: { ...baseHeaders, 'Content-Type': 'application/json' }, body: '{}' }),
    env, registry, accounts,
  })
  assert.equal(noToken.status, 403)
  assert.equal((await noToken.json()).error, 'confirm_token_required')

  const token = await issueAdminConfirmToken(env, owner.actorId)
  const okRes = await handleAdminApiRequest({
    request: new Request(`${origin}/api/admin/waitlist/export`, {
      method: 'POST',
      headers: { ...baseHeaders, 'Content-Type': 'application/json', 'X-Owner-Confirm-Token': token },
      body: JSON.stringify({}),
    }),
    env, registry, accounts,
  })
  assert.equal(okRes.status, 200)
  const body = await okRes.json()
  assert.equal(body.count, 205, 'export loops pages beyond single-page 200 cap')
  assert.equal(body.total, 205)
  assert.equal(body.truncated, false)
  assert.equal(typeof body.auditId, 'string')
  assert.match(body.csv, /lead204@example\.test/)

  const auditRows = f.sqlite.prepare("SELECT detail FROM starter_admin_audit WHERE action = 'waitlist_export'").all()
  assert.equal(auditRows.length, 1)
  assert.equal(auditRows[0].detail.includes('lead0@example.test'), false, 'audit detail never embeds CSV rows')
})

test('B3 policy order respects requireApprovalFor on read specs and queues approval in executor without executing business', async () => {
  const f = fixture()
  let ran = 0
  const customRead = defineAdminOperation({
    id: 'test.custom_sensitive_read',
    group: 'settings',
    mode: 'read',
    risk: 'medium',
    capability: 'admin.settings.read',
    summary: 'Custom sensitive read',
    description: 'Read spec used to verify requireApprovalFor routing.',
    http: { method: 'POST', path: '/api/admin/test-custom-read' },
    inputSchema: strictObject({}).jsonSchema,
    parseInput: strictObject({}).parse,
    async execute() {
      ran += 1
      return { secretish: 'data' }
    },
  })
  const registry = createAdminOperationRegistry([customRead])
  const ag = await createAdminAgent(f.db, ownerPrincipal, { name: 'Read Approval Agent', capabilities: ['admin.settings.read'], policy: {} })
  const k = await issueAgentKey(f.db, ownerPrincipal, ag.agent.id, { label: 'rk' })
  const agent = {
    kind: 'admin_agent',
    actorId: `agent:${ag.agent.id}`,
    agentId: ag.agent.id,
    keyId: k.key.id,
    capabilities: new Set(['admin.settings.read']),
    policy: {
      maxCreditsPerAdjust: 0, maxCreditsPerDay: 0, maxBansPerHour: 0,
      readRateLimitPerMin: 120, writeRateLimitPerMin: 20,
      requireApprovalFor: ['test.custom_sensitive_read'], approvalTtlSeconds: 3600, readOnlyMode: false,
    },
  }
  assert.equal(evaluateOperationPolicy(agent, customRead, {}).decision, 'require_approval')
  const res = await executeAdminControlPlane({
    registry,
    operationId: 'test.custom_sensitive_read',
    rawInput: {},
    principal: agent,
    channel: 'mcp',
    env: f.env,
    db: f.db,
    environment: 'test',
    origin,
    idempotencyKey: 'read-approval-key-001',
  })
  assert.equal(res.httpStatus, 202)
  assert.ok(res.approval?.approvalId)
  assert.equal(ran, 0, 'business read handler must not execute before human approval')
})

test('LHF-02 dynamic whitelist accepts custom module capabilities while excluding human_only and wildcards', () => {
  const fakeRegistry = {
    listAll: () => [
      { id: 'aff.list', mcpName: 'aff_list', capability: 'admin.affiliates.read', risk: 'low', mode: 'read' },
      { id: 'rbac.set', mcpName: 'rbac_set', capability: 'admin.rbac.write', risk: 'human_only', mode: 'write' },
    ],
  }
  const wl = resolveAgentCapabilityWhitelist(fakeRegistry)
  assert.ok(wl.has('admin.affiliates.read'))
  assert.equal(wl.has('admin.rbac.write'), false)
  assert.equal(wl.has('*'), false)
})

test('D1/D3/D4 MCP notifications return 202, readOnlyMode prunes write tools, and revoked-key approvals cannot execute', async () => {
  const f = fixture()
  const owner = await seedOwnerSession(f)
  Object.assign(f.env, { A7S_ADMIN_AUTH: 'account', A7S_OWNER_EMAIL: owner.email })
  f.env.ADMIN_AGENT_ENABLED = 'false'
  const envMachineOff = { ...f.env, A7S_ADMIN_AUTH: 'account', A7S_OWNER_EMAIL: owner.email }
  const registry = buildRegistry()

  // D3: human console still reachable with ADMIN_AGENT_ENABLED=false while machine endpoints are closed.
  const humanAgents = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents`, { headers: { Cookie: owner.cookie, Origin: origin } }),
    env: envMachineOff,
    registry,
    accounts,
  })
  assert.equal(humanAgents.status, 200)

  // Enable machine endpoints for remaining tests.
  f.env.ADMIN_AGENT_ENABLED = 'true'
  const env = f.env

  // Create an agent with write capability (credits adjust) and a key.
  const ag = await createAdminAgent(f.db, ownerPrincipal, {
    name: 'Finance Bot',
    capabilities: ['admin.credits.adjust'],
    policy: { maxCreditsPerAdjust: 0, maxCreditsPerDay: 0, requireApprovalFor: [] },
  })
  const k = await issueAgentKey(f.db, ownerPrincipal, ag.agent.id, { label: 'key-1' })

  // Standard notification without id returns 202 empty body.
  const notif = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${k.rawKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' }),
    }),
    env, registry, accounts,
  })
  assert.equal(notif.status, 202)
  assert.equal(await notif.text(), '')

  // readOnlyMode hides write tools in tools/list and notes mode in instructions.
  const uAcct = await seedIdentity(f.sqlite, 'mcp-credit-user')
  const readOnlyAgent = await createAdminAgent(f.db, ownerPrincipal, {
    name: 'RO Bot',
    capabilities: ['admin.analytics.read', 'admin.credits.adjust'],
    policy: { readOnlyMode: true },
  })
  const roKey = await issueAgentKey(f.db, ownerPrincipal, readOnlyAgent.agent.id, { label: 'ro' })
  const initRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${roKey.rawKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
    }),
    env, registry, accounts,
  })
  const initBody = await initRes.json()
  assert.match(initBody.result.instructions, /READ-ONLY MODE/)
  const listRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${roKey.rawKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }),
    env, registry, accounts,
  })
  const tools = (await listRes.json()).result.tools
  assert.ok(tools.length > 0)
  assert.ok(tools.every(t => t.annotations.readOnlyHint === true), 'readOnlyMode exposes zero write tools')

  // Agent enqueues users.credits.adjust approval (maxCreditsPerAdjust=0), then its specific key is revoked -> approve must fail with key_revoked.
  const execRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${k.rawKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'fin-approval-key-0001' },
      body: JSON.stringify({
        operation: 'users.credits.adjust',
        input: { accountId: uAcct.context.accountId, delta: 40, reason: 'Bounded test credit' },
      }),
    }),
    env, registry, accounts,
  })
  assert.equal(execRes.status, 202)
  const execBody = await execRes.json()
  const approvalId = execBody.approval.approvalId
  assert.ok(approvalId)

  await revokeAgentKey(f.db, ownerPrincipal, ag.agent.id, k.key.id, 'Compromised key')
  const repeatRevoke = await revokeAgentKey(f.db, ownerPrincipal, ag.agent.id, k.key.id, 'Already revoked')
  assert.equal(repeatRevoke.auditId, null, 'repeat revoke never invents a non-persisted auditId')
  const confirmToken = await issueAdminConfirmToken(env, owner.actorId)
  const approveRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/approvals/${approvalId}/approve`, {
      method: 'POST',
      headers: { Cookie: owner.cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Owner-Confirm-Token': confirmToken },
      body: JSON.stringify({ note: 'Attempt after key revoke' }),
    }),
    env, registry, accounts,
  })
  assert.equal(approveRes.status, 409, JSON.stringify(await approveRes.clone().json()))
  assert.equal((await approveRes.json()).error, 'key_revoked')
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_admin_credit_adjustments').get().n, 0)
})

test('D3 B1 root owner on local http://localhost authenticates and repeated resolveAdminPrincipal reuses cached result', async () => {
  const f = fixture()
  const user = await seedIdentity(f.sqlite, 'local-root')
  const localOrigin = 'http://localhost:5173'
  const ownerEmail = 'localboss@example.test'
  const fp = await accounts.emailFingerprint(f.env, ownerEmail)
  f.sqlite.prepare('UPDATE starter_users SET login_hash = ?, email_verified = 1 WHERE id = ?').run(fp, user.context.userId)
  f.sqlite.prepare('UPDATE starter_environment SET origin = ? WHERE slot = 1').run(localOrigin)

  const env = {
    ...f.env,
    COMMERCE_ORIGIN: localOrigin,
    A7S_ADMIN_AUTH: 'account',
    A7S_OWNER_EMAIL: ownerEmail,
    A7S_DOMAIN: 'production.example.com',
  }
  const req = new Request(`${localOrigin}/api/admin/session`, { headers: { Cookie: user.cookie } })
  const { resolveAdminPrincipal, isOwner } = await import('../template/src/admin/auth.ts')
  assert.equal(await isOwner(req, env, accounts), true)
  const p1 = await resolveAdminPrincipal(req, env, accounts)
  assert.equal(p1?.kind, 'human_owner')
  assert.equal(p1?.userId, user.context.userId)
  const p2 = await resolveAdminPrincipal(req, env, accounts)
  assert.equal(p1, p2, 'same Request object reuses cached principal promise')
})

test('C1 timeline merger never starves on >limit+8 same-millisecond events and keeps asc/desc mirror parity', async () => {
  const T = 1_700_000_000_000
  const all = Array.from({ length: 80 }, (_, i) => ({ id: `ev-${String(i).padStart(3, '0')}`, kind: 'admin_audit', timestampMs: T, kindRank: 90, title: `e${i}` }))
  const provider = {
    id: 'burst',
    async fetchEvents(q) {
      const filtered = all.filter(ev => q.boundaryMs == null || (q.direction === 'asc' ? ev.timestampMs >= q.boundaryMs : ev.timestampMs <= q.boundaryMs))
      const ordered = q.direction === 'asc' ? filtered : [...filtered].reverse()
      return ordered.slice(0, q.limit)
    },
  }

  async function drain(direction) {
    const out = []
    let cursor = null
    for (let guard = 0; guard < 30; guard += 1) {
      const page = await queryMergedTimeline([provider], { userId: 'u', direction, limit: 7, cursor }, {})
      out.push(...page.items.map(i => i.id))
      if (!page.hasMore || !page.nextCursor) break
      cursor = page.nextCursor
    }
    return out
  }
  const asc = await drain('asc')
  const desc = await drain('desc')
  assert.equal(asc.length, 80)
  assert.equal(new Set(asc).size, 80)
  assert.deepEqual(asc, [...desc].reverse())
})

test('LHF-01 stdio bridge processes concurrent in-flight lines without head-of-line blocking and callOperation returns idempotencyKey', async t => {
  const linesOut = []
  let releaseFirst
  const firstGate = new Promise(resolve => { releaseFirst = resolve })

  const input = Readable.from([
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n',
  ])

  const bridgePromise = runStdioMcpBridge('unused-slug', {
    input,
    writeLine: line => linesOut.push(JSON.parse(line)),
    forward: async (_slug, msg) => {
      if (msg.id === 1) {
        await firstGate
        return { jsonrpc: '2.0', id: 1, result: { order: 1 } }
      }
      return { jsonrpc: '2.0', id: 2, result: { order: 2 } }
    },
  })

  // Give microtasks a tick so both lines are read and dispatched concurrently.
  await new Promise(r => setTimeout(r, 30))
  releaseFirst()
  await bridgePromise

  assert.equal(linesOut.length, 2)
  assert.equal(linesOut[0].id, 2, 'faster second request completes before slow first request (non-blocking stdio)')
  assert.equal(linesOut[1].id, 1)

  // callOperation includes idempotencyKey in returned receipt and can auto-generate via autoKey.
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'a7s-admin-store-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const storePath = join(dir, 'sites.json')
  writeFileSync(storePath, JSON.stringify({ version: 1, sites: { demo: { origin: 'https://demo.example.test', key: 'a7s_adm_' + 'A'.repeat(43) } } }), { mode: 0o600 })

  const receipt = await callOperation('demo', 'users.credits.adjust', {
    input: { accountId: 'a', delta: 10, reason: 'test' },
    autoKey: true,
    storePath,
    fetcher: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  })
  assert.ok(receipt.idempotencyKey?.startsWith('cli-'))
})


test('C2 redeem timeline honors direction/boundaryMs and canonical kind keys, and review() paths emit onReviewCreated', async () => {
  const { redeemTimelineProvider } = await import('../modules/commerce/src/commerce/redeem.ts')
  const f = fixture()
  f.env.COMMERCE_REDEEM_ENABLED = 'true'
  const u = await seedIdentity(f.sqlite, 'tl-redeem')
  const nowSec = Math.floor(Date.now() / 1000)
  const b = await createRedeemBatch(f.db, f.env, 'test', ownerPrincipal, { name: 'TL', kind: 'credits', credits: 50, totalCodes: 1 })
  const { redeemCodeForAccount } = await import('../modules/commerce/src/commerce/redeem.ts')
  const r = await redeemCodeForAccount(f.db, f.env, u.context, b.codes[0], nowSec)
  await revokeRedeemRecord(f.db, 'test', ownerPrincipal, { recordId: r.recordId, reason: 'tl revoke' }, nowSec + 120)

  const asc = await redeemTimelineProvider.fetchEvents(
    { userId: u.context.userId, accountIds: [u.context.accountId], direction: 'asc', boundaryMs: nowSec * 1000, limit: 20 },
    { COMMERCE_DB: f.db },
  )
  assert.deepEqual(asc.map(e => e.kind), ['redeem_applied', 'redeem_revoked'], 'asc returns applied then revoked after boundaryMs')
  assert.equal(asc[0].kindRank, 35)

  // Direct review-type webhook event fires onReviewCreated via unified commitReview path.
  let reviewNotices = 0
  const unsub = registerPaymentLifecycleHooks({ onReviewCreated() { reviewNotices += 1 } })
  try {
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_direct_review_1', { type: 'review', reason: 'manual_flagged_event' })
  } finally {
    unsub()
  }
  assert.equal(reviewNotices, 1)
})
