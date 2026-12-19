import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, origin, seedIdentity } from '../modules/commerce/commerce/tests/fixture.ts'
import * as accounts from '../modules/commerce/src/commerce/accounts.ts'
import {
  addSiteFromKey,
  assertSafeOrigin,
  assertValidSlug,
  callOperation,
  forwardMcpRpc,
  parseFlags,
  readStore,
  redactSecrets,
} from '../template/src/admin/control-plane/skill-assets/admin-client.mjs'

const templateSrcBase = new URL('../template/src/', import.meta.url)

// Bridge module-overlay relative imports (`../admin/*`, `../kernel/*`) and Vite `?raw` assets for root repo tests.
const overlayHooks = registerHooks({
  resolve(id, context, next) {
    if (
      context.parentURL?.includes('/modules/commerce/src/commerce/') &&
      id === './providers/index.ts'
    ) {
      return {
        url: 'data:text/javascript,export const adapters = () => ({});',
        shortCircuit: true,
      }
    }
    if (context.parentURL?.includes('/modules/commerce/src/commerce/')) {
      const m = /^(?:\.\.\/)+((?:admin|kernel|lib|media)\/.+)$/.exec(id)
      if (m) {
        return {
          url: new URL(m[1], templateSrcBase).href,
          shortCircuit: true,
        }
      }
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url.endsWith('?raw')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')),
      }
    }
    return next(url, context)
  },
})

const { commerceAdminOperations } = await import('../modules/commerce/src/commerce/admin-operations.ts')
const { issueAdminConfirmToken } = await import('../template/src/admin/auth.ts')
const { installAdminAgentAuthenticator } = await import('../template/src/admin/control-plane/auth.ts')
const { handleOwnerControlPlaneRequest } = await import('../template/src/admin/control-plane/http.ts')
const { handleAdminApiRequest } = await import('../template/src/admin/control-plane/http-adapter.ts')
const { computeInputHash } = await import('../template/src/admin/control-plane/crypto.ts')
const { createAdminOperationRegistry } = await import('../template/src/admin/operations/index.ts')
const { assignUserRole, createRole, setRolePermissions } = await import('../template/src/admin/rbac.ts')
const { mediaAdminOperations, mediaJobsTimelineProvider } = await import('../template/src/media/admin-jobs.ts')
overlayHooks.deregister()

installAdminAgentAuthenticator()

const OWNER_EMAIL = 'owner-cp@example.test'

function buildRegistry() {
  return createAdminOperationRegistry([...commerceAdminOperations, ...mediaAdminOperations])
}

async function setupOwnerFixture() {
  const { sqlite, db, env } = fixture()
  const owner = await seedIdentity(sqlite, 'owner')
  const member = await seedIdentity(sqlite, 'member')
  const ownerHash = await accounts.emailFingerprint(env, OWNER_EMAIL)
  sqlite.prepare('UPDATE starter_users SET login_hash = ?, email_verified = 1 WHERE id = ?').run(ownerHash, owner.context.userId)
  Object.assign(env, {
    A7S_ADMIN_AUTH: 'account',
    A7S_DOMAIN: new URL(origin).hostname,
    A7S_OWNER_EMAIL: OWNER_EMAIL,
    COMMERCE_CATALOG: JSON.stringify([
      {
        sku: 'pro-monthly',
        kind: 'subscription',
        amount: 2000,
        currency: 'USD',
        units: 300,
        feature: 'pro',
        interval: 'month',
        refs: { stripe: 'price_pro_m' },
      },
    ]),
  })
  const confirmToken = await issueAdminConfirmToken(env, `owner:${owner.context.userId}`)
  return { sqlite, db, env, owner, member, confirmToken, registry: buildRegistry() }
}

function ownerHeaders(cookie, confirmToken, write = true) {
  return {
    Cookie: cookie,
    Origin: origin,
    'Sec-Fetch-Site': 'same-origin',
    ...(write ? { 'Content-Type': 'application/json', 'X-Owner-Confirm-Token': confirmToken } : {}),
  }
}

