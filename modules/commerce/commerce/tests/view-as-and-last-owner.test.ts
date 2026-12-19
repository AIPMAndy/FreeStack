import assert from 'node:assert/strict'
import test from 'node:test'
import * as accountsModule from '../../src/commerce/accounts.ts'
import { loginHash, resolveAccount, scopeGuard } from '../../src/commerce/accounts.ts'
import { adminBanOrUnbanUser } from '../../src/commerce/admin-service.ts'
import { commerceAdminOperations } from '../../src/commerce/admin-operations.ts'
import { commerce } from '../../src/commerce/worker.ts'
import { savePreferences } from '../../src/commerce/settings.ts'
import { applyEvent, paymentProof } from '../../src/commerce/billing.ts'
import type { AdminDatabase, AdminPrincipal } from '../../src/admin/control-plane/contracts.ts'
import {
  HUMAN_ONLY_CAPABILITIES,
  matchPermission,
  SENSITIVE_PERMISSIONS,
  validateAgentCapabilities,
} from '../../src/admin/control-plane/ceiling.ts'
import { handleAdminApiRequest } from '../../src/admin/control-plane/http-adapter.ts'
import { issueAdminConfirmToken } from '../../src/admin/auth.ts'
import { createAdminOperationRegistry } from '../../src/admin/operations/index.ts'
import {
  handleViewAsAdminHttpRequest,
  resolveActiveViewAsSession,
  VIEW_AS_READ_ONLY_MESSAGE,
  withViewAsGuard,
} from '../../src/kernel/view-as-guard.ts'
import { checkout } from '../../src/commerce/billing.ts'
import { origin, request, seedIdentity, setting } from './fixture.ts'
import { fixture } from './fixture.ts'

const registry = createAdminOperationRegistry([...commerceAdminOperations])

function adminHeaders(cookie: string, confirmToken?: string, originHeader: string | null = origin): Record<string, string> {
  return {
    ...(originHeader ? { Origin: originHeader } : {}),
    'Content-Type': 'application/json',
    Cookie: cookie,
    ...(confirmToken ? { 'X-Owner-Confirm-Token': confirmToken } : {}),
  }
}

