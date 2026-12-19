import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, origin, seedIdentity } from '../modules/commerce/commerce/tests/fixture.ts'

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
const { registerWithPassword, resetPasswordWithToken } = await import('../modules/commerce/src/commerce/password.ts')
const { clientIp } = await import('../modules/commerce/src/commerce/rate-limit.ts')
const { digest, token } = await import('../modules/commerce/src/commerce/db.ts')
const { applyEvent, paymentProof, registerPaymentLifecycleHooks } = await import('../modules/commerce/src/commerce/billing.ts')
const { grantPlanToAccount } = await import('../modules/commerce/src/commerce/direct-grant.ts')
const { executeProactiveRefund } = await import('../modules/commerce/src/commerce/refund-claim.ts')
const { resolveAdminReview } = await import('../modules/commerce/src/commerce/admin-service.ts')
const { commerceAdminOperations } = await import('../modules/commerce/src/commerce/admin-operations.ts')
const { isPaymentChannelCheckoutReady } = await import('../template/src/kernel/payment-channel.ts')
const { assertSafeOutboundUrl } = await import('../template/src/admin/ops-notify.ts')
const { OWNER_ONLY_PAYMENT_SETTING_KEYS } = await import('../template/src/admin/settings-test.ts')
const { resolveEffectiveRuntimeEnv, invalidateEffectiveRuntimeEnvCache } = await import('../template/src/admin/runtime-env.ts')
const { registerStarterModule, resetStarterModulesForTest } = await import('../template/src/kernel/module-registry.ts')
const { assignUserRole } = await import('../template/src/admin/rbac.ts')
const { createAdminOperationRegistry } = await import('../template/src/admin/operations/index.ts')
const { installAdminAgentAuthenticator } = await import('../template/src/admin/control-plane/auth.ts')
const { createAdminAgent, issueAgentKey, updateAdminAgent } = await import('../template/src/admin/control-plane/owner-plane.ts')
const { executeAdminControlPlane } = await import('../template/src/admin/control-plane/executor.ts')
const { approveAndExecuteApproval, rejectApproval } = await import('../template/src/admin/control-plane/approvals.ts')
const { handleOwnerControlPlaneRequest } = await import('../template/src/admin/control-plane/http.ts')
const { evaluateOperationPolicy } = await import('../template/src/admin/control-plane/policy.ts')
const { addSiteFromKey, callOperation } = await import('../template/src/admin/control-plane/skill-assets/admin-client.mjs')
const { validateSecrets } = await import('../template/scripts/deployment.mjs')
hooks.deregister()

installAdminAgentAuthenticator()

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
  return createAdminOperationRegistry([...commerceAdminOperations])
}

test('Auth hardening: emailAddress trims before validation, password reset revokes agent tokens, duplicate register returns 409', async () => {
  assert.equal(accounts.emailAddress('  Alice@Example.COM  '), 'Alice@example.com')

  const f = fixture()
  Object.assign(f.env, { COMMERCE_PASSWORD_AUTH: 'true' })
  const req = new Request(`${origin}/api/commerce/auth/register`, {
    method: 'POST',
    headers: { 'CF-Connecting-IP': '198.51.100.12' },
  })
  await registerWithPassword(f.db, f.env, req, { email: '  member@example.test  ', password: 'Password1234' })

  await assert.rejects(
    () => registerWithPassword(f.db, f.env, req, { email: 'member@example.test', password: 'Password1234' }),
    err => err?.code === 'account_exists' && err?.status === 409,
  )

  const user = f.sqlite.prepare('SELECT id FROM starter_users LIMIT 1').get()
  const account = f.sqlite.prepare('SELECT id FROM starter_accounts WHERE personal_user = ?').get(user.id)
  const rawToken = token()
  f.sqlite
    .prepare(
      `INSERT INTO starter_agent_tokens(token_hash, user_id, account_id, expires)
       VALUES ('hash-tok-1', ?, ?, unixepoch() + 3600)`,
    )
    .run(user.id, account.id)
  f.sqlite
    .prepare(
      `INSERT INTO starter_password_resets(token_hash, user_id, expires)
       VALUES (?, ?, unixepoch() + 3600)`,
    )
    .run(await digest(rawToken), user.id)

  await resetPasswordWithToken(f.db, f.env, req, { token: rawToken, password: 'NewPassword5678' })

  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_agent_tokens WHERE user_id = ?').get(user.id).n, 0)
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_sessions WHERE user_id = ?').get(user.id).n, 0)
  assert.equal(f.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(user.id).email_verified, 1)
})