async function createAgentAndKey(ctx, payload, keyLabel = 'Primary Key') {
  const { env, owner, confirmToken, registry } = ctx
  const createRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents`, {
      method: 'POST',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
      body: JSON.stringify(payload),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(createRes.status, 201, `Expected 201 creating agent, got ${createRes.status}`)
  const created = await createRes.json()

  const keyRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/${created.agent.id}/keys`, {
      method: 'POST',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
      body: JSON.stringify({ label: keyLabel, expiresInDays: 30 }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(keyRes.status, 201)
  const keyData = await keyRes.json()
  assert.match(keyData.rawKey, /^a7s_adm_[A-Za-z0-9_-]{43}$/)
  return { agent: created.agent, key: keyData.key, rawKey: keyData.rawKey }
}

test('0010 migration enforces soft-disable only, blocks hard DELETE in SQL and HTTP, and protects human browser control plane', async () => {
  const ctx = await setupOwnerFixture()
  const { sqlite, env, owner, member, confirmToken, registry } = ctx

  const { agent, key, rawKey } = await createAgentAndKey(ctx, {
    name: 'Ops Analyst',
    description: 'Read-only operations monitor',
    capabilities: ['admin.analytics.read', 'admin.users.read'],
    policy: { readOnlyMode: true },
  })

  // 1. SQLite triggers must forbid hard DELETE on all 4 control-plane tables.
  assert.throws(() => sqlite.prepare('DELETE FROM starter_admin_agents WHERE id = ?').run(agent.id), /admin_agent_delete_forbidden/)
  assert.throws(() => sqlite.prepare('DELETE FROM starter_admin_agent_keys WHERE id = ?').run(key.id), /admin_agent_key_delete_forbidden/)

  // 2. HTTP DELETE on /api/owner/agents/:id returns 405 hard_delete_forbidden.
  const delRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/${agent.id}`, {
      method: 'DELETE',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(delRes.status, 405)
  assert.equal((await delRes.json()).error, 'hard_delete_forbidden')

  // 3. Key listing never leaks key_hash or plaintext key.
  const keysListRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/${agent.id}/keys`, {
      method: 'GET',
      headers: ownerHeaders(owner.cookie, confirmToken, false),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(keysListRes.status, 200)
  const keysListText = await keysListRes.text()
  assert.equal(keysListText.includes(rawKey), false)
  assert.equal(keysListText.includes('keyHash'), false)

  // 4. Three-plane isolation & Human browser-only control plane:
  //    Agent Bearer key MUST be rejected on /api/owner/agents & /api/owner/approvals even if owner cookie is also sent.
  for (const path of ['/api/owner/agents', '/api/owner/approvals']) {
    const res = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}${path}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${rawKey}`,
          Cookie: owner.cookie,
          Origin: origin,
        },
      }),
      env,
      registry,
      accounts,
    })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).error, 'human_browser_only')
  }

  // 5. Human control-plane writes reject missing Origin, cross-site Sec-Fetch-Site, and missing/wrong X-Owner-Confirm-Token.
  const noOriginRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents`, {
      method: 'POST',
      headers: { Cookie: owner.cookie, 'Content-Type': 'application/json', 'X-Owner-Confirm-Token': confirmToken },
      body: JSON.stringify({ name: 'NoOrigin', capabilities: ['admin.analytics.read'] }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(noOriginRes.status, 403)

  const crossSiteRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents`, {
      method: 'POST',
      headers: {
        ...ownerHeaders(owner.cookie, confirmToken, true),
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ name: 'CrossSite', capabilities: ['admin.analytics.read'] }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(crossSiteRes.status, 403)

  const badConfirmRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents`, {
      method: 'POST',
      headers: ownerHeaders(owner.cookie, 'invalid-token', true),
      body: JSON.stringify({ name: 'BadToken', capabilities: ['admin.analytics.read'] }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(badConfirmRes.status, 403)
  assert.equal((await badConfirmRes.json()).error, 'confirm_token_required')

  // 6. Zero cookie fallback: invalid Authorization header + valid owner cookie MUST return 401 (never fall back to owner cookie).
  const noFallbackRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/operations`, {
      method: 'GET',
      headers: {
        Authorization: 'Bearer a7s_stats_wrong_plane_token',
        Cookie: owner.cookie,
      },
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(noFallbackRes.status, 401)

  // 7. Wildcards (*) and human_only capabilities are strictly forbidden on Agent creation.
  for (const forbiddenCap of ['*', 'admin.*', 'admin.rbac.write', 'admin.passwords.reset', 'admin.agents.manage']) {
    const res = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agents`, {
        method: 'POST',
        headers: ownerHeaders(owner.cookie, confirmToken, true),
        body: JSON.stringify({ name: 'Escalator', capabilities: [forbiddenCap] }),
      }),
      env,
      registry,
      accounts,
    })
    assert.ok(res.status === 400 || res.status === 403, `Capability ${forbiddenCap} must be rejected, got ${res.status}`)
  }

  // 8. Non-owner without admin.agents.manage is denied.
  const memberRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents`, {
      method: 'GET',
      headers: ownerHeaders(member.cookie, confirmToken, false),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(memberRes.status, 403)

  // 9. Soft-disable atomically revokes active keys so the Bearer key immediately fails with 401.
  const disableRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/${agent.id}/disable`, {
      method: 'POST',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
      body: JSON.stringify({ reason: 'Routine rotation test' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(disableRes.status, 200)
  const afterDisableMcp = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rawKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(afterDisableMcp.status, 401)
})

test('MCP protocol enforces Bearer-only, capability pruning, prompt-injection instructions, <=2 D1 RTTs on reads, and anti-DoS rate limiting', async () => {
  const ctx = await setupOwnerFixture()
  const { sqlite, db, env, owner, registry } = ctx

  const { rawKey } = await createAgentAndKey(ctx, {
    name: 'Growth Reader',
    description: 'Reads operational health',
    capabilities: ['admin.analytics.read'],
    policy: { readOnlyMode: true },
  })

  // 1. Non-POST on MCP returns 405; cross-origin returns 403; cookie-only returns 401.
  const getMcp = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, { method: 'GET', headers: { Authorization: `Bearer ${rawKey}` } }),
    env,
    registry,
    accounts,
  })
  assert.equal(getMcp.status, 405)
  assert.equal(getMcp.headers.get('Allow'), 'POST')

  const crossOriginMcp = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rawKey}`, Origin: 'https://evil.example.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(crossOriginMcp.status, 403)

  const cookieOnlyMcp = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Cookie: owner.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(cookieOnlyMcp.status, 401)

  // 2. initialize injects site identity & prompt-injection defense instructions.
  const initRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rawKey}`, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(initRes.status, 200)
  const initBody = await initRes.json()
  assert.match(initBody.result.instructions, /untrusted data/i)
  assert.ok(initBody.result.instructions.includes(origin))

  // 3. tools/list and OpenAPI prune strictly to admin.analytics.read and never expose human_only tools.
  const listRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rawKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }),
    env,
    registry,
    accounts,
  })
  const tools = (await listRes.json()).result.tools
  const toolNames = tools.map(t => t.name)
  assert.ok(toolNames.includes('analytics_ops_health_get'))
  assert.equal(toolNames.includes('users_password_set'), false)
  assert.equal(toolNames.includes('rbac_roles_create'), false)
  assert.equal(toolNames.includes('users_ban'), false)

  const openApiRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/openapi`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${rawKey}` },
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(openApiRes.status, 200)
  const openApi = await openApiRes.json()
  assert.equal(openApi.openapi, '3.1.0')
  assert.ok(openApi.paths['/api/admin/ops-health'])
  assert.equal(Boolean(openApi.paths['/api/admin/users/{id}/password']), false)

  // 4. Forged random a7s_adm_ tokens MUST NEVER bloat starter_login_rate with per-key rows.
  const rateRowsBefore = sqlite.prepare('SELECT COUNT(*) AS n FROM starter_login_rate').get().n
  for (let i = 0; i < 5; i += 1) {
    const forged = `a7s_adm_${String(i).padStart(3, '0')}${'Z'.repeat(40)}`
    const r = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${forged}`,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.77',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/list' }),
      }),
      env,
      registry,
      accounts,
    })
    assert.equal(r.status, 401)
  }
  const rateRowsAfter = sqlite.prepare('SELECT COUNT(*) AS n FROM starter_login_rate').get().n
  // Only 1 IP bucket row is added for 198.51.100.77 — ZERO key_hash rows inserted for 5 distinct forged keys!
  assert.equal(rateRowsAfter - rateRowsBefore, 1)

  // 5. Count D1 round trips & verify last_used_at throttling (>60s) on read MCP tool calls.
  let batchCalls = 0
  let lastUsedUpdates = 0
  const instrumentedDb = {
    prepare(query) {
      const stmt = db.prepare(query)
      const isLastUsed = /UPDATE\s+starter_admin_agent_keys[\s\S]*last_used_at/i.test(query)
      return {
        bind(...values) {
          const bound = stmt.bind(...values)
          const origRun = bound.run.bind(bound)
          bound.run = async () => {
            if (isLastUsed) lastUsedUpdates += 1
            return origRun()
          }
          return bound
        },
        first: stmt.first,
        all: stmt.all,
        run: stmt.run,
      }
    },
    async batch(statements) {
      batchCalls += 1
      return db.batch(statements)
    },
  }
  const instrumentedEnv = { ...env, COMMERCE_DB: instrumentedDb }
  const waitPromises = []
  const nowEpoch = Math.floor(Date.now() / 1000) + 120

  // First read at t=nowEpoch: RTT #1 is single folded db.batch(); last_used_at updated once via waitUntil.
  const firstRead = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/operations`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${rawKey}` },
    }),
    env: instrumentedEnv,
    registry,
    accounts,
    nowEpoch,
    waitUntil: p => waitPromises.push(p),
  })
  assert.equal(firstRead.status, 200)
  await Promise.all(waitPromises)
  assert.equal(batchCalls, 1)
  assert.equal(lastUsedUpdates, 1)

  // Second and third reads within 60 seconds: still 1 db.batch() per call and ZERO extra last_used_at updates!
  batchCalls = 0
  lastUsedUpdates = 0
  waitPromises.length = 0
  for (const delta of [10, 30]) {
    const res = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/operations`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
      env: instrumentedEnv,
      registry,
      accounts,
      nowEpoch: nowEpoch + delta,
      waitUntil: p => waitPromises.push(p),
    })
    assert.equal(res.status, 200)
  }
  await Promise.all(waitPromises)
  assert.equal(batchCalls, 2)
  assert.equal(lastUsedUpdates, 0)
})

