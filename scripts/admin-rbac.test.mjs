import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { registerAdminAgentAuthenticator, resolveAdminPrincipal } from '../template/src/admin/auth.ts'
import {
  assertLastOwnerInvariant,
  assertSafeInitialRole,
  assertWithinCeiling,
  HUMAN_ONLY_CAPABILITIES,
  matchPermission,
  SENSITIVE_PERMISSIONS,
  validateAgentCapabilities,
} from '../template/src/admin/control-plane/ceiling.ts'
import {
  assignUserRole,
  createPermission,
  createRole,
  deactivateRole,
  deletePermission,
  listPermissions,
  listRoles,
  setRolePermissions,
  unassignUserRole,
} from '../template/src/admin/rbac.ts'

function createTestDb() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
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
  const wrap = (query, values = []) => {
    const stmt = sqlite.prepare(query)
    return {
      bind: (...next) => wrap(query, next),
      first: async () => stmt.get(...values) ?? null,
      all: async () => ({ results: stmt.all(...values) }),
      run: async () => ({ meta: { changes: Number(stmt.run(...values).changes) } }),
    }
  }
  const db = {
    prepare: query => wrap(query),
    batch: async statements => {
      sqlite.exec('BEGIN')
      try {
        const out = []
        for (const s of statements) out.push(await s.run())
        sqlite.exec('COMMIT')
        return out
      } catch (err) {
        sqlite.exec('ROLLBACK')
        throw err
      }
    },
  }
  return { sqlite, db }
}

const superOwnerPrincipal = {
  kind: 'human_owner',
  actorId: 'owner:u-owner',
  userId: 'u-owner',
  roles: ['super_admin'],
  capabilities: new Set(['*']),
  authMethod: 'account_session',
  isEnvOwner: true,
}

test('sensitive capabilities are excluded from wildcard expansion and agent grants', () => {
  const wildcardCaps = new Set(['admin.*', 'admin.orders.*', 'admin.blog.*'])
  assert.equal(matchPermission('admin.blog.read', wildcardCaps), true)
  assert.equal(matchPermission('admin.blog.write', wildcardCaps), true)
  // Sensitive capabilities MUST NEVER match wildcard grants.
  for (const sensitive of SENSITIVE_PERMISSIONS) {
    if (sensitive === '*') continue
    assert.equal(matchPermission(sensitive, wildcardCaps), false, `wildcard must not grant ${sensitive}`)
  }
  // Exact explicit grant succeeds for non-human-only sensitive capabilities.
  assert.equal(matchPermission('admin.orders.refund', new Set(['admin.orders.refund'])), true)
  // Root '*' matches everything.
  assert.equal(matchPermission('admin.passwords.reset', new Set(['*'])), true)

  // Agent validation forbids wildcards and human-only capabilities.
  assert.throws(() => validateAgentCapabilities(['*']), /Wildcard capability/)
  assert.throws(() => validateAgentCapabilities(['admin.*']), /Wildcard capability/)
  for (const humanCap of HUMAN_ONLY_CAPABILITIES) {
    if (humanCap === '*') continue
    assert.throws(() => validateAgentCapabilities([humanCap]), /Human-only capability/)
  }
  assert.deepEqual(validateAgentCapabilities(['admin.orders.read', 'admin.tickets.reply']), [
    'admin.orders.read',
    'admin.tickets.reply',
  ])
})