test('Auth hardening: confirmEmailVerification atomically consumes token and maps UNIQUE login_hash collision to 409', async () => {
  const f = fixture()
  const u1 = await seedIdentity(f.sqlite, 'verify-u1')
  const u2 = await seedIdentity(f.sqlite, 'verify-u2')
  const takenHash = await accounts.emailFingerprint(f.env, 'taken@example.test')
  f.sqlite.prepare('UPDATE starter_users SET login_hash = ?, email_verified = 1 WHERE id = ?').run(takenHash, u2.context.userId)
  f.sqlite.prepare('UPDATE starter_users SET email_verified = 0 WHERE id = ?').run(u1.context.userId)

  const rawTok = token()
  f.sqlite
    .prepare(
      `INSERT INTO starter_email_verifications(token_hash, user_id, email_hash, purpose, expires)
       VALUES (?, ?, ?, 'verify_email', unixepoch() + 3600)`,
    )
    .run(await digest(rawTok), u1.context.userId, takenHash)

  await assert.rejects(
    () => accounts.confirmEmailVerification(f.db, u1.context, rawTok, f.env),
    err => err?.code === 'email_already_in_use' && err?.status === 409,
  )
  // Token must remain unconsumed if the atomic batch failed on UNIQUE conflict.
  const tokRow = f.sqlite.prepare('SELECT consumed_by FROM starter_email_verifications WHERE user_id = ?').get(u1.context.userId)
  assert.equal(tokRow.consumed_by, null)
})

test('Rate-limit clientIp ignores spoofed X-Forwarded-For outside DEV mode', () => {
  const spoofed = new Request(`${origin}/api/commerce/status`, {
    headers: { 'X-Forwarded-For': '203.0.113.9, 10.0.0.1' },
  })
  assert.equal(clientIp(spoofed), 'unknown-ip')

  const trusted = new Request(`${origin}/api/commerce/status`, {
    headers: { 'CF-Connecting-IP': '203.0.113.42', 'X-Forwarded-For': '198.51.100.1' },
  })
  assert.equal(clientIp(trusted), '203.0.113.42')
})

test('Direct-grant idempotency rejects cross-account, cross-env, and periods drift while returning accurate grantedUnits', async () => {
  const f = fixture()
  Object.assign(f.env, {
    COMMERCE_CATALOG: JSON.stringify({
      defaultProvider: 'stripe',
      products: [
        {
          sku: 'pro-monthly',
          kind: 'subscription',
          amount: 2000,
          currency: 'USD',
          units: 120,
          feature: 'pro',
          interval: 'monthly',
          refs: { stripe: 'price_pro_m' },
        },
      ],
    }),
  })
  const u1 = await seedIdentity(f.sqlite, 'dg-1')
  const u2 = await seedIdentity(f.sqlite, 'dg-2')

  const first = await grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, {
    accountId: u1.context.accountId,
    sku: 'pro-monthly',
    periods: 1,
    reason: 'Initial grant',
    requestId: 'req-dg-1',
  })
  assert.equal(first.grantedUnits, 120)
  assert.equal(first.extended, false)

  // Exact replay is idempotent (same orderId, auditId, no extra charge created).
  const replay = await grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, {
    accountId: u1.context.accountId,
    sku: 'pro-monthly',
    periods: 1,
    reason: 'Initial grant',
    requestId: 'req-dg-1',
  })
  assert.equal(replay.orderId, first.orderId)
  assert.equal(replay.auditId, first.auditId)
  assert.equal(replay.grantedUnits, 120)
  assert.equal(replay.extended, false)

  // Cross-account reuse -> 409 idempotency_conflict.
  await assert.rejects(
    () =>
      grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, {
        accountId: u2.context.accountId,
        sku: 'pro-monthly',
        periods: 1,
        reason: 'Cross account',
        requestId: 'req-dg-1',
      }),
    err => err?.code === 'idempotency_conflict' && err?.status === 409,
  )

  // Periods drift reuse -> 409 idempotency_conflict.
  await assert.rejects(
    () =>
      grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, {
        accountId: u1.context.accountId,
        sku: 'pro-monthly',
        periods: 2,
        reason: 'Periods drift',
        requestId: 'req-dg-1',
      }),
    err => err?.code === 'idempotency_conflict' && err?.status === 409,
  )

  // Renewal with new requestId extends existing subscription and replay reports extended: true + exact units.
  const renew = await grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, {
    accountId: u1.context.accountId,
    sku: 'pro-monthly',
    periods: 2,
    reason: 'Extension',
    requestId: 'req-dg-2',
  })
  assert.equal(renew.extended, true)
  assert.equal(renew.grantedUnits, 240)

  const renewReplay = await grantPlanToAccount(f.db, f.env, 'test', ownerPrincipal, {
    accountId: u1.context.accountId,
    sku: 'pro-monthly',
    periods: 2,
    reason: 'Extension',
    requestId: 'req-dg-2',
  })
  assert.equal(renewReplay.orderId, renew.orderId)
  assert.equal(renewReplay.auditId, renew.auditId)
  assert.equal(renewReplay.extended, true)
  assert.equal(renewReplay.grantedUnits, 240)
})