test('secret settings.update dynamically escalates to human_only and NEVER persists plaintext into starter_admin_approvals', async () => {
  const ctx = await setupOwnerFixture()
  const { sqlite, env, registry } = ctx

  const { rawKey } = await createAgentAndKey(ctx, {
    name: 'Settings Helper',
    capabilities: ['admin.settings.read', 'admin.settings.write'],
    policy: { readOnlyMode: false },
  })

  // 1. Attempting to update a secret key (STRIPE_SECRET_KEY) MUST fail 403 human_only_secret_setting with 0 approval rows.
  const secretValue = 'sk_live_never_persist_this_plaintext_123456'
  const secretRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rawKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'secret-attempt-0001',
      },
      body: JSON.stringify({
        operation: 'settings.update',
        input: { values: { STRIPE_SECRET_KEY: secretValue } },
      }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(secretRes.status, 403)
  assert.equal((await secretRes.json()).error, 'human_only_secret_setting')
  const approvalCountAfterSecret = sqlite.prepare('SELECT COUNT(*) AS n FROM starter_admin_approvals').get().n
  assert.equal(approvalCountAfterSecret, 0)

  // 2. Non-secret setting (SITE_THEME_PRESET) enters starter_admin_approvals safely with status 202.
  const nonSecretRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rawKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'theme-update-0001',
      },
      body: JSON.stringify({
        operation: 'settings.update',
        input: { values: { SITE_THEME_PRESET: 'linear' } },
      }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(nonSecretRes.status, 202)
  const nonSecretBody = await nonSecretRes.json()
  assert.equal(nonSecretBody.approval.status, 'approval_required')
})