test('RBAC CRUD enforces caller ceiling, Last-Owner invariant, and INITIAL_USER_ROLE anti-escalation', async t => {
  const { sqlite, db } = createTestDb()
  t.after(() => sqlite.close())

  sqlite.prepare("INSERT INTO starter_users(id, login_hash, email_verified) VALUES ('u-owner', 'h-owner', 1)").run()
  sqlite.prepare("INSERT INTO starter_users(id, login_hash, email_verified) VALUES ('u-ops', 'h-ops', 1)").run()
  sqlite.prepare("INSERT INTO starter_users(id, login_hash, email_verified) VALUES ('u-member', 'h-member', 1)").run()

  const seededRoles = await listRoles(db)
  assert.ok(seededRoles.some(r => r.code === 'super_admin'))
  assert.ok(seededRoles.some(r => r.code === 'admin'))
  assert.ok(seededRoles.some(r => r.code === 'support'))
  assert.ok(seededRoles.some(r => r.code === 'viewer'))

  const seededPerms = await listPermissions(db)
  assert.ok(seededPerms.length >= 30)

  const superRole = seededRoles.find(r => r.code === 'super_admin')
  const opsRole = seededRoles.find(r => r.code === 'admin')

  // Assign u-owner as the sole super_admin in D1.
  await assignUserRole(db, superOwnerPrincipal, { userId: 'u-owner', roleId: superRole.id })

  // Last-Owner hard invariant blocks removing the sole super_admin or disabling super_admin role.
  await assert.rejects(
    unassignUserRole(db, superOwnerPrincipal, { userId: 'u-owner', roleId: superRole.id }),
    /last active super_admin/,
  )
  await assert.rejects(deactivateRole(db, superOwnerPrincipal, superRole.id), /super_admin role cannot be deactivated/)
  await assert.rejects(
    setRolePermissions(db, superOwnerPrincipal, { roleId: superRole.id, permissions: ['admin.access'] }),
    /super_admin role cannot be deactivated/,
  )
  await assert.rejects(assertLastOwnerInvariant(db, { excludeUserId: 'u-owner' }), /last active super_admin/)

  // Caller ceiling blocks a narrower RBAC admin from granting permissions they do not hold.
  const narrowAdmin = {
    kind: 'human_rbac',
    actorId: 'rbac:u-ops',
    userId: 'u-ops',
    roles: ['admin'],
    capabilities: new Set(['admin.access', 'admin.rbac.read', 'admin.rbac.write', 'admin.blog.read']),
    authMethod: 'account_session',
    isEnvOwner: false,
  }
  assert.throws(() => assertWithinCeiling(narrowAdmin, ['admin.orders.refund']), /exceed caller ceiling/)
  await assert.rejects(
    createRole(db, narrowAdmin, { code: 'escalated', name: 'Escalated', permissions: ['admin.orders.refund'] }),
    /above your own ceiling/,
  )
  await assert.rejects(
    assignUserRole(db, narrowAdmin, { userId: 'u-member', roleId: superRole.id }),
    /exceed your ceiling/,
  )

  // Agent principals are strictly forbidden from mutating RBAC.
  const agentPrincipal = {
    kind: 'admin_agent',
    actorId: 'agent:a1',
    agentId: 'a1',
    keyId: 'k1',
    capabilities: new Set(['admin.orders.read']),
    policy: {
      maxCreditsPerAdjust: 100,
      maxCreditsPerDay: 500,
      maxBansPerHour: 2,
      readRateLimitPerMin: 60,
      writeRateLimitPerMin: 10,
      requireApprovalFor: [],
      approvalTtlSeconds: 3600,
      readOnlyMode: false,
    },
  }
  await assert.rejects(
    createRole(db, agentPrincipal, { code: 'bot_role', name: 'Bot Role' }),
    /human administrator/,
  )

  // Custom role & non-privileged INITIAL_USER_ROLE validation.
  const customPerm = await createPermission(db, superOwnerPrincipal, {
    code: 'community.posts.create',
    resource: 'community',
    action: 'create',
    title: 'Create Community Posts',
  })
  const memberRole = await createRole(db, superOwnerPrincipal, {
    code: 'community_member',
    name: 'Community Member',
    permissions: [customPerm.code],
  })
  await assert.doesNotReject(assertSafeInitialRole(db, memberRole.code))
  // Privileged roles must be rejected for INITIAL_USER_ROLE (both system roles and custom roles with admin.* grants).
  await assert.rejects(assertSafeInitialRole(db, 'super_admin'), /privileged admin role/)
  await assert.rejects(assertSafeInitialRole(db, opsRole.code), /privileged admin role/)
  const customAdminRole = await createRole(db, superOwnerPrincipal, {
    code: 'sneaky_admin',
    name: 'Sneaky Admin',
    permissions: ['admin.orders.read'],
  })
  await assert.rejects(assertSafeInitialRole(db, customAdminRole.code), /administrative permissions/)

  await deletePermission(db, superOwnerPrincipal, customPerm.id)
})