test('Late partial refund after full refund creates a review with onReviewCreated without double-reclaiming credits', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'late-partial')
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created)
       VALUES ('lo1', ?, ?, 'rk-lo1', 'stripe', 'test', 'pack', 'price_pack', 'pack', 100, 5000, 'USD', 'open', unixepoch())`,
    )
    .run(u.context.accountId, u.context.userId)
  const orderRow = f.sqlite.prepare("SELECT * FROM starter_orders WHERE id = 'lo1'").get()
  const proof = await paymentProof(f.env, orderRow)

  const reviews = []
  const unsub = registerPaymentLifecycleHooks({
    onReviewCreated(e) {
      reviews.push(e.reason)
    },
  })
  try {
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_lp_pay', {
      type: 'payment',
      order: { id: 'lo1', proof },
      payment: 'pi_lp_1',
      cycle: 'one',
      product: 'price_pack',
      currency: 'USD',
      amount: 5000,
      list: 5000,
      due: 5000,
    })
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_lp_full', {
      type: 'refund',
      refund: 're_lp_full',
      payment: 'pi_lp_1',
      currency: 'USD',
      amount: 5000,
      full: true,
    })
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_lp_late_partial', {
      type: 'refund',
      refund: 're_lp_part',
      payment: 'pi_lp_1',
      currency: 'USD',
      amount: 1000,
      full: false,
    })

    const rows = f.sqlite.prepare("SELECT refund_ref, status FROM starter_refunds WHERE payment_ref = 'pi_lp_1' ORDER BY refund_ref").all()
    assert.equal(rows.length, 2)
    assert.deepEqual(
      rows.map(r => [r.refund_ref, r.status]),
      [
        ['re_lp_full', 'applied'],
        ['re_lp_part', 'review'],
      ],
    )
    assert.ok(reviews.includes('refund_requires_review'))
    const reclaimTotal = f.sqlite
      .prepare("SELECT COALESCE(SUM(units), 0) AS s FROM starter_credit_ledger WHERE action = 'reclaim'")
      .get().s
    assert.equal(reclaimTotal, 100)
  } finally {
    unsub()
  }
})

test('resolveAdminReview supports creditAction=reclaim_unspent and idempotently preserves first resolution', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'rev-reclaim')
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created)
       VALUES ('ro1', ?, ?, 'rk-ro1', 'stripe', 'test', 'pack', 'price_pack', 'pack', 100, 5000, 'USD', 'paid', unixepoch())`,
    )
    .run(u.context.accountId, u.context.userId)
  f.sqlite
    .prepare(
      `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, units)
       VALUES ('rc1', 'ro1', 'stripe', 'test', 'pi_ro1', 'one', 5000, 'USD', 100)`,
    )
    .run()
  f.sqlite
    .prepare('INSERT INTO starter_credit_batches(id, account_id, units, starts) VALUES (?, ?, 100, unixepoch() - 10)')
    .run('rc1', u.context.accountId)
  f.sqlite
    .prepare(
      `INSERT INTO starter_tasks(id, account_id, actor, task_key, input_hash, units, state, created)
       VALUES ('t1', ?, ?, 'tk-1', 'ih-1', 25, 'spent', unixepoch() - 5)`,
    )
    .run(u.context.accountId, u.context.userId)
  f.sqlite
    .prepare(
      `INSERT INTO starter_credit_ledger(batch_id, task_id, action, units, created)
       VALUES ('rc1', 't1', 'spend', 25, unixepoch() - 5)`,
    )
    .run()
  f.sqlite
    .prepare(
      `INSERT INTO starter_refunds(provider, environment, refund_ref, payment_ref, amount, currency, full_confirmed, status, created)
       VALUES ('stripe', 'test', 're_ro1_p2', 'pi_ro1', 2500, 'USD', 0, 'review', unixepoch())`,
    )
    .run()

  const first = await resolveAdminReview(f.db, 'test', ownerPrincipal, {
    kind: 'refund',
    provider: 'stripe',
    ref: 're_ro1_p2',
    note: 'Cumulative partial refunds reached 100%; reclaim unspent balance',
    creditAction: 'reclaim_unspent',
  })
  assert.equal(first.ok, true)
  assert.ok(!first.idempotent)
  assert.equal(first.reclaimedCredits, 75)

  const batch = f.sqlite.prepare("SELECT revoked FROM starter_credit_batches WHERE id = 'rc1'").get()
  assert.equal(batch.revoked, 1)
  const reclaimed = f.sqlite
    .prepare("SELECT COALESCE(SUM(units), 0) AS s FROM starter_credit_ledger WHERE batch_id = 'rc1' AND action = 'reclaim'")
    .get().s
  assert.equal(reclaimed, 75)

  const second = await resolveAdminReview(f.db, 'test', ownerPrincipal, {
    kind: 'refund',
    provider: 'stripe',
    ref: 're_ro1_p2',
    note: 'Second call must be idempotent',
    creditAction: 'reclaim_unspent',
  })
  assert.equal(second.idempotent, true)
  assert.equal(second.reclaimedCredits, 0)
})