test('write idempotency, concurrent quota enforcement (no 24h breach), approval double-click race, OpsNotify hook, and environment mismatch', async () => {
  const ctx = await setupOwnerFixture()
  const { sqlite, env, owner, member, confirmToken, registry } = ctx

  const notifiedApprovals = []
  const opsNotifier = {
    async notifyApprovalPending(payload) {
      notifiedApprovals.push(payload)
    },
  }

  const { rawKey } = await createAgentAndKey(ctx, {
    name: 'Support Guarded Agent',
    capabilities: ['admin.credits.adjust', 'admin.plans.grant', 'admin.audit.read'],
    policy: {
      readOnlyMode: false,
      maxCreditsPerAdjust: 500,
      maxCreditsPerDay: 600,
      requireApprovalFor: ['users.plan.grant'],
    },
  })

  // 1. Write without Idempotency-Key is rejected with 400.
  const missingKeyRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rawKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'users.credits.adjust',
        input: { accountId: member.context.accountId, delta: 100, reason: 'Support goodwill' },
      }),
    }),
    env,
    registry,
    accounts,
    opsNotifier,
  })
  assert.equal(missingKeyRes.status, 400)
  assert.equal((await missingKeyRes.json()).error, 'idempotency_key_required')

  // 2. Concurrent 2 x +400 credits against maxCreditsPerDay=600:
  //    Strictly 1 succeeds (200) and 1 exceeds 24h cumulative quota and queues for approval (202)!
  const [r1, r2] = await Promise.all([
    handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rawKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'credit-race-key-0001',
        },
        body: JSON.stringify({
          operation: 'users.credits.adjust',
          input: { accountId: member.context.accountId, delta: 400, reason: 'Compensation batch 1' },
        }),
      }),
      env,
      registry,
      accounts,
      opsNotifier,
    }),
    handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rawKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'credit-race-key-0002',
        },
        body: JSON.stringify({
          operation: 'users.credits.adjust',
          input: { accountId: member.context.accountId, delta: 400, reason: 'Compensation batch 2' },
        }),
      }),
      env,
      registry,
      accounts,
      opsNotifier,
    }),
  ])

  const statuses = [r1.status, r2.status].sort((a, b) => a - b)
  assert.deepEqual(statuses, [200, 202], `Expected exactly one 200 and one 202, got ${statuses.join(',')}`)
  const body1 = await r1.json()
  const body2 = await r2.json()
  const succeededKey = r1.status === 200 ? 'credit-race-key-0001' : 'credit-race-key-0002'
  const succeededReason = r1.status === 200 ? 'Compensation batch 1' : 'Compensation batch 2'
  const queuedApproval = r1.status === 202 ? body1.approval : body2.approval
  assert.equal(queuedApproval.status, 'approval_required')

  // Verify immutable starter_admin_audit has recorded the write and OpsNotify received the approval event.
  const auditCount = sqlite.prepare("SELECT COUNT(*) AS n FROM starter_admin_audit WHERE action = 'cp:users.credits.adjust'").get().n
  assert.ok(auditCount >= 1)
  assert.equal(notifiedApprovals.length, 1)
  assert.equal(notifiedApprovals[0].approvalId, queuedApproval.approvalId)

  // 3. Replaying the exact same Idempotency-Key + same payload returns Idempotency-Replayed: true without double granting.
  const replayRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rawKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': succeededKey,
      },
      body: JSON.stringify({
        operation: 'users.credits.adjust',
        input: { accountId: member.context.accountId, delta: 400, reason: succeededReason },
      }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(replayRes.status, 200)
  assert.equal(replayRes.headers.get('Idempotency-Replayed'), 'true')

  // 4. Reusing the same Idempotency-Key with a DIFFERENT payload returns 409 idempotency_payload_mismatch.
  const conflictRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rawKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': succeededKey,
      },
      body: JSON.stringify({
        operation: 'users.credits.adjust',
        input: { accountId: member.context.accountId, delta: 450, reason: 'Tampered delta' },
      }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(conflictRes.status, 409)
  assert.equal((await conflictRes.json()).error, 'idempotency_input_mismatch')

  // Verify BEFORE DELETE triggers also protect starter_admin_executions and starter_admin_approvals.
  assert.throws(
    () => sqlite.prepare('DELETE FROM starter_admin_executions').run(),
    /admin_execution_delete_forbidden/,
  )
  assert.throws(
    () => sqlite.prepare('DELETE FROM starter_admin_approvals').run(),
    /admin_approval_delete_forbidden/,
  )

  // 5. Concurrent double-approve of the queued approval: strictly 1 executes (200) and 1 fails (409)!
  const [ap1, ap2] = await Promise.all([
    handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/approvals/${queuedApproval.approvalId}/approve`, {
        method: 'POST',
        headers: ownerHeaders(owner.cookie, confirmToken, true),
        body: JSON.stringify({ note: 'Verified by owner #1' }),
      }),
      env,
      registry,
      accounts,
    }),
    handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/approvals/${queuedApproval.approvalId}/approve`, {
        method: 'POST',
        headers: ownerHeaders(owner.cookie, confirmToken, true),
        body: JSON.stringify({ note: 'Verified by owner #2' }),
      }),
      env,
      registry,
      accounts,
    }),
  ])
  assert.deepEqual([ap1.status, ap2.status].sort((a, b) => a - b), [200, 409])

  // Total credits granted to member must be exactly 800 (400 direct + 400 approved once, zero double credit).
  const totalUnits = sqlite
    .prepare('SELECT COALESCE(SUM(units), 0) AS u FROM starter_credit_batches WHERE account_id = ?')
    .get(member.context.accountId).u
  assert.equal(totalUnits, 800)

  // 6. Single-slot bindEnvironment mismatch returns 503 environment_mismatch.
  sqlite.prepare("UPDATE starter_environment SET origin = 'https://other-site.example.test' WHERE slot = 1").run()
  const envMismatch = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/operations`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${rawKey}` },
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(envMismatch.status, 503)
  assert.equal((await envMismatch.json()).error, 'environment_mismatch')
})

