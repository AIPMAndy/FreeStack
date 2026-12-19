import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fixture, seedIdentity } from '../modules/commerce/commerce/tests/fixture.ts'
import {
  createRuntimeConfigStore,
  encryptConfigValue,
  isProtectedConfigKey,
  RUNTIME_CONFIG_TABLE_SQL,
  RuntimeConfigError,
} from '../template/src/kernel/runtime-config.ts'
import {
  getCorruptedRuntimeConfigKeys,
  invalidateEffectiveRuntimeEnvCache,
  resolveEffectiveRuntimeEnv,
} from '../template/src/admin/runtime-env.ts'
import {
  readAdminSettingsSnapshot,
  registerSettingsCatalogValidator,
  runAdminSettingTest,
  updateAdminSettings,
} from '../template/src/admin/settings-test.ts'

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

const { catalog } = await import('../modules/commerce/src/commerce/billing/catalog.ts')
const { adapters } = await import('../modules/commerce/src/commerce/providers/index.ts')
await import('../modules/commerce/src/commerce/admin-operations.ts')
hooks.deregister()

registerSettingsCatalogValidator(json => {
  catalog({ COMMERCE_CATALOG: json })
})

function createSqliteD1(sqlite) {
  let countOnConfigTable = 0
  function makeStatement(query, params = []) {
    return {
      bind(...values) {
        return makeStatement(query, values)
      },
      async first() {
        if (/starter_runtime_config/.test(query)) countOnConfigTable += 1
        return sqlite.prepare(query).get(...params) ?? null
      },
      async all() {
        if (/starter_runtime_config/.test(query)) countOnConfigTable += 1
        return { results: sqlite.prepare(query).all(...params) }
      },
      async run() {
        if (/starter_runtime_config/.test(query)) countOnConfigTable += 1
        return { meta: { changes: Number(sqlite.prepare(query).run(...params).changes) } }
      },
      _query: query,
      _params: params,
    }
  }
  return {
    get configQueryCount() {
      return countOnConfigTable
    },
    resetCount() {
      countOnConfigTable = 0
    },
    prepare(query) {
      return makeStatement(query)
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const results = []
        for (const stmt of statements) {
          if (/^SELECT|^WITH/i.test(stmt._query.trim())) {
            results.push({ results: sqlite.prepare(stmt._query).all(...stmt._params), meta: { changes: 0 } })
          } else {
            results.push({ results: [], meta: { changes: Number(sqlite.prepare(stmt._query).run(...stmt._params).changes) } })
          }
        }
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
}

function makeConfigDb() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(RUNTIME_CONFIG_TABLE_SQL)
  return { sqlite, db: createSqliteD1(sqlite) }
}

test('effective runtime env overlays only real D1 rows, protects keys and native bindings, and supports spread/in/local writes', async () => {
  const master = 'm'.repeat(48)
  const { sqlite, db } = makeConfigDb()
  const encryptedKey = await encryptConfigValue('bf16-from-d1-secret', master)
  sqlite.prepare('INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES (?, ?, 1, 1, ?)').run('BF16_API_KEY', encryptedKey, 'owner')
  sqlite.prepare('INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES (?, ?, 0, 1, ?)').run('BRAND_NAME', 'D1 Brand', 'owner')
  sqlite.prepare('INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES (?, ?, 0, 1, ?)').run('MEDIA_LIVE', 'false', 'owner')
  // Tamper protected key directly in D1 and try to sneak a binding-shaped key name.
  sqlite.prepare('INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES (?, ?, 0, 1, ?)').run('COMMERCE_AUTH_SECRET', 'evil-secret-override-000000', 'owner')
  sqlite.prepare('INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES (?, ?, 0, 1, ?)').run('MEDIA_BUCKET', 'evil-string-bucket', 'owner')

  const fakeBucket = { get: async () => null }
  const markerFn = function marker() { return this.markerValue }
  const rawEnv = {
    RUNTIME_CONFIG_MASTER_KEY: master,
    COMMERCE_DB: db,
    COMMERCE_AUTH_SECRET: 'real-secret-0123456789abcdef0123456789',
    BRAND_NAME: 'Env Brand',
    MEDIA_LIVE: 'true',
    MARKER: 'env-marker-not-in-schema', // not in schema -> never overridden even if in D1
    MEDIA_BUCKET: fakeBucket,
    markerValue: 42,
    markerFn,
    OFFICIAL_DEMO: 'false',
  }

  const env = await resolveEffectiveRuntimeEnv(rawEnv)
  assert.equal(env.BRAND_NAME, 'D1 Brand')
  assert.equal(env.BF16_API_KEY, 'bf16-from-d1-secret', 'D1-only secret key appears via Proxy get')
  assert.equal(env.MEDIA_LIVE, 'false', 'D1 row overrides env string')
  assert.equal(env.COMMERCE_AUTH_SECRET, 'real-secret-0123456789abcdef0123456789')
  assert.equal(env.MEDIA_BUCKET, fakeBucket, 'object binding never replaced by string')
  assert.equal(env.MARKER, 'env-marker-not-in-schema')
  assert.equal(env.markerFn(), 42, 'function property bound to target')
  assert.equal('BF16_API_KEY' in env, true)
  assert.ok(Object.keys(env).includes('BF16_API_KEY'))

  const spread = { ...env }
  assert.equal(spread.BF16_API_KEY, 'bf16-from-d1-secret', 'spread includes D1-only override keys')
  assert.equal(spread.BRAND_NAME, 'D1 Brand')
  assert.equal(spread.MEDIA_BUCKET, fakeBucket)

  env.BRAND_NAME = 'Local Request Only'
  assert.equal(env.BRAND_NAME, 'Local Request Only')
  assert.equal(rawEnv.BRAND_NAME, 'Env Brand', 'local write never mutates shared target env')
  env.COMMERCE_AUTH_SECRET = 'hijack'
  assert.equal(env.COMMERCE_AUTH_SECRET, 'real-secret-0123456789abcdef0123456789', 'protected key set is a no-op')

  const env2 = await resolveEffectiveRuntimeEnv(env)
  assert.equal(env2, env, 'wrapping an already wrapped env is idempotent')

  const demoRaw = { OFFICIAL_DEMO: 'true', COMMERCE_DB: db, BRAND_NAME: 'Demo' }
  assert.equal(await resolveEffectiveRuntimeEnv(demoRaw), demoRaw)

  // Schema defaultValue must NOT override rawEnv when there is no D1 row for that key.
  const defaultsSchema = [
    { id: 'g', label: 'G', fields: [{ key: 'MEDIA_LIVE', label: 'L', type: 'boolean', defaultValue: false }] },
  ]
  const plainStore = createRuntimeConfigStore({ db, env: rawEnv, schema: defaultsSchema })
  const plainOverrides = await plainStore.getServerOverrides()
  assert.equal(plainOverrides.values.has('MEDIA_LIVE'), true, 'MEDIA_LIVE has explicit D1 row above')
  sqlite.prepare("DELETE FROM starter_runtime_config WHERE key = 'MEDIA_LIVE'").run()
  invalidateEffectiveRuntimeEnvCache(db)
  const envAfterDelete = await resolveEffectiveRuntimeEnv({ ...rawEnv })
  assert.equal(envAfterDelete.MEDIA_LIVE, 'true', 'after clearing D1 row env value survives (schema default ignored)')
  assert.ok(isProtectedConfigKey('COMMERCE_AUTH_SECRET'))
})

test('effective runtime env caches 20s snapshots with single-flight load and invalidates immediately on settings update', async () => {
  const { sqlite, db } = makeConfigDb()
  sqlite.prepare('INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES (?, ?, 0, 1, ?)').run('BRAND_NAME', 'First', 'owner')
  const rawEnv = { COMMERCE_DB: db, BRAND_NAME: 'EnvFallback' }

  db.resetCount()
  const [a, b, c] = await Promise.all([
    resolveEffectiveRuntimeEnv(rawEnv),
    resolveEffectiveRuntimeEnv({ ...rawEnv }),
    resolveEffectiveRuntimeEnv({ ...rawEnv }),
  ])
  assert.equal(a.BRAND_NAME, 'First')
  assert.equal(b.BRAND_NAME, 'First')
  assert.equal(c.BRAND_NAME, 'First')
  assert.equal(db.configQueryCount, 1, 'concurrent cold callers share one D1 read via inflight promise')

  db.resetCount()
  sqlite.prepare("UPDATE starter_runtime_config SET value = 'Direct SQL Change' WHERE key = 'BRAND_NAME'").run()
  const cached = await resolveEffectiveRuntimeEnv({ ...rawEnv })
  assert.equal(cached.BRAND_NAME, 'First', 'within TTL cached snapshot reused without D1 read')
  assert.equal(db.configQueryCount, 0)

  // Invalidate forces reload and picks up change.
  invalidateEffectiveRuntimeEnvCache(db)
  const refreshed = await resolveEffectiveRuntimeEnv({ ...rawEnv })
  assert.equal(refreshed.BRAND_NAME, 'Direct SQL Change')
  assert.equal(db.configQueryCount, 1)

  // In-flight rejection clears cache entry so later calls can retry cleanly (transient DB failure falls back to rawEnv).
  let shouldThrow = true
  const flakyDb = {
    prepare(query) {
      if (shouldThrow && /starter_runtime_config/.test(query)) {
        throw new Error('D1 transient network error')
      }
      return db.prepare(query)
    },
    batch: (...args) => db.batch(...args),
  }
  const flakyEnv = { COMMERCE_DB: flakyDb, BRAND_NAME: 'RawEnvBrand' }
  const fellBack = await resolveEffectiveRuntimeEnv(flakyEnv)
  assert.equal(fellBack, flakyEnv, 'transient failure gracefully falls back to rawEnv')
  shouldThrow = false
  sqlite.prepare("UPDATE starter_runtime_config SET value = 'Recovered Value' WHERE key = 'BRAND_NAME'").run()
  const recovered = await resolveEffectiveRuntimeEnv(flakyEnv)
  assert.equal(recovered.BRAND_NAME, 'Recovered Value', 'failed load did not poison cache entry')
})

test('corrupted encrypted values fall back to env and surface corruptedKeys without throwing', async () => {
  const oldMaster = 'old-master-secret-0123456789abcdef0123456789'
  const newMaster = 'new-master-secret-9876543210zyxwvutsrqponm'
  const { db } = makeConfigDb()
  const storeOld = createRuntimeConfigStore({
    db,
    env: { RUNTIME_CONFIG_MASTER_KEY: oldMaster },
    schema: [{ id: 'ai', label: 'AI', fields: [{ key: 'BF16_API_KEY', label: 'K', type: 'secret', secret: true }] }],
  })
  await storeOld.update({ BF16_API_KEY: 'secret-encrypted-under-old-master' }, 'owner')

  const rotatedEnv = { COMMERCE_DB: db, RUNTIME_CONFIG_MASTER_KEY: newMaster, BF16_API_KEY: 'bf16-env-fallback-key' }
  const env = await resolveEffectiveRuntimeEnv(rotatedEnv)
  assert.equal(env.BF16_API_KEY, 'bf16-env-fallback-key', 'unreadable D1 secret falls back to env binding instead of 500')
  const corrupted = await getCorruptedRuntimeConfigKeys(rotatedEnv)
  assert.ok(corrupted.includes('BF16_API_KEY'))
})

test('missing runtime config table is negative-cached without repeated failing D1 queries', async () => {
  const sqlite = new DatabaseSync(':memory:')
  const db = createSqliteD1(sqlite)
  db.resetCount()
  const rawEnv = { COMMERCE_DB: db, BRAND_NAME: 'NoTableEnv' }
  const a = await resolveEffectiveRuntimeEnv(rawEnv)
  assert.equal(a.BRAND_NAME, 'NoTableEnv')
  await resolveEffectiveRuntimeEnv(rawEnv)
  assert.ok(db.configQueryCount <= 1, `expected <=1 query against missing table, got ${db.configQueryCount}`)
})

test('runtime config update validates boolean, number, and select option types and normalizes booleans', async () => {
  const { sqlite, db } = makeConfigDb()
  const schema = [
    {
      id: 'flags',
      label: 'Flags',
      fields: [
        { key: 'FLAG_A', label: 'A', type: 'boolean' },
        { key: 'COUNT_A', label: 'N', type: 'number' },
        { key: 'PICK_A', label: 'P', type: 'select', options: [{ label: 'One', value: 'one' }] },
      ],
    },
  ]
  const store = createRuntimeConfigStore({ db, env: {}, schema })
  await store.update({ FLAG_A: '1', COUNT_A: '3.5', PICK_A: 'one' }, 'owner')
  assert.equal(await store.getServerValue('FLAG_A'), 'true')
  await store.update({ FLAG_A: 'false' }, 'owner')
  assert.equal(await store.getServerValue('FLAG_A'), 'false')
  await assert.rejects(() => store.update({ FLAG_A: 'maybe' }, 'owner'), err => err instanceof RuntimeConfigError && err.code === 'invalid_field_value')
  await assert.rejects(() => store.update({ COUNT_A: 'abc' }, 'owner'), err => err instanceof RuntimeConfigError && err.code === 'invalid_field_value')
  await assert.rejects(() => store.update({ PICK_A: 'invalid' }, 'owner'), err => err instanceof RuntimeConfigError && err.code === 'invalid_field_value')
  assert.equal(sqlite.prepare('SELECT value FROM starter_runtime_config WHERE key = ?').get('FLAG_A').value, 'false')
})

test('settings save enforces full catalog schema, root-only merchant keys, strict origins, and key/mode match', async () => {
  const f = fixture()
  const db = f.db
  const master = 'master-secret-0123456789abcdef0123456789abcd'
  const baseEnv = { ...f.env, RUNTIME_CONFIG_MASTER_KEY: master, COMMERCE_MODE: 'test' }
  const owner = { kind: 'human_owner', actorId: 'owner:1', userId: 'u1', roles: ['super_admin'], capabilities: new Set(['*']), authMethod: 'account_session', isEnvOwner: true }
  const rbacAdmin = { kind: 'human_rbac', actorId: 'rbac:2', userId: 'u2', roles: ['ops'], capabilities: new Set(['admin.settings.write']), authMethod: 'account_session', isEnvOwner: false }

  // Non-root RBAC admin cannot write merchant credentials.
  await assert.rejects(
    updateAdminSettings(baseEnv, db, rbacAdmin, { STRIPE_SECRET_KEY: 'sk_test_rbac_secret_1234' }),
    err => err && err.status === 403 && err.code === 'owner_required',
  )
  // Root owner can save valid Stripe test key in test mode.
  await updateAdminSettings(baseEnv, db, owner, { STRIPE_SECRET_KEY: 'sk_test_owner_secret_123456' })
  // Live Stripe key while COMMERCE_MODE=test cannot be enabled.
  await assert.rejects(
    updateAdminSettings(baseEnv, db, owner, { STRIPE_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_live_wrongmode_1234' }),
    err => err && err.code === 'payment_mode_mismatch',
  )

  // Full catalog validator rejects malformed products missing refs even though JSON shape is an object.
  await assert.rejects(
    updateAdminSettings(baseEnv, db, owner, { COMMERCE_CATALOG: JSON.stringify({ products: [{ sku: 'bad sku', kind: 'pack', amount: 0, currency: 'usd', units: 1 }] }) }),
    err => err && err.code === 'invalid_catalog_json',
  )
  const goodCatalog = JSON.stringify({
    defaultProvider: 'stripe',
    products: [{ sku: 'pack-good', kind: 'pack', amount: 1500, currency: 'USD', units: 100, refs: { stripe: 'price_good' } }],
  })
  await updateAdminSettings(baseEnv, db, owner, { COMMERCE_CATALOG: goodCatalog })

  // BF16_BASE_URL rejects path segments on save even when secret is resupplied.
  await assert.rejects(
    updateAdminSettings(baseEnv, db, owner, { BF16_BASE_URL: 'https://api.bf16.ai/v1', BF16_API_KEY: 'bf16-new-key-123456' }),
    err => err && err.code === 'invalid_url',
  )
  await updateAdminSettings(baseEnv, db, owner, { BF16_BASE_URL: 'https://api.bf16.ai', BF16_API_KEY: 'bf16-new-key-123456' })

  // Snapshot exposes corruptedKeys field (empty here).
  const snap = await readAdminSettingsSnapshot(baseEnv, db)
  assert.deepEqual(snap.corruptedKeys, [])

  // OpenRouter connectivity test probes the exact /api/v1/models endpoint.
  let probedUrl = ''
  const orResult = await runAdminSettingTest(
    baseEnv,
    db,
    {
      testId: 'test.storage_ai',
      params: { target: 'ai_text' },
      configOverrides: { MEDIA_TEXT_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'sk-or-v1-test-key-123' },
    },
    async url => {
      probedUrl = String(url)
      return new Response('{"data":[]}', { status: 200 })
    },
  )
  assert.equal(orResult.ok, true)
  assert.equal(probedUrl, 'https://openrouter.ai/api/v1/models')

  // BF16 connectivity test rejects non-origin base URLs.
  const bfBad = await runAdminSettingTest(
    baseEnv,
    db,
    {
      testId: 'test.storage_ai',
      params: { target: 'ai_text' },
      configOverrides: { MEDIA_TEXT_PROVIDER: 'bf16', BF16_BASE_URL: 'https://api.bf16.ai/v1', BF16_API_KEY: 'bf16-key-resupply-123' },
    },
    async () => new Response('{}', { status: 200 }),
  )
  assert.equal(bfBad.ok, false)

  // Waffo Web Crypto RSA PKCS8 / SPKI import validation rejects garbage and accepts a real RSA pair.
  const keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  const pkcs8B64 = Buffer.from(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)).toString('base64')
  const spkiB64 = Buffer.from(await crypto.subtle.exportKey('spki', keyPair.publicKey)).toString('base64')
  const pkcs8Pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8B64}\n-----END PRIVATE KEY-----`
  const spkiPem = `-----BEGIN PUBLIC KEY-----\n${spkiB64}\n-----END PUBLIC KEY-----`

  const goodWaffo = await runAdminSettingTest(
    baseEnv,
    db,
    {
      testId: 'test.payments',
      params: { provider: 'waffo' },
      configOverrides: {
        WAFFO_MERCHANT_ID: 'mch_test_123',
        WAFFO_STORE_ID: 'store_test_123',
        WAFFO_PRIVATE_KEY: pkcs8Pem,
        WAFFO_WEBHOOK_PUBLIC_KEY: spkiPem,
      },
    },
    async () => new Response('{}', { status: 200 }),
  )
  assert.equal(goodWaffo.ok, true, goodWaffo.summary)

  const badWaffo = await runAdminSettingTest(
    baseEnv,
    db,
    {
      testId: 'test.payments',
      params: { provider: 'waffo' },
      configOverrides: {
        WAFFO_MERCHANT_ID: 'mch_test_123',
        WAFFO_STORE_ID: 'store_test_123',
        WAFFO_PRIVATE_KEY: 'x'.repeat(128),
      },
    },
    async () => new Response('{}', { status: 200 }),
  )
  assert.equal(badWaffo.ok, false)
})

test('KEEP_EXISTING preserves webhook verification adapters when new sales are disabled without explicit opt-out', () => {
  const base = {
    COMMERCE_MODE: 'test',
    DEMO_MODE: 'false',
    COMMERCE_ORIGIN: 'https://pay.example.test',
    STRIPE_SECRET_KEY: 'sk_test_key_123456',
    STRIPE_WEBHOOK_SECRET: 'whsec_test_123456',
  }
  const keepOn = adapters({ ...base, STRIPE_ENABLED: 'false' })
  assert.ok(keepOn.stripe, 'stripe adapter retained for existing callbacks')
  assert.equal(keepOn.stripe.checkoutEnabled, false)

  const keepExplicitOff = adapters({ ...base, STRIPE_ENABLED: 'false', STRIPE_KEEP_EXISTING: 'false' })
  assert.equal(keepExplicitOff.stripe, undefined, 'explicit opt-out disables existing adapter')
})


test('F1 StarterModule authHooks slot fires via module registry and pipeline omits empty queue/scheduled handlers', async () => {
  const { registerStarterModule, resetStarterModulesForTest } = await import('../template/src/kernel/module-registry.ts')
  const { emitAuthUserCreated, clearAuthLifecycleHooksForTest } = await import('../template/src/kernel/auth-hooks.ts')
  const { composeWorkerPipeline } = await import('../template/src/kernel/worker-pipeline.ts')

  resetStarterModulesForTest()
  clearAuthLifecycleHooksForTest()
  let called = 0
  registerStarterModule({
    id: 'test-module-auth',
    order: 1,
    authHooks: {
      onUserCreated() {
        called += 1
      },
    },
  })
  const fakeDb = { prepare() {}, batch: async () => [] }
  await emitAuthUserCreated({ db: fakeDb, env: {}, userId: 'u-hook', provider: 'password', nowEpoch: 1 })
  assert.equal(called, 1, 'declarative StarterModule authHooks are wired into emitter')

  const plainBase = { async fetch() { return new Response('ok') } }
  const plainPipeline = composeWorkerPipeline(plainBase)
  assert.equal(plainPipeline.queue, undefined, 'no empty queue handler exported when no consumer exists')
  assert.equal(plainPipeline.scheduled, undefined, 'no empty scheduled handler exported when no cron exists')

  resetStarterModulesForTest()
  clearAuthLifecycleHooksForTest()

})

test('listAdminCreditLedger selects signedUnits, adjustment reasons, and valid ordering without duplicate rows', async () => {
  const { adminAdjustAccountCredits, listAdminCreditLedger } = await import('../modules/commerce/src/commerce/admin-service.ts')
  const f = fixture()
  const u = await seedIdentity(f.sqlite, 'ledger-admin')
  const adminDb = f.db
  await adminAdjustAccountCredits(adminDb, 'test', ownerPrincipalLite(), { accountId: u.context.accountId, delta: 120, reason: 'Goodwill grant' })
  await adminAdjustAccountCredits(adminDb, 'test', ownerPrincipalLite(), { accountId: u.context.accountId, delta: -30, reason: 'Correction deduction' })

  const res = await listAdminCreditLedger(adminDb, 'test', { accountId: u.context.accountId, page: 1, pageSize: 50 })
  assert.ok(res.items.length > 0)
  const adminAdjustRows = res.items.filter(r => r.action === 'admin_adjust')
  assert.equal(adminAdjustRows.length, 2, 'admin adjustments come from ledger rows without UNION duplication')
  const plus = adminAdjustRows.find(r => Number(r.signedUnits) === 120)
  const minus = adminAdjustRows.find(r => Number(r.signedUnits) === -30)
  assert.ok(plus, 'grant admin_adjust row has positive signedUnits and joinable balance columns')
  assert.ok(minus, 'deduct admin_adjust row has negative signedUnits via task_id join')
  assert.equal(plus.adjustReason, 'Goodwill grant')
  assert.equal(minus.adjustReason, 'Correction deduction')
  assert.equal(typeof plus.balanceBefore, 'number')
  assert.equal(typeof minus.balanceAfter, 'number')
})

function ownerPrincipalLite() {
  return { kind: 'human_owner', actorId: 'owner:ledger', userId: 'ledger-u', roles: ['super_admin'], capabilities: new Set(['*']), authMethod: 'account_session', isEnvOwner: true }
}