test('webhook-apply routes overlapping_period_review through unified review factory firing onReviewCreated', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'overlap-review')
  const nowSec = Math.floor(Date.now() / 1000)
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, feature, subscription_ref, created)
       VALUES ('so1', ?, ?, 'rk-so1', 'stripe', 'test', 'pro-m', 'price_pro', 'subscription', 100, 2000, 'USD', 'open', 'pro', 'sub_overlap_1', ?)`,
    )
    .run(u.context.accountId, u.context.userId, nowSec - 100)
  const orderRow = f.sqlite.prepare("SELECT * FROM starter_orders WHERE id = 'so1'").get()
  const proof = await paymentProof(f.env, orderRow)

  const reviews = []
  const unsub = registerPaymentLifecycleHooks({
    onReviewCreated(e) {
      reviews.push(e.reason)
    },
  })
  try {
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_sub_1', {
      type: 'payment',
      order: { id: 'so1', proof },
      payment: 'in_sub_1',
      cycle: 'cyc_1',
      subscription: 'sub_overlap_1',
      product: 'price_pro',
      currency: 'USD',
      amount: 2000,
      list: 2000,
      due: 2000,
      starts: nowSec - 60,
      expires: nowSec + 3600,
    })
    await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_sub_2_overlap', {
      type: 'payment',
      order: { id: 'so1', proof },
      payment: 'in_sub_2',
      cycle: 'cyc_2',
      subscription: 'sub_overlap_1',
      product: 'price_pro',
      currency: 'USD',
      amount: 2000,
      list: 2000,
      due: 2000,
      starts: nowSec,
      expires: nowSec + 7200,
    })
    assert.ok(reviews.includes('overlapping_period_review'))
  } finally {
    unsub()
  }
})

test('refund-claim enforces 900s pending cooldown and preserves pending state on transient retry failure', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'rc-cooldown')
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created)
       VALUES ('co1', ?, ?, 'rk-co1', 'stripe', 'test', 'pack', 'prod', 'pack', 50, 2500, 'USD', 'paid', unixepoch())`,
    )
    .run(u.context.accountId, u.context.userId)
  f.sqlite
    .prepare(
      `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, units)
       VALUES ('cc1', 'co1', 'stripe', 'test', 'pi_cc1', 'one', 2500, 'USD', 50)`,
    )
    .run()
  f.sqlite.prepare('INSERT INTO starter_credit_batches(id, account_id, units, starts) VALUES (?, ?, 50, unixepoch() - 10)').run('cc1', u.context.accountId)

  const pendingStripe = {
    refund: async () => ({ refundRef: 're_pending_1', status: 'pending' }),
  }
  const first = await executeProactiveRefund(f.db, f.env, 'test', { stripe: pendingStripe }, ownerPrincipal, {
    orderId: 'co1',
    reason: 'Customer request',
  })
  assert.equal(first.status, 'pending')

  // Immediate retry during 900s cooldown must be rejected with 409 refund_pending.
  await assert.rejects(
    () =>
      executeProactiveRefund(f.db, f.env, 'test', { stripe: pendingStripe }, ownerPrincipal, {
        orderId: 'co1',
        reason: 'Immediate retry',
      }),
    err => err?.code === 'refund_pending' && err?.status === 409,
  )

  // Age claim past 900s cooldown, then fail transiently: status must stay 'pending', never downgraded to 'failed'.
  f.sqlite.prepare("UPDATE starter_order_refund_claims SET updated_at = unixepoch() - 1000 WHERE charge_id = 'cc1'").run()
  const flakyStripe = {
    refund: async () => {
      throw new Error('ECONNRESET upstream timeout')
    },
  }
  await assert.rejects(
    () =>
      executeProactiveRefund(f.db, f.env, 'test', { stripe: flakyStripe }, ownerPrincipal, {
        orderId: 'co1',
        reason: 'Retry after cooldown',
      }),
    err => err?.code === 'provider_refund_failed' && err?.status === 502,
  )
  const claimRow = f.sqlite.prepare("SELECT status FROM starter_order_refund_claims WHERE charge_id = 'cc1'").get()
  assert.equal(claimRow.status, 'pending')
})