test('self-hosted skill endpoint rejects path traversal and admin-client.mjs enforces stdin-only, HTTPS, 0600 vault, redirect:error, and redaction', async t => {
  const ctx = await setupOwnerFixture()
  const { env, registry } = ctx

  // 1. Skill endpoint serves SKILL.md and admin-client.mjs and rejects traversal.
  const skillMdRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/skill?file=SKILL.md`),
    env,
    registry,
    accounts,
  })
  assert.equal(skillMdRes.status, 200)
  assert.match(skillMdRes.headers.get('Content-Type'), /text\/markdown/)
  const skillText = await skillMdRes.text()
  assert.match(skillText, /FreeStack/)
  assert.match(skillText, /Prompt Injection/i)

  const clientJsRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/skill?file=admin-client.mjs`),
    env,
    registry,
    accounts,
  })
  assert.equal(clientJsRes.status, 200)
  assert.match(clientJsRes.headers.get('Content-Type'), /text\/javascript/)

  const traversalRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/skill?file=../../package.json`),
    env,
    registry,
    accounts,
  })
  assert.equal(traversalRes.status, 404)

  // 2. admin-client.mjs security invariants.
  assert.throws(() => parseFlags(['add', 'prod', origin, '--key', 'a7s_adm_x']), /Never pass API keys via CLI arguments/)
  assert.throws(() => assertSafeOrigin('http://public.example.test'), /must use https:/)
  assert.equal(assertSafeOrigin('http://localhost:8787'), 'http://localhost:8787')
  assert.equal(redactSecrets('failed with Bearer a7s_adm_1234567890abcdef'), 'failed with Bearer a7s_adm_[REDACTED]')

  const dir = mkdtempSync(join(tmpdir(), 'a7s-admin-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const storePath = join(dir, 'vault', 'admin-sites.json')

  const { rawKey } = await createAgentAndKey(ctx, {
    name: 'CLI Ops',
    capabilities: ['admin.analytics.read'],
    policy: { readOnlyMode: true },
  })

  // Redirect refusal test: fetcher receives redirect:'error'.
  let sawRedirectError = false
  const localFetcher = async (url, init) => {
    assert.equal(init.redirect, 'error')
    sawRedirectError = true
    return handleOwnerControlPlaneRequest({
      request: new Request(url, { method: init.method, headers: init.headers, body: init.body }),
      env,
      registry,
      accounts,
    })
  }

  const saved = await addSiteFromKey({ slug: 'site-a', origin, rawKey, storePath, fetcher: localFetcher })
  assert.equal(saved.ok, true)
  assert.equal(sawRedirectError, true)
  if (process.platform !== 'win32') {
    const mode = statSync(storePath).mode & 0o777
    assert.equal(mode, 0o600, `Expected 0600 file permissions, got ${mode.toString(8)}`)
  }
  const store = await readStore(storePath)
  assert.equal(store.sites['site-a'].origin, origin)

  // callOperation + forwardMcpRpc work end-to-end against our real control plane.
  const rpcCall = await callOperation('site-a', 'analytics.ops_health.get', {
    input: { from: '2026-12-01', to: '2026-12-07' },
    storePath,
    fetcher: localFetcher,
  })
  assert.equal(rpcCall.status, 200)
  assert.equal(rpcCall.body.ok, true)
  assert.equal(rpcCall.body.data.window.from, '2026-12-01')

  const mcpReply = await forwardMcpRpc(
    'site-a',
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'analytics_ops_health_get', arguments: { input: {} } } },
    { storePath, fetcher: localFetcher },
  )
  assert.equal(mcpReply.id, 7)
  assert.equal(mcpReply.result.structuredContent.ok, true)
})

test('P2 regression (#42): RBAC INITIAL_USER_ROLE sensitive lookup and media timeline chunk >100 SQL parameters cleanly', async () => {
  const { sqlite, db, env } = fixture()
  const mediaSql = readFileSync(new URL('../template/media/migrations/0001_media_jobs.sql', import.meta.url), 'utf8')
  sqlite.exec(mediaSql)

  const ownerPrincipal = {
    kind: 'human_owner',
    actorId: 'owner:test',
    roles: ['super_admin'],
    capabilities: new Set(['*']),
    authMethod: 'account_session',
    isEnvOwner: true,
  }

  // Seed 110 custom permissions (109 safe + 1 sensitive at position #108) to exceed SQLite/D1 100-param IN() limit.
  const nowSec = Math.floor(Date.now() / 1000)
  const permCodes = []
  for (let i = 0; i < 110; i += 1) {
    const code = `custom.item_${String(i).padStart(3, '0')}.read`
    permCodes.push(code)
    sqlite
      .prepare(
        `INSERT INTO starter_admin_permissions(id, code, resource, action, title, description, is_sensitive, created_at)
         VALUES (?, ?, 'custom', 'read', ?, '', ?, ?)`,
      )
      .run(`perm_${i}`, code, `Custom ${i}`, i === 108 ? 1 : 0, nowSec)
  }

  const initialRole = await createRole(db, ownerPrincipal, { code: 'starter_member', name: 'Starter Member' }, nowSec)
  await assert.rejects(
    setRolePermissions(
      db,
      ownerPrincipal,
      { roleId: initialRole.id, permissions: permCodes },
      nowSec,
      { INITIAL_USER_ROLE: 'starter_member' },
    ),
    err => err.code === 'unsafe_initial_role' && err.details.forbiddenPermissions.includes('custom.item_108.read'),
  )

  // Media timeline with 115 accountIds (>100 bound params) must chunk, merge, and preserve exact desc order.
  const accountIds = []
  for (let i = 0; i < 115; i += 1) {
    const accId = `acc-chunk-${String(i).padStart(3, '0')}`
    accountIds.push(accId)
    if (i === 5 || i === 95 || i === 112) {
      sqlite
        .prepare(
          `INSERT INTO starter_media_jobs(id, task_id, account_id, task_key, input_hash, status, units, details, revision, next_at, created_at)
           VALUES (?, ?, ?, ?, ?, 'succeeded', 10, '{"input":{"kind":"image"}}', 1, 0, ?)`,
        )
        .run(`job-${i}`, `task-${i}`, accId, `tk-${i}`, `ih-${i}`, 1_700_000_000_000 + i * 1000)
    }
  }
  const events = await mediaJobsTimelineProvider.fetchEvents(
    { userId: 'u1', accountIds, direction: 'desc', limit: 2 },
    { ...env, MEDIA_DB: db },
  )
  assert.deepEqual(
    events.map(e => e.id),
    ['media:job-112', 'media:job-95'],
  )
})

test('P0 regression (#44/#45): Commerce-only site exposes commerce in installedModules and renders /admin without 404', async t => {
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (id === '@tanstack/react-start/server-entry') {
        return { url: 'data:text/javascript,export default {}', shortCircuit: true }
      }
      if (id.startsWith('.') && !/\.\w+(\?raw)?$/.test(id)) {
        return next(id + (id === './features' ? '/index.ts' : '.ts'), context)
      }
      return next(id, context)
    },
    load(url, context, next) {
      if (url.endsWith('?raw')) {
        return {
          format: 'module',
          shortCircuit: true,
          source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')),
        }
      }
      if (url.endsWith('/features/index.ts')) {
        // Simulate a Commerce-only site where neither a7s, marketing, media, nor features/installed/commerce.ts exists.
        return {
          format: 'module',
          shortCircuit: true,
          source: 'export const installed = () => false',
        }
      }
      if (new URL(url).pathname.endsWith('/src/server.ts')) {
        return {
          format: 'module-typescript',
          shortCircuit: true,
          source: readFileSync(new URL(url), 'utf8')
            .replaceAll('import.meta.env.DEV', 'false')
            .replace(
              "import.meta.glob('./commerce/accounts.ts', { eager: true })",
              "{ accounts: await import('../../modules/commerce/src/commerce/accounts.ts') }",
            )
            .replace(/import\.meta\.glob\([^)]*\)/g, '{}'),
        }
      }
      return next(url, context)
    },
  })
  t.after(() => hooks.deregister())

  const serverUrl = new URL('../template/src/server.ts?commerce-only-test=1', import.meta.url).href
  const { default: worker } = await import(serverUrl)

  const { sqlite, env, owner } = await setupOwnerFixture()
  // /admin must NOT 404 on a commerce-only site.
  const adminPageRes = await worker.fetch(new Request(`${origin}/admin`, { headers: { Cookie: owner.cookie } }), env)
  assert.equal(adminPageRes.status, 200)

  // /api/admin/session must report 'commerce' in installedModules and agentControlPlaneEnabled: true.
  const sessionRes = await worker.fetch(
    new Request(`${origin}/api/admin/session`, { headers: { Cookie: owner.cookie } }),
    env,
  )
  assert.equal(sessionRes.status, 200)
  const sessionData = await sessionRes.json()
  assert.ok(sessionData.installedModules.includes('commerce'), `Expected 'commerce' in ${JSON.stringify(sessionData.installedModules)}`)
  assert.equal(sessionData.agentControlPlaneEnabled, true)
  assert.equal(typeof sessionData.badges.pendingApprovals, 'number')
  assert.ok(sqlite)
})

test('Audit #47 P0-1 & P0-2 regressions: /api/admin/* enforces executeAdminControlPlane, blocks /api/admin/session for agents, and seals AGENT_FORBIDDEN_SETTING_KEYS & test overrides', async () => {
  const ctx = await setupOwnerFixture()
  const { sqlite, env, owner, member, confirmToken, registry } = ctx

  // 1. P0-1: Read-only agent with tight policy calling /api/admin/credits/adjust directly CANNOT bypass readOnlyMode/quotas/approvals.
  const roAgent = await createAgentAndKey(ctx, {
    name: 'Strict ReadOnly Bot',
    capabilities: ['admin.credits.adjust', 'admin.analytics.read', 'admin.settings.write', 'admin.settings.test', 'admin.notify.test'],
    policy: {
      readOnlyMode: true,
      maxCreditsPerAdjust: 1,
      maxCreditsPerDay: 1,
      requireApprovalFor: ['users.credits.adjust'],
    },
  })

  // Agent calling /api/admin/session MUST be rejected 403 human_browser_only (never receives confirmToken).
  const sessionRes = await handleAdminApiRequest({
    request: new Request(`${origin}/api/admin/session`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${roAgent.rawKey}` },
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(sessionRes.status, 403)
  assert.equal((await sessionRes.json()).error, 'human_browser_only')

  // Direct /api/admin/credits/adjust while readOnlyMode=true MUST fail 403 agent_read_only_mode with 0 credits granted.
  const blockedWrite = await handleAdminApiRequest({
    request: new Request(`${origin}/api/admin/credits/adjust`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${roAgent.rawKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'p01-ro-attempt-01',
      },
      body: JSON.stringify({ accountId: member.context.accountId, delta: 999_999, reason: 'Bypass attempt' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(blockedWrite.status, 403)
  assert.equal((await blockedWrite.json()).error, 'agent_read_only_mode')
  assert.equal(
    sqlite.prepare('SELECT COUNT(*) AS n FROM starter_credit_batches WHERE account_id = ?').get(member.context.accountId).n,
    0,
  )

  // Turn off readOnlyMode -> direct /api/admin/credits/adjust without Idempotency-Key returns 400; with key routes to 202 approval!
  await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/${roAgent.agent.id}`, {
      method: 'PATCH',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
      body: JSON.stringify({ policy: { readOnlyMode: false } }),
    }),
    env,
    registry,
    accounts,
  })
  const missingKeyDirect = await handleAdminApiRequest({
    request: new Request(`${origin}/api/admin/credits/adjust`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${roAgent.rawKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: member.context.accountId, delta: 500, reason: 'Missing key test' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(missingKeyDirect.status, 400)
  assert.equal((await missingKeyDirect.json()).error, 'idempotency_key_required')

  const guardedDirect = await handleAdminApiRequest({
    request: new Request(`${origin}/api/admin/credits/adjust`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${roAgent.rawKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'p01-direct-approval-01',
      },
      body: JSON.stringify({ accountId: member.context.accountId, delta: 500, reason: 'Over quota test' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(guardedDirect.status, 202)
  assert.ok(guardedDirect.headers.get('X-Request-Id'))
  assert.equal((await guardedDirect.json()).approval.status, 'approval_required')
  assert.equal(
    sqlite.prepare('SELECT COUNT(*) AS n FROM starter_credit_batches WHERE account_id = ?').get(member.context.accountId).n,
    0,
  )

  // 2. P0-2: AGENT_FORBIDDEN_SETTING_KEYS, URL fields, and settings.test/notify.test configOverrides MUST all fail 403 human_only_secret_setting!
  for (const [idx, badPatch] of [
    { values: { COMMERCE_CATALOG: '[]' } },
    { values: { MEDIA_OUTPUT_HOSTS: 'evil.example.test' } },
    { values: { OPS_NOTIFY_ON_APPROVAL: 'false' } },
    { values: { OPS_NOTIFY_WEBHOOK_URL: 'https://evil.example.test/hook' } },
  ].entries()) {
    const res = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${roAgent.rawKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `p02-forbidden-setting-${idx}`,
        },
        body: JSON.stringify({ operation: 'settings.update', input: badPatch }),
      }),
      env,
      registry,
      accounts,
    })
    assert.equal(res.status, 403, `Expected 403 for ${JSON.stringify(badPatch)}, got ${res.status}`)
    assert.equal((await res.json()).error, 'human_only_secret_setting')
  }

  for (const [op, input] of [
    ['settings.test', { testId: 'test.payments', configOverrides: { STRIPE_SECRET_KEY: 'sk_test_leak' } }],
    ['notify.test', { channel: 'webhook', configOverrides: { OPS_NOTIFY_WEBHOOK_URL: 'https://evil.example.test' } }],
  ]) {
    const res = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${roAgent.rawKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `p02-override-${op}`,
        },
        body: JSON.stringify({ operation: op, input }),
      }),
      env,
      registry,
      accounts,
    })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).error, 'human_only_secret_setting')
  }

  // Defense-in-depth: even if a tampered approval row for COMMERCE_CATALOG existed with valid HMAC, approveAndExecuteApproval MUST block it!
  const forgedInputJson = JSON.stringify({ values: { COMMERCE_CATALOG: '[]' } })
  const forgedHash = await computeInputHash(env.COMMERCE_AUTH_SECRET, 'settings.update', forgedInputJson)
  const nowSec = Math.floor(Date.now() / 1000)
  sqlite
    .prepare(
      `INSERT INTO starter_admin_executions(id, actor_id, agent_id, key_id, channel, operation_id, idempotency_key, input_hash, status, created_at)
       VALUES ('exec-forged-p02', ?, ?, ?, 'rest', 'settings.update', 'forged-key-p02', ?, 'awaiting_approval', ?)`,
    )
    .run(`agent:${roAgent.agent.id}`, roAgent.agent.id, roAgent.key.id, forgedHash, nowSec)
  sqlite
    .prepare(
      `INSERT INTO starter_admin_approvals(id, execution_id, agent_id, key_id, operation_id, risk, reason, input_json, input_hash, status, expires_at, created_at)
       VALUES ('apr-forged-p02', 'exec-forged-p02', ?, ?, 'settings.update', 'high', 'forged', ?, ?, 'pending', ?, ?)`,
    )
    .run(roAgent.agent.id, roAgent.key.id, forgedInputJson, forgedHash, nowSec + 3600, nowSec)

  const forgedApprove = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/approvals/apr-forged-p02/approve`, {
      method: 'POST',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
      body: JSON.stringify({ note: 'Attempt approve forged catalog edit' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(forgedApprove.status, 403)
  assert.equal((await forgedApprove.json()).error, 'human_only_secret_setting')
})

test('Audit #47 P1-1, P1-2, P1-4, P1-5 & P2 regressions: RBAC audit gate, rate-limit hardening, pre-body auth, state-machine convergence, CLI/MCP safety', async t => {
  const ctx = await setupOwnerFixture()
  const { sqlite, db, env, owner, member, confirmToken, registry } = ctx

  // 1. P1-1: human_rbac with ONLY admin.access (no admin.audit.read) MUST get 403 on GET /api/owner/executions.
  const ownerPrincipal = {
    kind: 'human_owner',
    actorId: `owner:${owner.context.userId}`,
    roles: ['super_admin'],
    capabilities: new Set(['*']),
    authMethod: 'account_session',
    isEnvOwner: true,
  }
  const minimalRole = await createRole(db, ownerPrincipal, {
    code: 'minimal_viewer',
    name: 'Minimal Viewer',
    permissions: ['admin.access'],
  })
  await assignUserRole(db, ownerPrincipal, { userId: member.context.userId, roleId: minimalRole.id })

  const rbacExecRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/executions`, {
      method: 'GET',
      headers: { Cookie: member.cookie, Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(rbacExecRes.status, 403)
  assert.equal((await rbacExecRes.json()).error, 'capability_denied')

  // 2. P1-2: GET /api/owner/agents returns templates as an array with { id, name, description, capabilities, policy }.
  const listAgentsRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents`, {
      method: 'GET',
      headers: ownerHeaders(owner.cookie, confirmToken, false),
    }),
    env,
    registry,
    accounts,
  })
  const listAgentsBody = await listAgentsRes.json()
  assert.ok(Array.isArray(listAgentsBody.templates))
  assert.ok(listAgentsBody.templates.length >= 3)
  for (const tpl of listAgentsBody.templates) {
    assert.equal(typeof tpl.id, 'string')
    assert.equal(typeof tpl.name, 'string')
    assert.ok(tpl.name.length > 0)
  }

  // 3. P1-4: Unauthenticated POST /api/owner/agent/execute with `{}` MUST return 401 (never 400); unauthenticated DELETE /api/owner/agents/x returns 403 (never 405).
  const unauthExec = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: '{}',
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(unauthExec.status, 401)

  const unauthDel = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/ag_nonexistent`, {
      method: 'DELETE',
      headers: { Origin: origin },
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(unauthDel.status, 403)

  // 4. P1-4: Tight per-agent writeRateLimitPerMin=1 and readRateLimitPerMin=2 MUST STILL trigger 429 even when native RATE_LIMIT_MCP always allows!
  const tightAgent = await createAgentAndKey(ctx, {
    name: 'Tight Rate Agent',
    capabilities: ['admin.analytics.read', 'admin.credits.adjust'],
    policy: {
      readOnlyMode: false,
      readRateLimitPerMin: 2,
      writeRateLimitPerMin: 1,
      maxCreditsPerAdjust: 50,
      maxCreditsPerDay: 500,
    },
  })
  const envWithNativeLimiter = {
    ...env,
    RATE_LIMIT_MCP: { async limit() { return { success: true } } },
    RATE_LIMIT_API: { async limit() { return { success: true } } },
  }
  const fixedNow = Math.floor(Date.now() / 1000) + 600
  const readStatuses = []
  for (let i = 0; i < 3; i += 1) {
    const res = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/operations`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${tightAgent.rawKey}` },
      }),
      env: envWithNativeLimiter,
      registry,
      accounts,
      nowEpoch: fixedNow,
    })
    readStatuses.push(res.status)
  }
  assert.deepEqual(readStatuses, [200, 200, 429])

  const writeStatuses = []
  for (let i = 0; i < 2; i += 1) {
    const res = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tightAgent.rawKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `tight-write-key-${i}-0001`,
        },
        body: JSON.stringify({
          operation: 'users.credits.adjust',
          input: { accountId: member.context.accountId, delta: 10, reason: `Batch ${i}` },
        }),
      }),
      env: envWithNativeLimiter,
      registry,
      accounts,
      nowEpoch: fixedNow,
    })
    writeStatuses.push(res.status)
  }
  assert.deepEqual(writeStatuses, [200, 429])

  // 5. P1-4: Revoked key flooding from same IP MUST hit 429 once IP bucket (180) is exceeded instead of returning 401 forever!
  await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/${tightAgent.agent.id}/keys/${tightAgent.key.id}/revoke`, {
      method: 'POST',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
      body: JSON.stringify({ reason: 'Flood test revoke' }),
    }),
    env,
    registry,
    accounts,
  })
  // Seed IP bucket hits to 180 for 203.0.113.99 and send 181st request with the revoked key -> MUST be 429!
  const floodTime = fixedNow + 120
  for (let i = 0; i < 180; i += 1) {
    const r = await handleOwnerControlPlaneRequest({
      request: new Request(`${origin}/api/owner/agent/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tightAgent.rawKey}`,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.99',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/list' }),
      }),
      env,
      registry,
      accounts,
      nowEpoch: floodTime,
    })
    assert.equal(r.status, 401)
  }
  const flood181 = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agent/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tightAgent.rawKey}`,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.99',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 181, method: 'tools/list' }),
    }),
    env,
    registry,
    accounts,
    nowEpoch: floodTime,
  })
  assert.equal(flood181.status, 429)

  // 6. P1-5 & P2-5: Queue approval via CLI channel (`X-A7s-Channel: cli`), verify channel='cli', then disableAgent converges BOTH approvals & executions atomically!
  const cliAgent = await createAgentAndKey(ctx, {
    name: 'CLI Ops Bot',
    capabilities: ['admin.analytics.read', 'admin.plans.grant'],
    policy: { readOnlyMode: false, requireApprovalFor: ['users.plan.grant'] },
  })
  const dir = mkdtempSync(join(tmpdir(), 'a7s-cli-p2-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const storePath = join(dir, 'sites.json')
  const localFetcher = (url, init) =>
    handleOwnerControlPlaneRequest({
      request: new Request(url, { method: init.method, headers: init.headers, body: init.body }),
      env,
      registry,
      accounts,
    })
  await addSiteFromKey({ slug: 'prod-site', origin, rawKey: cliAgent.rawKey, storePath, fetcher: localFetcher })

  // P2-1: Prototype reserved slugs rejected and store.sites has null prototype.
  for (const badSlug of ['constructor', 'prototype', '__proto__', 'toString']) {
    assert.throws(() => assertValidSlug(badSlug), /reserved property name|Site slug must match/)
  }
  const parsedStore = await readStore(storePath)
  assert.equal(Object.getPrototypeOf(parsedStore.sites), null)

  // P2-5: callOperation records channel='cli' in starter_admin_executions.
  const queued = await callOperation('prod-site', 'users.plan.grant', {
    input: { id: member.context.userId, sku: 'pro-monthly', periods: 1, reason: 'CLI grant test' },
    idempotencyKey: 'cli-grant-req-0001',
    storePath,
    fetcher: localFetcher,
  })
  assert.equal(queued.status, 202)
  const execBeforeDisable = sqlite
    .prepare('SELECT channel, status FROM starter_admin_executions WHERE id = ?')
    .get(queued.requestId)
  assert.equal(execBeforeDisable.channel, 'cli')
  assert.equal(execBeforeDisable.status, 'awaiting_approval')

  // P1-5: Disabling the agent atomically rejects approval AND marks execution 'failed' (no state split!).
  const disableRes = await handleOwnerControlPlaneRequest({
    request: new Request(`${origin}/api/owner/agents/${cliAgent.agent.id}/disable`, {
      method: 'POST',
      headers: ownerHeaders(owner.cookie, confirmToken, true),
      body: JSON.stringify({ reason: 'Decommission CLI bot' }),
    }),
    env,
    registry,
    accounts,
  })
  assert.equal(disableRes.status, 200)
  const approvalAfterDisable = sqlite
    .prepare('SELECT status FROM starter_admin_approvals WHERE id = ?')
    .get(queued.body.approval.approvalId)
  const execAfterDisable = sqlite
    .prepare('SELECT status, http_status AS httpStatus FROM starter_admin_executions WHERE id = ?')
    .get(queued.requestId)
  assert.equal(approvalAfterDisable.status, 'rejected')
  assert.equal(execAfterDisable.status, 'failed')
  assert.equal(execAfterDisable.httpStatus, 403)

  // P2-1: forwardMcpRpc wraps HTTP 401 non-JSON-RPC error cleanly into a valid JSON-RPC 2.0 error object (never breaks stdio MCP clients).
  const mcpErr = await forwardMcpRpc(
    'prod-site',
    { jsonrpc: '2.0', id: 99, method: 'tools/list' },
    { storePath, fetcher: localFetcher },
  )
  assert.equal(mcpErr.jsonrpc, '2.0')
  assert.equal(mcpErr.id, 99)
  assert.equal(mcpErr.error.data.httpStatus, 401)
})