async function adminApi(
  method: string,
  path: string,
  cookie: string,
  body?: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
) {
  return handleAdminApiRequest({
    request: new Request(origin + path, {
      method,
      headers: { ...adminHeaders(cookie, extraHeaders['X-Owner-Confirm-Token'] ?? undefined, extraHeaders['Origin'] ?? origin), ...extraHeaders },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env: currentAdminEnv as never,
    registry,
    accounts: accountsModule,
  })
}

let currentAdminEnv: Record<string, unknown> = {}

function makeAdminEnv(env: Record<string, unknown>) {
  currentAdminEnv = {
    ...env,
    DEMO_MODE: 'false',
    A7S_ADMIN_AUTH: 'account',
    A7S_DOMAIN: new URL(origin).host,
  }
  return currentAdminEnv
}

async function grantRole(sqlite: ReturnType<typeof fixture>['sqlite'], userId: string, roleCode: string) {
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at)
       SELECT ?, r.id, 'seed', unixepoch() FROM starter_admin_roles r WHERE r.code = ? OR r.id = ?`,
    )
    .run(userId, roleCode, roleCode)
}

async function createSessionUser(f: ReturnType<typeof fixture>, suffix: string, email?: string) {
  const u = await seedIdentity(f.sqlite, suffix)
  const loginHashValue = email ? await loginHash(f.env, 'email:' + email) : `hash-${suffix}`
  f.sqlite.prepare('UPDATE starter_users SET login_hash = ?, email_verified = 1 WHERE id = ?').run(loginHashValue, u.context.userId)
  return u
}

async function startViewAsFor(
  adminUser: { context: { userId: string; accountId: string }; cookie: string },
  target: { context: { userId: string; accountId: string } },
  extraBody: Record<string, unknown> = {},
) {
  const res = await adminApi('POST', '/api/admin/view-as/start', adminUser.cookie, {
    targetUserId: target.context.userId,
    targetAccountId: target.context.accountId,
    reason: 'Investigating ticket #12345 reported slow ledger',
    ...extraBody,
  })
  return res
}

test('permission registration: admin.users.view_as is human-only & sensitive, admin.redeem.export is sensitive and enforced', async () => {
  assert.ok(HUMAN_ONLY_CAPABILITIES.has('admin.users.view_as'))
  assert.ok(SENSITIVE_PERMISSIONS.has('admin.users.view_as'))
  assert.ok(SENSITIVE_PERMISSIONS.has('admin.redeem.export'))
  assert.throws(() => validateAgentCapabilities(['admin.users.view_as']), (err: unknown) => {
    return Boolean(err && typeof err === 'object' && 'status' in err && err.status === 403)
  })
  assert.equal(matchPermission('admin.users.view_as', new Set(['admin.*'])), false)
  assert.equal(matchPermission('admin.users.view_as', new Set(['admin.users.*'])), false)
  assert.equal(matchPermission('admin.users.view_as', new Set(['admin.users.view_as'])), true)
  assert.equal(matchPermission('admin.users.view_as', new Set(['*'])), true)
  assert.equal(matchPermission('admin.redeem.export', new Set(['admin.*', 'admin.redeem.*'])), false)

  const exportOp = commerceAdminOperations.find(op => op.id === 'redeem.codes.export_csv')
  assert.equal(exportOp?.capability, 'admin.redeem.export')

  const f = fixture()
  const env = makeAdminEnv(f.env)
  const adminWithWriteOnly = await createSessionUser(f, 'redeem-export-denied', 'rw@example.test')
  await grantRole(f.sqlite, adminWithWriteOnly.context.userId, 'role_admin')
  f.sqlite
    .prepare(
      `INSERT OR IGNORE INTO starter_admin_role_permissions(role_id, permission_code) VALUES ('role_admin', 'admin.redeem.write')`,
    )
    .run()
  const denied = await adminApi('POST', '/api/admin/redeem/codes/export', adminWithWriteOnly.cookie, {})
  assert.equal(denied.status, 403, 'admin.redeem.write alone can no longer export plaintext CSV')

  // Grant admin.redeem.export explicitly via dedicated custom role -> export succeeds.
  const allowed = await createSessionUser(f, 'redeem-export-allowed', 'exp@example.test')
  await grantRole(f.sqlite, allowed.context.userId, 'role_admin')
  const roleId = 'role_custom_exporter'
  f.sqlite
    .prepare("INSERT INTO starter_admin_roles(id, code, name, status, is_system, created_at, updated_at) VALUES (?, 'exporter_role', 'Exporter', 'active', 0, unixepoch(), unixepoch())")
    .run(roleId)
  f.sqlite.prepare("INSERT OR IGNORE INTO starter_admin_role_permissions(role_id, permission_code) VALUES (?, 'admin.access'), (?, 'admin.redeem.export')").run(roleId, roleId)
  await grantRole(f.sqlite, allowed.context.userId, 'exporter_role')
  const tokenEnv = env as never
  const actorId = `rbac:${allowed.context.userId}`
  const confirm = (await issueAdminConfirmToken(tokenEnv, actorId))!
  const okExport = await handleAdminApiRequest({
    request: new Request(origin + '/api/admin/redeem/codes/export', {
      method: 'POST',
      headers: adminHeaders(allowed.cookie, confirm),
      body: JSON.stringify({}),
    }),
    env: tokenEnv,
    registry,
    accounts: accountsModule,
  })
  assert.equal(okExport.status, 200)
  assert.ok(typeof (await okExport.json()).csv === 'string')
})

test('View-As start guards: human-only (Agent/Bearer 403), capability 403, root owner 403, self, deleted target, reason & account IDOR', async () => {
  const f = fixture()
  makeAdminEnv(f.env)
  Object.assign(f.env, {
    A7S_ADMIN_AUTH: 'account',
    A7S_OWNER_EMAIL: 'rootboss@example.com',
  })
  makeAdminEnv(f.env)

  const superAdmin = await createSessionUser(f, 'va-super', 'superadmin@example.test')
  await grantRole(f.sqlite, superAdmin.context.userId, 'role_super_admin')
  const regularAdmin = await createSessionUser(f, 'va-regular', 'regadmin@example.test')
  await grantRole(f.sqlite, regularAdmin.context.userId, 'role_admin')
  const target = await createSessionUser(f, 'va-target', 'customer@example.test')
  const rootTarget = await createSessionUser(f, 'va-root-target', 'rootboss@example.com')
  const deletedTarget = await createSessionUser(f, 'va-deleted', 'deleted@example.test')
  f.sqlite.prepare('INSERT INTO starter_user_status(user_id, deleted_at) VALUES (?, unixepoch())').run(deletedTarget.context.userId)

  // Non-admin.users.view_as human admin -> 403.
  const noPerm = await startViewAsFor(regularAdmin, target)
  assert.equal(noPerm.status, 403)

  // Bearer Agent header (even alongside super admin cookie) -> 403 on start/status/exit.
  for (const [method, path] of [['POST', '/api/admin/view-as/start'], ['GET', '/api/admin/view-as/status'], ['POST', '/api/admin/view-as/exit']] as const) {
    const res = await handleAdminApiRequest({
      request: new Request(origin + path, {
        method,
        headers: { ...adminHeaders(superAdmin.cookie), Authorization: 'Bearer a7s_adm_fake_key_1234567890' },
        ...(method === 'POST' ? { body: JSON.stringify({ targetUserId: target.context.userId, reason: 'agent probe attempt' }) } : {}),
      }),
      env: currentAdminEnv as never,
      registry,
      accounts: accountsModule,
    })
    assert.equal(res.status, 403, `${method} ${path} must reject Bearer Agent with 403`)
  }

  // Root Owner target -> 403 root_owner_protected.
  const rootRes = await startViewAsFor(superAdmin, rootTarget)
  assert.equal(rootRes.status, 403)
  assert.equal((await rootRes.json()).error, 'root_owner_protected')

  // Self target -> 400.
  assert.equal((await startViewAsFor(superAdmin, superAdmin)).status, 400)

  // Soft-deleted target -> 404.
  assert.equal((await startViewAsFor(superAdmin, deletedTarget)).status, 404)

  // Bad reason length -> 400.
  assert.equal((await startViewAsFor(superAdmin, target, { reason: 'x' })).status, 400)
  assert.equal((await startViewAsFor(superAdmin, target, { reason: 'x'.repeat(201) })).status, 400)

  // Cross-user targetAccountId (IDOR) -> 404.
  assert.equal(
    (await startViewAsFor(superAdmin, target, { targetAccountId: superAdmin.context.accountId })).status,
    404,
  )

  // Valid start: cookie flags, D1 row, audit.
  const ok = await startViewAsFor(superAdmin, target)
  assert.equal(ok.status, 200)
  const okBody = await ok.json()
  assert.equal(okBody.ok, true)
  assert.equal(okBody.targetUserId, target.context.userId)
  assert.equal(okBody.targetAccountId, target.context.accountId)
  assert.equal(okBody.ttlSeconds, 900)

  const setCookie = ok.headers.get('set-cookie')!
  assert.match(setCookie, /^starter_view_as=/)
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Lax/)
  assert.match(setCookie, /Max-Age=900/)
  assert.match(setCookie, /Path=\//)
  assert.match(setCookie, /Secure/)
  assert.ok(!setCookie.includes('starter_account='), 'starter_account cookie is never touched or overwritten')
  assert.equal(ok.headers.getSetCookie().length, 1)

  // Exit and verify alias start path /api/admin/users/:id/view-as/start also works cleanly.
  const exitFirst = await adminApi('POST', '/api/admin/view-as/exit', `${superAdmin.cookie}; ${setCookie.split(';')[0]}`)
  assert.equal(exitFirst.status, 200)
  const aliasStart = await adminApi('POST', `/api/admin/users/${target.context.userId}/view-as/start`, superAdmin.cookie, { reason: 'Alias route start test' })
  assert.equal(aliasStart.status, 200)

  const rawViewAsCookie = setCookie.split(';')[0]!.slice('starter_view_as='.length)
  const dbRow = f.sqlite.prepare('SELECT * FROM starter_admin_view_as_sessions WHERE id = ?').get(okBody.sessionId) as {
    token_hash: string; expires_at: number; created_at: number
  }
  assert.ok(dbRow)
  assert.notEqual(dbRow.token_hash, rawViewAsCookie, 'raw cookie token never stored in D1')
  assert.equal(dbRow.expires_at - dbRow.created_at, 900)
  assert.ok(f.sqlite.prepare("SELECT 1 FROM starter_admin_audit WHERE action = 'view_as_started'").get())

  // DDL CHECK hard cap: 901 seconds rejected, 900 accepted, <= created_at rejected.
  assert.throws(
    () => f.sqlite.prepare(`INSERT INTO starter_admin_view_as_sessions(
      id, token_hash, admin_actor_id, target_user_id, target_account_id, reason, created_at, expires_at
    ) VALUES ('ck901', ?, 'a', ?, ?, 'test reason', 1000, 1901)`).run('f'.repeat(64), target.context.userId, target.context.accountId),
    /CHECK constraint failed/,
  )
  assert.throws(
    () => f.sqlite.prepare(`INSERT INTO starter_admin_view_as_sessions(
      id, token_hash, admin_actor_id, target_user_id, target_account_id, reason, created_at, expires_at
    ) VALUES ('ck0', ?, 'a', ?, ?, 'test reason', 1000, 1000)`).run('e'.repeat(64), target.context.userId, target.context.accountId),
    /CHECK constraint failed/,
  )
})

test('4-layer defense: read-only target context, scopeGuard 0, sanitized DTOs, write 403s with deduped audit, SupportChat HMAC suppression', async () => {
  const f = fixture()
  makeAdminEnv(f.env)
  const admin = await createSessionUser(f, 'va-layer-admin', 'vaadmin@example.test')
  await grantRole(f.sqlite, admin.context.userId, 'role_super_admin')
  const target = await createSessionUser(f, 'va-layer-target', 'vabuyer@example.test')

  // Give target a real paid pack so View-As reads return target's entitlements (not admin's 0).
  const packSku = 'va-pack'
  f.env.COMMERCE_CATALOG = JSON.stringify({ defaultProvider: 'stripe', products: [setting({ sku: packSku, refs: { stripe: 'price_va_pack' } })] })
  const ordered = await checkout(f.db, f.env, {
    stripe: {
      async create(o: { id: string }) { return { id: 'cs_' + o.id, url: 'https://checkout.example.test/' + o.id } },
      async read() { return { eventId: 'x' } },
      async portal() { return 'https://checkout.example.test/portal' },
    },
  }, target.context, packSku, 'va-target-pack-key-1', 'en')
  const ord = f.sqlite.prepare('SELECT * FROM starter_orders WHERE id = ?').get(ordered.order)
  const orderRow = ord as Parameters<typeof paymentProof>[1]
  await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_va_pack_pay_1', {
    type: 'payment', order: { id: orderRow.id, proof: await paymentProof(f.env, orderRow) },
    payment: 'pay_va_target_1', cycle: 'one', currency: 'USD', product: orderRow.product_ref,
    amount: 1000, list: 1000, due: 1000,
  })

  // Target also has agent tokens and an encrypted support ticket reply email (must be suppressed in View-As).
  f.sqlite.prepare('INSERT INTO starter_agent_tokens(token_hash, user_id, account_id, expires) VALUES (?, ?, ?, unixepoch() + 3600)')
    .run('a'.repeat(64), target.context.userId, target.context.accountId)
  f.sqlite.prepare(
    `INSERT INTO starter_support_tickets(id, user_id, account_id, reply_email_hash, reply_email_encrypted, subject, category, status, created_at, updated_at)
     VALUES ('ticket_va_1', ?, ?, 'h', 'enc:v1:SUPER_SECRET_CIPHERTEXT', 'Billing question about invoice', 'billing', 'open', unixepoch(), unixepoch())`,
  ).run(target.context.userId, target.context.accountId)

  const started = await startViewAsFor(admin, target)
  assert.equal(started.status, 200)
  const vaCookie = started.headers.get('set-cookie')!.split(';')[0]!
  const bothCookies = `${admin.cookie}; ${vaCookie}`

  // Layer 3: resolveAccount returns view_as read context (never admin identity even with starter_account also present).
  const ctx = await resolveAccount(request('account', undefined, bothCookies), f.env)
  assert.equal(ctx.source, 'view_as')
  assert.equal(ctx.permission, 'read')
  assert.equal(ctx.readOnlyViewAs, true)
  assert.equal(ctx.userId, target.context.userId)
  assert.equal(ctx.accountId, target.context.accountId)
  assert.equal(scopeGuard(ctx).condition, '0')
  await assert.rejects(
    savePreferences(f.db, ctx, { name: 'Hacked Name', lowBalance: false, revision: 0 }),
    /scope_changed|forbidden/,
  )
  assert.notEqual((f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_preferences WHERE user_id = ? AND display_name = ?').get(target.context.userId, 'Hacked Name') as { n: number }).n, 1)

  // Read endpoints work with target data, no raw tokens, no decrypted/encrypted reply emails, no-store cache.
  const acctRes = await commerce(request('account', undefined, bothCookies), f.env)
  assert.equal(acctRes.status, 200)
  assert.match(acctRes.headers.get('cache-control') ?? '', /no-store/)
  assert.equal((await acctRes.json()).accountId, target.context.accountId)

  const entRes = await commerce(request('entitlements', undefined, bothCookies), f.env)
  assert.equal(entRes.status, 200)
  assert.equal((await entRes.json()).units, 100)

  const ledgerRes = await commerce(request('credits/ledger', undefined, bothCookies), f.env)
  assert.equal(ledgerRes.status, 200)
  assert.equal((await ledgerRes.json()).batches.length, 1)

  const keysRes = await commerce(request('keys', undefined, bothCookies), f.env)
  assert.equal(keysRes.status, 200)
  assert.deepEqual((await keysRes.json()).items, [])

  const ticketsRes = await commerce(request('tickets', undefined, bothCookies), f.env)
  assert.equal(ticketsRes.status, 200)
  const ticketsText = JSON.stringify(await ticketsRes.json())
  assert.ok(!ticketsText.includes('enc:v1:SUPER_SECRET_CIPHERTEXT'))
  const ticketDetailRes = await commerce(request('tickets/ticket_va_1', undefined, bothCookies), f.env)
  assert.equal(ticketDetailRes.status, 200)
  const detailText = await ticketDetailRes.text()
  assert.ok(!detailText.includes('SUPER_SECRET_CIPHERTEXT'))
  assert.ok(!detailText.includes('replyEmailEncrypted'))

  // /api/admin/view-as/status returns active banner DTO.
  const statusRes = await adminApi('GET', '/api/admin/view-as/status', bothCookies)
  assert.equal(statusRes.status, 200)
  const statusBody = await statusRes.json()
  assert.equal(statusBody.active, true)
  assert.equal(statusBody.targetUserId, target.context.userId)
  assert.equal(statusBody.targetAccountId, target.context.accountId)
  assert.equal(typeof statusBody.sessionId, 'string')

  // Layer 1: every non-GET/HEAD/OPTIONS mutation blocked with 403 view_as_read_only (including /_serverFn, /mcp, media, admin, commerce).
  const blockedPaths = [
    '/api/commerce/profile',
    '/api/commerce/checkout',
    '/api/commerce/redeem-code',
    '/api/commerce/logout',
    '/api/commerce/switch',
    '/api/commerce/account/delete',
    '/api/media/jobs',
    '/api/v1/media/generations',
    '/api/admin/users/' + target.context.userId + '/ban',
    '/api/admin/reviews/resolve',
    '/api/admin/settings',
    '/api/admin/view-as/start',
    '/api/owner/agents',
    '/mcp',
    '/_serverFn/someMutationFn',
  ]
  for (const p of blockedPaths) {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      let called = false
      const res = await withViewAsGuard(
        new Request(origin + p, { method, headers: { Cookie: bothCookies, Origin: origin }, body: '{}' }),
        f.env,
        async () => {
          called = true
          return new Response('should never reach handler')
        },
      )
      assert.equal(res.status, 403, `${method} ${p}`)
      assert.equal(called, false, `handler must not run for ${method} ${p}`)
      const body = await res.json()
      assert.equal(body.error, 'view_as_read_only')
      assert.equal(body.message, VIEW_AS_READ_ONLY_MESSAGE)
    }
  }

  // Also blocked through handleAdminApiRequest and commerce() directly.
  const adminDirect = await adminApi('POST', '/api/admin/users/' + target.context.userId + '/ban', bothCookies, { reason: 'try ban in view as' })
  assert.equal(adminDirect.status, 403)
  assert.equal((await adminDirect.json()).error, 'view_as_read_only')
  const commerceDirect = await commerce(request('profile', { name: 'Nope', lowBalance: false, revision: 0 }, bothCookies), f.env)
  assert.equal(commerceDirect.status, 403)
  assert.equal((await commerceDirect.json()).error, 'view_as_read_only')

  // 30s dedup on view_as_write_blocked audit per session+method+path via outer guard.
  const vaSessionRow = f.sqlite.prepare('SELECT id FROM starter_admin_view_as_sessions WHERE target_user_id = ? ORDER BY created_at DESC LIMIT 1').get(target.context.userId) as { id: string }
  // Earlier loop generated multiple audits for distinct paths; check one specific path dedups on repeated identical calls.
  const beforeDedup = (f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_admin_audit WHERE action = 'view_as_write_blocked'").get() as { n: number }).n
  for (let i = 0; i < 4; i++) {
    await withViewAsGuard(
      new Request(origin + '/api/commerce/team', { method: 'POST', headers: { Cookie: bothCookies }, body: '{}' }),
      f.env,
      async () => new Response('never'),
    )
  }
  const afterDedup = (f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_admin_audit WHERE action = 'view_as_write_blocked'").get() as { n: number }).n
  assert.equal(afterDedup - beforeDedup, 1, 'repeated blocked writes deduplicated per session+method+path within 30s')

  // Layer 4 support chat gate: support-context ALWAYS returns exact suppression object during View-As, never an HMAC.
  const scRes = await commerce(request('support-context', undefined, bothCookies), f.env)
  assert.equal(scRes.status, 200)
  assert.deepEqual(await scRes.json(), { signedIn: false, viewingAs: true, widgetSuppressed: true })

  // Even an invalid/expired View-As cookie still suppresses support chat widget (never mints HMAC).
  const fakeExpired = 'starter_view_as=v1.' + '0'.repeat(32) + '.' + '0'.repeat(64)
  const scStale = await commerce(request('support-context', undefined, `${admin.cookie}; ${fakeExpired}`), f.env)
  assert.deepEqual(await scStale.json(), { signedIn: false, viewingAs: true, widgetSuppressed: true })

  // /api/commerce/session viewAs payload present during View-As.
  const sessRes = await commerce(request('session', undefined, bothCookies), f.env)
  assert.equal(sessRes.status, 200)
  const sessBody = await sessRes.json()
  assert.equal(sessBody.viewAs.active, true)
  assert.equal(sessBody.viewAs.targetUserId, target.context.userId)

  // Normal non-View-As user support-context is NOT suppressed.
  const normalSc = await commerce(request('support-context', undefined, target.cookie), f.env)
  assert.equal(normalSc.status, 200)
  assert.equal((await normalSc.json()).signedIn, true)

  // Exit: same-origin check, revokes D1 row, audits view_as_ended, clears cookie with matching Path=/ and Max-Age=0.
  const crossExit = await adminApi('POST', '/api/admin/view-as/exit', bothCookies, {}, { Origin: 'https://evil.example.test' })
  assert.equal(crossExit.status, 403)
  assert.equal(f.sqlite.prepare('SELECT revoked_at FROM starter_admin_view_as_sessions WHERE id = ?').get(vaSessionRow.id).revoked_at, null)

  const exitRes = await adminApi('POST', '/api/admin/view-as/exit', bothCookies)
  assert.equal(exitRes.status, 200)
  assert.equal((await exitRes.json()).ok, true)
  const exitSetCookie = exitRes.headers.get('set-cookie')!
  assert.match(exitSetCookie, /starter_view_as=;/)
  assert.match(exitSetCookie, /Max-Age=0/)
  assert.match(exitSetCookie, /Path=\//)
  assert.ok(f.sqlite.prepare("SELECT 1 FROM starter_admin_audit WHERE action = 'view_as_ended'").get())
  assert.notEqual(f.sqlite.prepare('SELECT revoked_at FROM starter_admin_view_as_sessions WHERE id = ?').get(vaSessionRow.id).revoked_at, null)

  // After exit, old View-As cookie is dead (status inactive and resolveAccount never falls back to admin session silently).
  const statusAfter = await adminApi('GET', '/api/admin/view-as/status', bothCookies)
  assert.deepEqual(await statusAfter.json(), { active: false })
  await assert.rejects(resolveAccount(request('account', undefined, bothCookies), f.env), (err: unknown) => {
    return Boolean(err && typeof err === 'object' && 'status' in err && err.status === 401)
  })
})

test('Layer 2 live revalidation: demotion to viewer, ban, admin logout, and expiry invalidate on very next request and clear cookie', async () => {
  for (const scenario of ['demote', 'ban', 'logout', 'expiry'] as const) {
    const f = fixture()
    makeAdminEnv(f.env)
    const admin = await createSessionUser(f, 'l2-admin-' + scenario, `l2admin-${scenario}@example.test`)
    const otherOwner = await createSessionUser(f, 'l2-other-owner-' + scenario)
    await grantRole(f.sqlite, otherOwner.context.userId, 'role_super_admin')
    // Give admin a dedicated operator role with admin.access + admin.users.view_as so demotion to viewer
    // keeps admin.access (proving we check admin.users.view_as, NOT admin.access) and never violates Last-Owner.
    f.sqlite
      .prepare("INSERT INTO starter_admin_roles(id, code, name, status, is_system, created_at, updated_at) VALUES ('role_va_op', 'va_op', 'VA Operator', 'active', 0, unixepoch(), unixepoch())")
      .run()
    f.sqlite
      .prepare("INSERT OR IGNORE INTO starter_admin_role_permissions(role_id, permission_code) VALUES ('role_va_op', 'admin.access'), ('role_va_op', 'admin.users.view_as')")
      .run()
    await grantRole(f.sqlite, admin.context.userId, 'va_op')
    const target = await createSessionUser(f, 'l2-target-' + scenario)

    const started = await startViewAsFor(admin, target)
    assert.equal(started.status, 200, scenario + ' start ok')
    const vaCookie = started.headers.get('set-cookie')!.split(';')[0]!
    const both = `${admin.cookie}; ${vaCookie}`
    const sessionId = (await started.clone().json()).sessionId

    // Sanity: active before change.
    assert.equal((await commerce(request('account', undefined, both), f.env)).status, 200)

    if (scenario === 'demote') {
      f.sqlite.prepare("DELETE FROM starter_admin_user_roles WHERE user_id = ?").run(admin.context.userId)
      await grantRole(f.sqlite, admin.context.userId, 'role_viewer')
    } else if (scenario === 'ban') {
      f.sqlite.prepare('INSERT INTO starter_user_status(user_id, banned_at) VALUES (?, unixepoch())').run(admin.context.userId)
    } else if (scenario === 'logout') {
      f.sqlite.prepare('DELETE FROM starter_sessions WHERE user_id = ?').run(admin.context.userId)
    } else {
      f.sqlite.prepare('UPDATE starter_admin_view_as_sessions SET created_at = unixepoch() - 1000, expires_at = unixepoch() - 200 WHERE id = ?').run(sessionId)
    }

    // Very next customer API request immediately fails 401 (never falls back to starter_account admin session).
    const nextRes = await commerce(request('account', undefined, both), f.env)
    assert.equal(nextRes.status, 401, `${scenario}: customer route rejects immediately`)
    const nextLookup = await resolveActiveViewAsSession(new Request(origin + '/api/commerce/account', { headers: { Cookie: both } }), f.env)
    assert.equal(nextLookup.session, null, `${scenario}: guard lookup session invalid`)

    // Guard wrapper clears View-As cookie on GET response (Max-Age=0) with X-A7s-View-As: inactive.
    const guarded = await withViewAsGuard(
      new Request(origin + '/account', { headers: { Cookie: both } }),
      f.env,
      async () => new Response('page'),
    )
    assert.equal(guarded.headers.get('x-a7s-view-as'), 'inactive')
    assert.match(guarded.headers.get('set-cookie') ?? '', /Max-Age=0/)

    // Status endpoint reports inactive (or 403 if admin principal no longer human active — check via direct cookie clear path).
    if (scenario === 'demote' || scenario === 'expiry') {
      const st = await adminApi('GET', '/api/admin/view-as/status', both)
      if (st.status === 200) {
        assert.equal((await st.json()).active, false)
      }
    }

    // Exit STILL succeeds even when admin was demoted or View-As session became invalid (only way out without manual cookie clear).
    const exit = await adminApi('POST', '/api/admin/view-as/exit', both)
    assert.equal(exit.status, 200, `${scenario}: exit always reachable`)
    assert.match(exit.headers.get('set-cookie') ?? '', /Max-Age=0/)
  }
})

test('0012 Last-Owner triggers block concurrent ban, role deactivation, and * permission removal while TS maps 409 last_owner_protected', async () => {
  const f = fixture()
  makeAdminEnv(f.env)
  Object.assign(f.env, { A7S_OWNER_EMAIL: 'lastowner-root@example.test' })
  makeAdminEnv(f.env)

  const rootOwner = await createSessionUser(f, 'lo-root', 'lastowner-root@example.test')
  const ownerA = await createSessionUser(f, 'lo-owner-a', 'ownera@example.test')
  const ownerB = await createSessionUser(f, 'lo-owner-b', 'ownerb@example.test')
  await grantRole(f.sqlite, ownerA.context.userId, 'role_super_admin')
  await grantRole(f.sqlite, ownerB.context.userId, 'role_super_admin')

  const { sqlite, db, env } = f

  // 1. Concurrent ban protection via BEFORE INSERT and BEFORE UPDATE triggers.
  sqlite.prepare('INSERT INTO starter_user_status(user_id, banned_at, banned_until) VALUES (?, unixepoch(), NULL)').run(ownerA.context.userId)
  assert.throws(
    () => sqlite.prepare('INSERT INTO starter_user_status(user_id, banned_at) VALUES (?, unixepoch())').run(ownerB.context.userId),
    /last_owner_protected/,
  )
  // Update variant: seed B status row first with NULL ban, then try banning B -> BEFORE UPDATE trigger aborts.
  sqlite.prepare('INSERT OR IGNORE INTO starter_user_status(user_id, banned_at) VALUES (?, NULL)').run(ownerB.context.userId)
  assert.throws(
    () => sqlite.prepare('UPDATE starter_user_status SET banned_at = unixepoch() WHERE user_id = ?').run(ownerB.context.userId),
    /last_owner_protected/,
  )
  assert.equal(sqlite.prepare('SELECT banned_at FROM starter_user_status WHERE user_id = ?').get(ownerB.context.userId).banned_at, null)

  // TS adminBanOrUnbanUser on last active owner B returns 409 last_owner_protected.
  const rootPrincipal: AdminPrincipal = {
    kind: 'human_owner', actorId: `owner:${rootOwner.context.userId}`, userId: rootOwner.context.userId,
    roles: ['super_admin'], capabilities: new Set(['*']), authMethod: 'account_session', isEnvOwner: true,
  }
  await assert.rejects(
    adminBanOrUnbanUser(db as unknown as AdminDatabase, rootPrincipal, { userId: ownerB.context.userId, action: 'ban', reason: 'try banning last owner' }, env),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'status' in err && err.status === 409 && 'code' in err && err.code === 'last_owner_protected'),
  )

  // Unban A -> now B can be banned safely (another verified owner is active).
  sqlite.prepare('UPDATE starter_user_status SET banned_at = NULL WHERE user_id = ?').run(ownerA.context.userId)
  await adminBanOrUnbanUser(db as unknown as AdminDatabase, rootPrincipal, { userId: ownerB.context.userId, action: 'ban', reason: 'allowed when two owners active' }, env)
  assert.notEqual(sqlite.prepare('SELECT banned_at FROM starter_user_status WHERE user_id = ?').get(ownerB.context.userId).banned_at, null)
  // Restore B active for role tests.
  await adminBanOrUnbanUser(db as unknown as AdminDatabase, rootPrincipal, { userId: ownerB.context.userId, action: 'unban', reason: 'restore B' }, env)
  sqlite.prepare('UPDATE starter_user_status SET banned_at = NULL WHERE user_id = ?').run(ownerA.context.userId)

  // 2. Role deactivation trigger & * permission DELETE / UPDATE triggers with raw SQL.
  assert.throws(
    () => sqlite.prepare("UPDATE starter_admin_roles SET status = 'inactive' WHERE id = 'role_super_admin'").run(),
    /last_owner_protected/,
  )
  assert.throws(
    () => sqlite.prepare("DELETE FROM starter_admin_role_permissions WHERE role_id = 'role_super_admin' AND permission_code = '*'").run(),
    /last_owner_protected/,
  )
  assert.throws(
    () => sqlite.prepare("UPDATE starter_admin_role_permissions SET permission_code = 'admin.users.read' WHERE role_id = 'role_super_admin' AND permission_code = '*'").run(),
    /last_owner_protected/,
  )
  // Deleting non-* permission from role_super_admin is fine (owners unaffected).
  sqlite.prepare("DELETE FROM starter_admin_role_permissions WHERE role_id = 'role_super_admin' AND permission_code = 'admin.users.view_as'").run()
  assert.equal(sqlite.prepare('SELECT status FROM starter_admin_roles WHERE id = ?').get('role_super_admin').status, 'active')
  assert.ok(sqlite.prepare("SELECT 1 FROM starter_admin_role_permissions WHERE role_id = 'role_super_admin' AND permission_code = '*'").get())

  // 3. HTTP control-plane routes map Last-Owner rejections to HTTP 409 { error: 'last_owner_protected' }.
  const rootConfirm = (await issueAdminConfirmToken(env as never, `owner:${rootOwner.context.userId}`))!

  // Deactivate sole super_admin role via HTTP PATCH (make only 1 active owner by banning B via SQL first).
  sqlite.prepare('UPDATE starter_user_status SET banned_at = unixepoch(), banned_until = NULL WHERE user_id = ?').run(ownerB.context.userId)
  // Demote B's role binding to viewer too so B does not count as active owner even if unbanned — keep banned B as non-active owner.
  const rolePatch = await handleAdminApiRequest({
    request: new Request(origin + '/api/admin/rbac/roles/role_super_admin', {
      method: 'PATCH',
      headers: adminHeaders(rootOwner.cookie, rootConfirm),
      body: JSON.stringify({ status: 'inactive' }),
    }),
    env: currentAdminEnv as never,
    registry,
    accounts: accountsModule,
  })
  assert.equal(rolePatch.status, 409)
  assert.equal((await rolePatch.json()).error, 'last_owner_protected')

  const permPut = await handleAdminApiRequest({
    request: new Request(origin + '/api/admin/rbac/roles/role_super_admin/permissions', {
      method: 'PUT',
      headers: adminHeaders(rootOwner.cookie, rootConfirm),
      body: JSON.stringify({ permissions: ['admin.access'] }),
    }),
    env: currentAdminEnv as never,
    registry,
    accounts: accountsModule,
  })
  assert.equal(permPut.status, 409)
  assert.equal((await permPut.json()).error, 'last_owner_protected')

  const banHttp = await handleAdminApiRequest({
    request: new Request(origin + `/api/admin/users/${ownerA.context.userId}/ban`, {
      method: 'POST',
      headers: adminHeaders(rootOwner.cookie, rootConfirm),
      body: JSON.stringify({ reason: 'concurrent last owner ban attempt' }),
    }),
    env: currentAdminEnv as never,
    registry,
    accounts: accountsModule,
  })
  assert.equal(banHttp.status, 409)
  assert.equal((await banHttp.json()).error, 'last_owner_protected')

  // Verify A remains unbanned and active after all failed HTTP attempts.
  const aStatus = sqlite.prepare('SELECT banned_at FROM starter_user_status WHERE user_id = ?').get(ownerA.context.userId) as { banned_at: number | null } | undefined
  assert.equal(aStatus?.banned_at ?? null, null)

  // 4. Soft-delete (deleted_at) INSERT / UPDATE triggers & deleteSelfAccount guard on sole active RBAC owner.
  const ownerBStatusExists = sqlite.prepare('SELECT user_id FROM starter_user_status WHERE user_id = ?').get(ownerB.context.userId)
  if (ownerBStatusExists) {
    sqlite.prepare('UPDATE starter_user_status SET banned_at = unixepoch(), banned_until = NULL WHERE user_id = ?').run(ownerB.context.userId)
  } else {
    sqlite.prepare('INSERT INTO starter_user_status(user_id, banned_at, banned_until) VALUES (?, unixepoch(), NULL)').run(ownerB.context.userId)
  }
  sqlite.prepare('DELETE FROM starter_user_status WHERE user_id = ?').run(ownerA.context.userId)
  assert.throws(
    () => sqlite.prepare('INSERT INTO starter_user_status(user_id, deleted_at) VALUES (?, unixepoch())').run(ownerA.context.userId),
    /last_owner_protected/,
  )
  sqlite.prepare('INSERT INTO starter_user_status(user_id, deleted_at) VALUES (?, NULL)').run(ownerA.context.userId)
  assert.throws(
    () => sqlite.prepare('UPDATE starter_user_status SET deleted_at = unixepoch() WHERE user_id = ?').run(ownerA.context.userId),
    /last_owner_protected/,
  )
  await assert.rejects(
    accountsModule.deleteSelfAccount(db, ownerA.context, new URL(origin), 'DELETE'),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'status' in err && err.status === 409 && 'code' in err && err.code === 'last_owner_protected'),
  )
  const ownerAUser = sqlite.prepare('SELECT login_hash, email_verified FROM starter_users WHERE id = ?').get(ownerA.context.userId) as { login_hash: string; email_verified: number }
  assert.equal(ownerAUser.login_hash.startsWith('deleted:'), false)
  assert.equal(ownerAUser.email_verified, 1)
  assert.equal((sqlite.prepare('SELECT deleted_at FROM starter_user_status WHERE user_id = ?').get(ownerA.context.userId) as { deleted_at: number | null }).deleted_at, null)

  // Restore ownerB active -> ownerA can now self-delete cleanly.
  sqlite.prepare('UPDATE starter_user_status SET banned_at = NULL WHERE user_id = ?').run(ownerB.context.userId)
  await accountsModule.deleteSelfAccount(db, ownerA.context, new URL(origin), 'DELETE')
  assert.notEqual((sqlite.prepare('SELECT deleted_at FROM starter_user_status WHERE user_id = ?').get(ownerA.context.userId) as { deleted_at: number | null }).deleted_at, null)
})

test('View-As edge hardenings: Access-JWT-only returns 400 session_required, bad encoding returns 400, unrelated Max-Age=0 still clears View-As cookie', async () => {
  const f = fixture()
  makeAdminEnv(f.env)
  const target = await createSessionUser(f, 'va-edge-target', 'edge-target@example.test')

  // Access-JWT-only principal (no userId / no backing account session) -> 400 session_required.
  const noSessionRes = await handleViewAsAdminHttpRequest(
    new Request(origin + '/api/admin/view-as/start', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetUserId: target.context.userId, reason: 'Access JWT caller check' }),
    }),
    f.env,
    {
      resolvePrincipal: async () => ({
        kind: 'human_owner',
        actorId: 'access:admin@example.test',
        capabilities: new Set(['*']),
      }),
    },
  )
  assert.equal(noSessionRes.status, 400)
  assert.equal((await noSessionRes.json()).error, 'session_required')

  // Malformed percent-encoding in alias route -> clean 400 invalid_target (never 500 URIError).
  const admin = await createSessionUser(f, 'va-edge-admin', 'edge-admin@example.test')
  await grantRole(f.sqlite, admin.context.userId, 'role_super_admin')
  const badEncRes = await adminApi('POST', '/api/admin/users/%E0%A4%A/view-as/start', admin.cookie, { reason: 'Malformed encoding test' })
  assert.equal(badEncRes.status, 400)
  assert.equal((await badEncRes.json()).error, 'invalid_target')

  // Unrelated cookie cleared with Max-Age=0 on downstream response must NOT suppress clearing invalid View-As cookie.
  const bogusViewAs = 'starter_view_as=v1.' + '1'.repeat(32) + '.' + '2'.repeat(64)
  const guarded = await withViewAsGuard(
    new Request(origin + '/account', { headers: { Cookie: bogusViewAs } }),
    f.env,
    async () =>
      new Response('ok', {
        headers: { 'Set-Cookie': 'other_cookie=; Path=/; Max-Age=0' },
      }),
  )
  const setCookies = guarded.headers.getSetCookie()
  assert.ok(setCookies.some(c => c.startsWith('other_cookie=;')))
  assert.ok(setCookies.some(c => c.startsWith('starter_view_as=;') && /Max-Age=0/.test(c)))
})
