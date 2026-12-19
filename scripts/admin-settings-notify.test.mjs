import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { assertSafeOutboundUrl, createOpsNotifyDispatcher } from '../template/src/admin/ops-notify.ts'
import {
  createAdminRuntimeConfigStore,
  patchTouchesSensitiveKeys,
  readAdminSettingsSnapshot,
  runAdminSettingTest,
  updateAdminSettings,
} from '../template/src/admin/settings-test.ts'
import { checkStarterUpdates, resetUpdatesCacheForTest } from '../template/src/admin/updates.ts'

function createSettingsDb() {
  const sqlite = new DatabaseSync(':memory:')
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
    prepare: q => wrap(q),
    batch: async stmts => {
      sqlite.exec('BEGIN')
      try {
        const res = []
        for (const s of stmts) res.push(await s.run())
        sqlite.exec('COMMIT')
        return res
      } catch (e) {
        sqlite.exec('ROLLBACK')
        throw e
      }
    },
  }
  return { sqlite, db }
}

const humanOwner = {
  kind: 'human_owner',
  actorId: 'owner:test',
  roles: ['super_admin'],
  capabilities: new Set(['*']),
  authMethod: 'access',
  isEnvOwner: true,
}

const agentPrincipal = {
  kind: 'admin_agent',
  actorId: 'agent:ops',
  agentId: 'ops',
  keyId: 'k1',
  capabilities: new Set(['admin.settings.read', 'admin.settings.write']),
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

test('dynamic settings degrade gracefully without D1 and enforce secret/SSRF/Agent-human_only invariants with D1', async t => {
  // 1. No-D1 base site degrades to read-only env/default view without 500.
  const roSnap = await readAdminSettingsSnapshot({ BRAND_NAME: 'A7s Demo' }, null)
  assert.equal(roSnap.canPersist, false)
  assert.equal(roSnap.groups.length, 10)
  assert.equal(roSnap.values.BRAND_NAME.value, 'A7s Demo')
  assert.equal(roSnap.values.BRAND_NAME.source, 'env')

  // 2. With D1 + Master key: full read/write/masking/guard checks.
  const { sqlite, db } = createSettingsDb()
  t.after(() => sqlite.close())
  const env = {
    RUNTIME_CONFIG_MASTER_KEY: 'm'.repeat(48),
    BF16_API_KEY: 'sk-env-secret-1234',
    BF16_BASE_URL: 'https://api.bf16.example',
  }

  // Protected security keys can never be overridden via runtime settings.
  await assert.rejects(
    updateAdminSettings(env, db, humanOwner, { COMMERCE_AUTH_SECRET: 'hacked'.repeat(8) }),
    /protected/i,
  )

  // INITIAL_USER_ROLE rejects privileged admin roles.
  await assert.rejects(
    updateAdminSettings(env, db, humanOwner, { INITIAL_USER_ROLE: 'super_admin' }),
    /privileged admin role/i,
  )

  // Security invariant: Agent attempting to mutate ANY secret or endpoint key is strictly denied as human_only.
  assert.ok(patchTouchesSensitiveKeys({ STRIPE_SECRET_KEY: 'sk_test_123' }).length > 0)
  await assert.rejects(
    updateAdminSettings(env, db, agentPrincipal, { STRIPE_SECRET_KEY: 'sk_test_123' }),
    /human administrator/i,
  )
  // Agent CAN mutate non-sensitive brand/flag settings.
  const nonSensitive = await updateAdminSettings(env, db, agentPrincipal, { BRAND_NAME: 'Acme AI' })
  assert.deepEqual(nonSensitive.updatedKeys, ['BRAND_NAME'])

  // Human owner persists encrypted secret and sees masked value in snapshot.
  await updateAdminSettings(env, db, humanOwner, {
    STRIPE_SECRET_KEY: 'sk_test_secret_value_9999',
    THEME_PRESET: 'vercel',
    THEME_MODE: 'dark',
    'custom.hero_badge': 'v1.2',
  })
  const snap = await readAdminSettingsSnapshot(env, db)
  assert.equal(snap.canPersist, true)
  assert.equal(snap.values.STRIPE_SECRET_KEY.masked, true)
  assert.equal(snap.values.STRIPE_SECRET_KEY.encrypted, true)
  assert.equal(snap.values.STRIPE_SECRET_KEY.source, 'db')
  assert.equal(snap.values.STRIPE_SECRET_KEY.value.includes('secret_value_9999'), false)
  assert.equal(snap.values.THEME_PRESET.value, 'vercel')
  assert.equal(snap.customKv['custom.hero_badge'], 'v1.2')

  // SSRF guard: overriding BF16_BASE_URL without resupplying BF16_API_KEY must be rejected!
  await assert.rejects(
    runAdminSettingTest(env, db, {
      testId: 'test.storage_ai',
      params: { target: 'ai_text' },
      configOverrides: { BF16_BASE_URL: 'https://attacker.example.test/steal' },
    }),
    /resupply|secret/i,
  )

  // WeCom and Feishu webhook URLs carry embedded credentials and must be stored encrypted & masked.
  await updateAdminSettings(env, db, humanOwner, {
    OPS_NOTIFY_WECOM_WEBHOOK_URL: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=top-secret-key-9876',
    OPS_NOTIFY_FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-hook-5432',
    OPS_NOTIFY_WEBHOOK_SECRET: 'generic-webhook-secret-123456',
    OPS_NOTIFY_TELEGRAM_BOT_TOKEN: '123456:telegram-bot-secret',
    OPS_NOTIFY_TELEGRAM_CHAT_ID: '-100999888777',
  })
  const secSnap = await readAdminSettingsSnapshot(env, db)
  assert.equal(secSnap.values.OPS_NOTIFY_WECOM_WEBHOOK_URL.masked, true)
  assert.equal(secSnap.values.OPS_NOTIFY_WECOM_WEBHOOK_URL.encrypted, true)
  assert.equal(secSnap.values.OPS_NOTIFY_WECOM_WEBHOOK_URL.value.includes('top-secret-key-9876'), false)
  assert.equal(secSnap.values.OPS_NOTIFY_FEISHU_WEBHOOK_URL.masked, true)
  assert.equal(secSnap.values.OPS_NOTIFY_FEISHU_WEBHOOK_URL.encrypted, true)

  // Changing Telegram chat ID alone does not exfiltrate the fixed-domain bot token, so it needs no token resupply.
  const chatOnly = await updateAdminSettings(env, db, humanOwner, { OPS_NOTIFY_TELEGRAM_CHAT_ID: '-100111222333' })
  assert.deepEqual(chatOnly.updatedKeys, ['OPS_NOTIFY_TELEGRAM_CHAT_ID'])
  assert.equal(chatOnly.propagationTtlSeconds, 20)
  // Changing the generic webhook endpoint URL still requires resupplying its signing secret.
  await assert.rejects(
    runAdminSettingTest(env, db, {
      testId: 'test.ops_notify',
      params: { channel: 'webhook' },
      configOverrides: { OPS_NOTIFY_WEBHOOK_URL: 'https://hooks.example.test/other-webhook' },
    }),
    /resupply|secret/i,
  )

  // Admin Agent cannot mutate webhook routing, payment toggles, catalog JSON, host allowlists, or auth flags.
  for (const forbiddenPatch of [
    { OPS_NOTIFY_WECOM_WEBHOOK_URL: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=attacker' },
    { OPS_NOTIFY_TELEGRAM_CHAT_ID: '-100666' },
    { COMMERCE_CATALOG: '{"products":[]}' },
    { WAFFO_ENABLED: 'true' },
    { MEDIA_OUTPUT_HOSTS: 'evil.example.test' },
    { A7S_DOMAIN: 'hijack.example.test' },
    { BRAND_LOGO_URL: 'https://cdn.example.test/logo.png' },
  ]) {
    assert.ok(patchTouchesSensitiveKeys(forbiddenPatch).length > 0)
    await assert.rejects(
      updateAdminSettings(env, db, agentPrincipal, forbiddenPatch),
      /human administrator/i,
    )
  }

  // Persistence-time URL & SSRF validation rejects non-HTTPS and private/link-local hosts.
  for (const badPatch of [
    { BRAND_LOGO_URL: 'http://127.0.0.1/logo.png' },
    { OPS_NOTIFY_WEBHOOK_URL: 'https://169.254.169.254/latest/meta-data' },
    { BF16_BASE_URL: 'https://10.0.0.8/v1', BF16_API_KEY: 'sk-test' },
  ]) {
    await assert.rejects(
      updateAdminSettings(env, db, humanOwner, badPatch),
      /HTTPS|private|restricted|URL/i,
    )
  }
})

test('Ops Notify blocks private SSRF targets and signs Feishu/Generic webhooks cleanly', async () => {
  for (const badUrl of [
    'http://127.0.0.1/hook',
    'https://localhost/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/internal',
    'https://192.168.1.10/hook',
    'https://[::1]/hook',
  ]) {
    assert.throws(() => assertSafeOutboundUrl(badUrl), /HTTPS|private|local|blocked|URL/i)
  }

  const calls = []
  const mockFetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{"ok":true}', { status: 200 })
  }

  const store = createAdminRuntimeConfigStore(
    {
      OPS_NOTIFY_ENABLED: 'true',
      OPS_NOTIFY_ON_PAYMENT: 'true',
      OPS_NOTIFY_FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-id',
      OPS_NOTIFY_FEISHU_SECRET: 'feishu-hmac-secret',
      OPS_NOTIFY_WEBHOOK_URL: 'https://hooks.example.test/events',
      OPS_NOTIFY_WEBHOOK_SECRET: 'generic-hmac-secret',
    },
    null,
  )
  const dispatcher = createOpsNotifyDispatcher(store, mockFetch)
  await dispatcher.notifyChargeSettled({
    orderId: 'ord-1',
    accountId: 'acc-1',
    provider: 'stripe',
    sku: 'pro-monthly',
    amountMinor: 1900,
    currency: 'USD',
    origin: 'https://app.example.test',
  })

  assert.equal(calls.length, 2)
  const feishuCall = calls.find(c => c.url.includes('feishu'))
  const feishuBody = JSON.parse(feishuCall.init.body)
  assert.ok(feishuBody.timestamp && feishuBody.sign)

  const genericCall = calls.find(c => c.url.includes('hooks.example.test'))
  assert.ok(genericCall.init.headers['X-A7s-Signature'])
})

test('starter updates check sends zero domain/cookies, caches 1h, and degrades gracefully on error', async () => {
  resetUpdatesCacheForTest()
  let fetchCount = 0
  let capturedHeaders = null
  const mockFetch = async (url, init) => {
    fetchCount += 1
    capturedHeaders = init?.headers ?? {}
    assert.equal(String(url), 'https://api.github.com/repos/AIPMAndy/FreeStack/releases?per_page=20')
    assert.equal(init?.redirect, 'error')
    return Response.json([
      {
        tag_name: 'v9.9.9',
        name: 'FreeStack v9.9.9',
        published_at: '2026-12-18T08:00:00Z',
        body: 'New release',
        html_url: 'https://github.com/AIPMAndy/FreeStack/releases/tag/v9.9.9',
      },
    ])
  }

  const first = await checkStarterUpdates({ currentVersion: '1.2.0', fetcher: mockFetch, nowMs: () => 10_000 })
  assert.equal(first.status, 'ok')
  assert.equal(first.upToDate, false)
  assert.equal(first.latestVersion, '9.9.9')
  assert.equal(first.cached, false)
  assert.equal(capturedHeaders['User-Agent'], 'a7s-builder-updates')
  assert.equal(first.planCommand, first.upgradeCommand)
  assert.match(first.planCommand, /mkdtempSync/)

  // Cached hit within 1h does not issue another fetch.
  const second = await checkStarterUpdates({ currentVersion: '1.2.0', fetcher: mockFetch, nowMs: () => 20_000 })
  assert.equal(second.cached, true)
  assert.equal(fetchCount, 1)

  // Degrades cleanly when upstream errors.
  resetUpdatesCacheForTest()
  const down = await checkStarterUpdates({
    currentVersion: '1.2.0',
    fetcher: async () => new Response('down', { status: 503 }),
    forceRefresh: true,
  })
  assert.equal(down.status, 'unavailable')
  assert.equal(down.upToDate, false)
  assert.match(down.upgradeCommand, /scripts\/upgrade\.mjs/)

  // Empty release arrays are reported unavailable, never a false up-to-date claim.
  resetUpdatesCacheForTest()
  const empty = await checkStarterUpdates({ currentVersion: '1.2.0', fetcher: async () => Response.json([]) })
  assert.equal(empty.status, 'unavailable')
  assert.equal(empty.upToDate, false)
})