test('resolveAdminPrincipal never falls back from Authorization Bearer to session cookies', async t => {
  const { sqlite, db } = createTestDb()
  t.after(() => {
    registerAdminAgentAuthenticator(null)
    sqlite.close()
  })
  sqlite.prepare("INSERT INTO starter_environment VALUES (1, 'https://admin.example.test', 'test')").run()
  sqlite.prepare("INSERT INTO starter_users(id, login_hash, email_verified) VALUES ('u-rbac', 'h-rbac', 1)").run()
  const opsRole = (await listRoles(db)).find(r => r.code === 'admin')
  await assignUserRole(db, superOwnerPrincipal, { userId: 'u-rbac', roleId: opsRole.id })

  const env = {
    COMMERCE_DB: db,
    COMMERCE_ORIGIN: 'https://admin.example.test',
    COMMERCE_MODE: 'test',
    DEMO_MODE: 'false',
    COMMERCE_AUTH_SECRET: 's'.repeat(40),
    A7S_DOMAIN: 'admin.example.test',
    A7S_ADMIN_AUTH: 'account',
    A7S_OWNER_EMAIL: 'someone-else@example.test',
  }
  const mockAccounts = {
    async resolveAccount() {
      return { source: 'session', kind: 'personal', role: 'owner', userId: 'u-rbac', emailVerified: true }
    },
    async reviewAuthorized() {
      return false
    },
  }

  // Verified personal session with RBAC ops_admin resolves as human_rbac.
  const okReq = new Request('https://admin.example.test/api/admin/session', {
    headers: { Cookie: 'starter_account=valid-token' },
  })
  const principal = await resolveAdminPrincipal(okReq, env, mockAccounts)
  assert.equal(principal?.kind, 'human_rbac')
  assert.equal(principal?.capabilities.has('admin.orders.read'), true)

  // Adding an invalid Authorization header must NEVER fall back to the valid browser cookie!
  registerAdminAgentAuthenticator(async () => null)
  const bearerReq = new Request('https://admin.example.test/api/admin/session', {
    headers: {
      Authorization: 'Bearer a7s_adm_invalid',
      Cookie: 'starter_account=valid-token',
    },
  })
  const rejected = await resolveAdminPrincipal(bearerReq, env, mockAccounts)
  assert.equal(rejected, null)
})

test('custom wildcard role obeys Last-Owner invariant and INITIAL_USER_ROLE blocks post-hoc privilege escalation', async t => {
  const { sqlite, db } = createTestDb()
  t.after(() => sqlite.close())

  sqlite.prepare("INSERT INTO starter_users(id, login_hash, email_verified) VALUES ('u-sole-custom', 'h-sole', 1)").run()

  // Custom role carrying '*' with the sole active root holder in D1 must be protected from deactivation and '*' removal.
  const customRoot = await createRole(db, superOwnerPrincipal, {
    code: 'custom_root',
    name: 'Custom Root',
    permissions: ['*'],
  })
  await assignUserRole(db, superOwnerPrincipal, { userId: 'u-sole-custom', roleId: customRoot.id })

  await assert.rejects(
    deactivateRole(db, superOwnerPrincipal, customRoot.id),
    /last active role granting super_admin access/i,
  )
  await assert.rejects(
    setRolePermissions(db, superOwnerPrincipal, { roleId: customRoot.id, permissions: ['admin.access'] }),
    /last active role granting super_admin access/i,
  )

  // Post-hoc INITIAL_USER_ROLE privilege escalation guard:
  // Create a benign role, bind it as INITIAL_USER_ROLE in runtime config, then attempt to append admin.* permissions.
  const memberRole = await createRole(db, superOwnerPrincipal, {
    code: 'starter_member',
    name: 'Starter Member',
    permissions: [],
  })
  sqlite
    .prepare(
      "INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES ('INITIAL_USER_ROLE', 'starter_member', 0, unixepoch(), 'owner:test')",
    )
    .run()

  await assert.rejects(
    setRolePermissions(db, superOwnerPrincipal, {
      roleId: memberRole.id,
      permissions: ['admin.access', 'admin.users.read'],
    }),
    /configured as INITIAL_USER_ROLE/i,
  )

  // Benign non-admin permission still allowed on INITIAL_USER_ROLE.
  const safePerm = await createPermission(db, superOwnerPrincipal, {
    code: 'community.comments.write',
    resource: 'community',
    action: 'write',
    title: 'Write Comments',
  })
  await assert.doesNotReject(
    setRolePermissions(db, superOwnerPrincipal, {
      roleId: memberRole.id,
      permissions: [safePerm.code],
    }),
  )
})