test('SSRF guard rejects FQDN trailing dots, metadata.goog, double dots, IPv4-mapped IPv6 hex, NAT64, and 6to4 private addresses', () => {
  const blocked = [
    'https://localhost./hook',
    'https://metadata.google.internal./computeMetadata/v1/',
    'https://metadata.goog/computeMetadata/v1/',
    'https://a..b.example.com/hook',
    'https://[::ffff:a9fe:a9fe]/hook',
    'https://[::ffff:0a00:0001]/hook',
    'https://[::ffff:ac10:0001]/hook',
    'https://[::ffff:c0a8:0001]/hook',
    'https://[::ffff:7f00:0001]/hook',
    'https://[64:ff9b::169.254.169.254]/hook',
    'https://[2002:a9fe:a9fe::1]/hook',
  ]
  for (const url of blocked) {
    assert.throws(() => assertSafeOutboundUrl(url, 'Webhook URL'), `expected SSRF block for ${url}`)
  }
  const safe = assertSafeOutboundUrl('https://hooks.example.com/notify', 'Webhook URL')
  assert.equal(safe.hostname, 'hooks.example.com')
})

test('Control Plane: readOnlyMode filters discovery/MCP, invalidates pending approvals, enforces policy re-check, unban quota, and expired reject 409', async () => {
  const f = fixture()
  const owner = await seedIdentity(f.sqlite, 'cp-owner')
  const target = await seedIdentity(f.sqlite, 'cp-target')
  const deletedUser = await seedIdentity(f.sqlite, 'cp-deleted')
  f.sqlite.prepare("UPDATE starter_users SET login_hash = 'deleted:gone' WHERE id = ?").run(deletedUser.context.userId)
  const ownerEmail = 'owner-hardening@example.test'
  const ownerHash = await accounts.emailFingerprint(f.env, ownerEmail)
  f.sqlite.prepare('UPDATE starter_users SET login_hash = ?, email_verified = 1 WHERE id = ?').run(ownerHash, owner.context.userId)
  Object.assign(f.env, {
    A7S_ADMIN_AUTH: 'account',
    A7S_DOMAIN: new URL(origin).hostname,
    A7S_OWNER_EMAIL: ownerEmail,
  })
  const registry = buildRegistry()

  // RBAC: assigning role to soft-deleted user returns 409 user_deleted.
  const supportRole = f.sqlite.prepare("SELECT id FROM starter_admin_roles WHERE code = 'support'").get()
  assert.ok(supportRole)
  await assert.rejects(
    () => assignUserRole(f.db, ownerPrincipal, { userId: deletedUser.context.userId, roleId: supportRole.id }),
    err => err?.code === 'user_deleted' && err?.status === 409,
  )

  // Policy: users.unban is governed by maxBansPerHour (zero quota forces approval even with requireApprovalForHighRisk=false).
  const unbanPolicy = evaluateOperationPolicy(
    {
      kind: 'admin_agent',
      actorId: 'agent:policy-probe',
      agentId: 'policy-probe',
      keyId: 'key-probe',
      roles: ['agent'],
      capabilities: new Set(['admin.users.ban']),
      authMethod: 'admin_agent_key',
      policy: {
        readOnlyMode: false,
        requireApprovalFor: [],
        requireApprovalForHighRisk: false,
        maxCreditGrantPerCall: 500,
        maxCreditGrantPer24h: 2000,
        maxBansPerHour: 0,
        allowDestructive: false,
      },
    },
    registry.get('users.unban'),
    { userId: target.context.userId, reason: 'Restore access' },
  )
  assert.equal(unbanPolicy.decision, 'require_approval')

  // Create agent that requires approval for users.ban.
  const created = await createAdminAgent(f.db, ownerPrincipal, {
    name: 'Ops Bot',
    capabilities: ['admin.users.read', 'admin.users.ban'],
    policy: { readOnlyMode: false, requireApprovalFor: ['users.ban'], maxBansPerHour: 1 },
  })
  const issued = await issueAgentKey(f.db, ownerPrincipal, created.agent.id, { label: 'k1' })

  const runAgentExecute = (operation, input, idempotencyKey) =>
    handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${issued.rawKey}`,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: JSON.stringify({ operation, input }),
      }),
      env: f.env,
      registry,
    })

  // Trigger a pending approval for users.ban.
  const nowEpoch = Math.floor(Date.now() / 1000)
  const execPendingRes = await runAgentExecute('users.ban', { id: target.context.userId, reason: 'Abuse check' }, 'idem-ban-pending-1')
  assert.equal(execPendingRes.status, 202)
  const execPendingBody = await execPendingRes.json()
  const approvalId = execPendingBody.approval.approvalId

  // Switching agent to readOnlyMode atomically rejects pending write approvals and hides writes in discovery.
  await updateAdminAgent(
    f.db,
    ownerPrincipal,
    created.agent.id,
    { policy: { readOnlyMode: true } },
    nowEpoch + 1,
    undefined,
    registry,
  )
  const approvalAfterReadOnly = f.sqlite.prepare('SELECT status FROM starter_admin_approvals WHERE id = ?').get(approvalId)
  assert.equal(approvalAfterReadOnly.status, 'rejected')

  const roOpsRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/operations`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${issued.rawKey}` },
    }),
    env: f.env,
    registry,
  })
  assert.equal(roOpsRes.status, 200)
  const roOps = await roOpsRes.json()
  assert.ok(roOps.operations.every(op => op.mode === 'read'))

  // Re-enable write mode, test expired approval rejection returns 409 approval_expired.
  await updateAdminAgent(
    f.db,
    ownerPrincipal,
    created.agent.id,
    { policy: { readOnlyMode: false } },
    nowEpoch + 2,
    undefined,
    registry,
  )
  const execPending2Res = await runAgentExecute(
    'users.ban',
    { id: target.context.userId, reason: 'Second approval' },
    'idem-ban-pending-2',
  )
  assert.equal(execPending2Res.status, 202)
  const execPending2Body = await execPending2Res.json()
  const approvalId2 = execPending2Body.approval.approvalId
  f.sqlite.prepare('UPDATE starter_admin_approvals SET expires_at = ? WHERE id = ?').run(nowEpoch - 10, approvalId2)
  await assert.rejects(
    () =>
      rejectApproval({
        db: f.db,
        approver: ownerPrincipal,
        approvalId: approvalId2,
        note: 'Too late',
        nowEpoch: nowEpoch + 10,
      }),
    err => err?.code === 'approval_expired' && err?.status === 409,
  )
  assert.equal(f.sqlite.prepare('SELECT status FROM starter_admin_approvals WHERE id = ?').get(approvalId2).status, 'expired')

  // Approve a valid pending ban and verify it succeeds and increments ban quota usage.
  const execPending3Res = await runAgentExecute(
    'users.ban',
    { id: target.context.userId, reason: 'Approved ban' },
    'idem-ban-pending-3',
  )
  assert.equal(execPending3Res.status, 202)
  const execPending3Body = await execPending3Res.json()
  const approved = await approveAndExecuteApproval({
    db: f.db,
    env: f.env,
    secret: f.env.COMMERCE_AUTH_SECRET,
    origin,
    environment: 'test',
    registry,
    approver: ownerPrincipal,
    approvalId: execPending3Body.approval.approvalId,
    note: 'Confirmed abuse',
    nowEpoch: nowEpoch + 21,
  })
  assert.equal(approved.ok, true)
  const execRow = f.sqlite
    .prepare('SELECT status, operation_id, quota_units FROM starter_admin_executions WHERE id = ?')
    .get(execPending3Body.requestId)
  assert.equal(execRow.status, 'completed')
  assert.equal(execRow.operation_id, 'users.ban')
  assert.equal(execRow.quota_units, 1)

  // Policy re-check at approval time: if agent policy changes to readOnlyMode before approval, approve rejects with 409 agent_policy_changed.
  const execPending4Res = await runAgentExecute(
    'users.ban',
    { id: target.context.userId, reason: 'Policy race check' },
    'idem-ban-pending-4',
  )
  assert.equal(execPending4Res.status, 202)
  const execPending4Body = await execPending4Res.json()
  const currentPolicy = JSON.parse(
    f.sqlite.prepare('SELECT policy_json FROM starter_admin_agents WHERE id = ?').get(created.agent.id).policy_json,
  )
  f.sqlite
    .prepare('UPDATE starter_admin_agents SET policy_json = ? WHERE id = ?')
    .run(JSON.stringify({ ...currentPolicy, readOnlyMode: true }), created.agent.id)
  await assert.rejects(
    () =>
      approveAndExecuteApproval({
        db: f.db,
        env: f.env,
        secret: f.env.COMMERCE_AUTH_SECRET,
        origin,
        environment: 'test',
        registry,
        approver: ownerPrincipal,
        approvalId: execPending4Body.approval.approvalId,
        note: 'Should be blocked by latest readOnlyMode',
        nowEpoch: nowEpoch + 30,
      }),
    err => err?.code === 'agent_policy_changed' && err?.status === 409,
  )

  // Unknown operation on /api/owner/agent/execute must still consume read rate-limit buckets.
  const beforeRateRows = f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_login_rate').get().n
  const unknownOpRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${issued.rawKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ operation: 'nonexistent.op', input: {} }),
    }),
    env: f.env,
    registry,
  })
  assert.equal(unknownOpRes.status, 404)
  const afterRateRows = f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_login_rate').get().n
  assert.ok(afterRateRows > beforeRateRows, 'unknown op must still hit rate limiter')
})

test('admin-client callOperation skips auto Idempotency-Key on read operations and sets it on writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a7s-admin-client-'))
  const storePath = join(dir, 'sites.json')
  try {
    const seenHeaders = []
    const fakeFetch = async (url, init) => {
      if (String(url).endsWith('/api/owner/agent/operations')) {
        return new Response(
          JSON.stringify({ ok: true, principal: { actorId: 'agent:ag1' }, operations: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      seenHeaders.push(init.headers)
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    await addSiteFromKey({
      slug: 'demo-site',
      origin: 'https://demo.example.com',
      rawKey: 'a7s_adm_' + 'A'.repeat(43),
      storePath,
      fetcher: fakeFetch,
    })
    await callOperation('demo-site', 'users.list', { input: {}, autoKey: true, storePath, fetcher: fakeFetch })
    await callOperation('demo-site', 'users.ban', {
      input: { userId: 'u1', reason: 'spam' },
      autoKey: true,
      storePath,
      fetcher: fakeFetch,
    })
    assert.equal(seenHeaders[0]['Idempotency-Key'], undefined)
    assert.equal(typeof seenHeaders[1]['Idempotency-Key'], 'string')
    assert.ok(seenHeaders[1]['Idempotency-Key'].length >= 16)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Settings & deployment hardening: DODO_BUSINESS_ID is owner-only and RUNTIME_CONFIG_MASTER_KEY validates length and anti-reuse', () => {
  assert.ok(OWNER_ONLY_PAYMENT_SETTING_KEYS.has('DODO_BUSINESS_ID'))

  const plan = {
    protected: false,
    official: false,
    secrets: ['COMMERCE_AUTH_SECRET'],
  }
  const authSecret = 'a'.repeat(40)
  const masterSecret = 'b'.repeat(40)

  assert.doesNotThrow(() =>
    validateSecrets(plan, { COMMERCE_AUTH_SECRET: authSecret, RUNTIME_CONFIG_MASTER_KEY: masterSecret }),
  )
  assert.throws(
    () => validateSecrets(plan, { COMMERCE_AUTH_SECRET: authSecret, RUNTIME_CONFIG_MASTER_KEY: 'short-key' }),
    /RUNTIME_CONFIG_MASTER_KEY/,
  )
  assert.throws(
    () => validateSecrets(plan, { COMMERCE_AUTH_SECRET: authSecret, RUNTIME_CONFIG_MASTER_KEY: authSecret }),
    /separate/i,
  )
})

test('Dual-source blog strips actor prefix for author display names, payment readiness rejects missing credentials, and runtime-env protects deleteProperty and plugin settings', async () => {
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'blog-author')
  f.sqlite
    .prepare('INSERT INTO starter_preferences(user_id, display_name, low_balance) VALUES (?, ?, 0)')
    .run(u.context.userId, 'Lin Editorial')
  f.sqlite
    .prepare(
      `INSERT INTO starter_blog_posts(id, slug, locale, title, summary, body_markdown, status, author_id, published_at, created_at, updated_at)
       VALUES ('bp1', 'prefix-author-test', 'en', 'Author Prefix Test', 'Summary', 'Hello world', 'published', ?, unixepoch(), unixepoch(), unixepoch())`,
    )
    .run(`owner:${u.context.userId}`)

  const contentSource = readFileSync(new URL('../modules/marketing/src/marketing/content.ts', import.meta.url), 'utf8')
  const listSqlMatch = contentSource.match(/SELECT b\.slug,[\s\S]+?LIMIT 2000/)
  assert.ok(listSqlMatch, 'expected dual-source blog list SQL in content.ts')
  const row = f.sqlite.prepare(listSqlMatch[0]).get()
  assert.ok(row)
  assert.equal(row.slug, 'prefix-author-test')
  assert.equal(row.author_display_name, 'Lin Editorial')

  assert.equal(isPaymentChannelCheckoutReady({ COMMERCE_MODE: 'test', STRIPE_ENABLED: 'true' }, 'stripe'), false)
  assert.equal(
    isPaymentChannelCheckoutReady(
      { COMMERCE_MODE: 'test', STRIPE_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: 'whsec_1' },
      'stripe',
    ),
    true,
  )

  // Runtime env: plugin admin settings take effect and deleteProperty is blocked on protected keys.
  registerStarterModule({
    id: 'test-plugin-settings',
    order: 200,
    admin: {
      settingsGroups: [
        {
          id: 'plugin_custom',
          label: 'Plugin Custom',
          description: 'Test plugin setting group',
          fields: [{ key: 'PLUGIN_FEATURE_BANNER', label: 'Banner', type: 'string' }],
        },
      ],
    },
  })
  try {
    invalidateEffectiveRuntimeEnvCache()
    f.sqlite
      .prepare(
        `INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by)
         VALUES ('PLUGIN_FEATURE_BANNER', 'Hello Plugin', 0, unixepoch(), 'owner:root')`,
      )
      .run()
    const wrapped = await resolveEffectiveRuntimeEnv(f.env)
    assert.equal(wrapped.PLUGIN_FEATURE_BANNER, 'Hello Plugin')
    assert.equal(Reflect.deleteProperty(wrapped, 'COMMERCE_AUTH_SECRET'), false)
    assert.equal(wrapped.COMMERCE_AUTH_SECRET, f.env.COMMERCE_AUTH_SECRET)
  } finally {
    resetStarterModulesForTest()
    invalidateEffectiveRuntimeEnvCache()
  }
})
