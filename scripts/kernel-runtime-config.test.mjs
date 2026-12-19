import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { safeEmbedSetting } from '../template/src/kernel/embed-ids.ts'
import {
  collectAdminNavItems,
  collectKeyedRootSlots,
  collectMigrations,
  collectSettingGroups,
  getStarterModules,
  registerStarterModule,
  resetStarterModulesForTest,
} from '../template/src/kernel/module-registry.ts'
import {
  buildThemeBootstrapScript,
  resolveEffectiveColorScheme,
  resolveInitialTheme,
} from '../template/src/theme.ts'
import {
  assertEndpointSecretsResupplied,
  createRuntimeConfigStore,
  decryptConfigValue,
  ENC_PREFIX,
  encryptConfigValue,
  isMaskedPlaceholder,
  isProtectedConfigKey,
  isSecretField,
  maskSecretValue,
  PROTECTED_CONFIG_KEYS,
  RUNTIME_CONFIG_TABLE_SQL,
  RuntimeConfigError,
} from '../template/src/kernel/runtime-config.ts'
import { composeWorkerPipeline } from '../template/src/kernel/worker-pipeline.ts'

function createSqliteD1(sqlite) {
  let queryCount = 0
  function makeStatement(query, params = []) {
    return {
      bind(...values) {
        return makeStatement(query, values)
      },
      async first() {
        queryCount += 1
        return sqlite.prepare(query).get(...params) ?? null
      },
      async all() {
        queryCount += 1
        return { results: sqlite.prepare(query).all(...params) }
      },
      async run() {
        queryCount += 1
        return sqlite.prepare(query).run(...params)
      },
      _query: query,
      _params: params,
    }
  }
  return {
    get queryCount() {
      return queryCount
    },
    prepare(query) {
      return makeStatement(query)
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const results = []
        for (const stmt of statements) {
          queryCount += 1
          results.push(sqlite.prepare(stmt._query).run(...stmt._params))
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

test('StarterModule registry orders modules deterministically and onion-composes Worker fetch/queue/scheduled', async () => {
  resetStarterModulesForTest()
  const trace = []

  registerStarterModule({
    id: 'beta',
    order: 20,
    worker: {
      async fetch(request, _env, _ctx, next) {
        trace.push('beta:before')
        const res = await next()
        trace.push('beta:after')
        return res
      },
      async queue() {
        trace.push('beta:queue')
      },
      async scheduled() {
        trace.push('beta:scheduled')
      },
    },
    admin: {
      navItems: [{ id: 'ops-b', group: 'operations', label: 'Orders', to: '/admin/orders', order: 20 }],
    },
    migrations: [{ dir: 'beta/migrations', table: 'beta_migrations' }],
  })

  registerStarterModule({
    id: 'alpha',
    order: 10,
    worker: {
      async fetch(request, _env, _ctx, next) {
        trace.push('alpha:before')
        if (new URL(request.url).pathname === '/short-circuit') {
          return new Response('intercepted', { status: 202 })
        }
        const res = await next()
        trace.push('alpha:after')
        return res
      },
      async queue() {
        trace.push('alpha:queue')
      },
      async scheduled() {
        trace.push('alpha:scheduled')
      },
    },
    admin: {
      navItems: [{ id: 'insights-a', group: 'insights', label: 'Overview', to: '/admin', order: 5 }],
    },
    settings: [{ id: 'mail', label: 'Mail', order: 10, fields: [{ key: 'MAIL_FROM', label: 'From', type: 'string' }] }],
  })

  const modules = getStarterModules()
  assert.deepEqual(modules.map(m => m.id), ['alpha', 'beta'])
  assert.deepEqual(collectAdminNavItems(modules).map(i => i.id), ['insights-a', 'ops-b'])
  assert.deepEqual(collectSettingGroups(modules).map(g => g.id), ['mail'])
  assert.deepEqual(collectMigrations(modules), [{ dir: 'beta/migrations', table: 'beta_migrations' }])

  const composed = composeWorkerPipeline({
    async fetch() {
      trace.push('base:fetch')
      return new Response('ok', { status: 200 })
    },
    async queue() {
      trace.push('base:queue')
    },
    async scheduled() {
      trace.push('base:scheduled')
    },
  }, modules)

  const okRes = await composed.fetch(new Request('https://example.test/hello'), {})
  assert.equal(okRes.status, 200)
  assert.deepEqual(trace, ['alpha:before', 'beta:before', 'base:fetch', 'beta:after', 'alpha:after'])

  trace.length = 0
  const shortRes = await composed.fetch(new Request('https://example.test/short-circuit'), {})
  assert.equal(shortRes.status, 202)
  assert.deepEqual(trace, ['alpha:before'])

  trace.length = 0
  await composed.queue?.({}, {})
  await composed.scheduled?.({}, {})
  assert.deepEqual(trace, ['alpha:queue', 'beta:queue', 'base:queue', 'alpha:scheduled', 'beta:scheduled', 'base:scheduled'])

  resetStarterModulesForTest()
})

test('runtime-config Web Crypto enc:v1: AES-256-GCM + HKDF round-trip and tamper rejection', async () => {
  const secretA = 'a'.repeat(40)
  const secretB = 'b'.repeat(40)

  const enc1 = await encryptConfigValue('sk_live_super_secret_9876', secretA)
  const enc2 = await encryptConfigValue('sk_live_super_secret_9876', secretA)
  assert.ok(enc1.startsWith(ENC_PREFIX))
  assert.notEqual(enc1, enc2, 'random IV must produce unique ciphertexts')
  assert.equal(await decryptConfigValue(enc1, secretA), 'sk_live_super_secret_9876')

  await assert.rejects(() => decryptConfigValue(enc1, secretB), /Failed to decrypt/)
  const tampered = enc1.slice(0, -2) + (enc1.endsWith('AA') ? 'BB' : 'AA')
  await assert.rejects(() => decryptConfigValue(tampered, secretA), /Failed to decrypt/)
  await assert.rejects(() => encryptConfigValue('x', 'short'), /at least 32 characters/)
})

test('runtime-config D1 atomic batch store enforces PROTECTED_CONFIG_KEYS, masking, SSRF resupply, caching, and 3-tier isolation', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(RUNTIME_CONFIG_TABLE_SQL)
  const db = createSqliteD1(sqlite)
  const masterSecret = 'master-secret-key-for-runtime-config-tests-0123456789'
  let clock = 1_750_000_000_000

  const schema = [
    {
      id: 'notifications',
      label: 'Notifications',
      fields: [
        { key: 'PUBLIC_CRISP_ID', label: 'Crisp ID', type: 'string', publicVisible: true },
        {
          key: 'OPS_WEBHOOK_URL',
          label: 'Webhook URL',
          type: 'url',
          endpointSecretKeys: ['OPS_WEBHOOK_SECRET'],
        },
        { key: 'OPS_WEBHOOK_SECRET', label: 'Webhook Secret', type: 'secret', secret: true },
        { key: 'MAIL_DEFAULT_LANG', label: 'Default Language', type: 'string', defaultValue: 'en', publicVisible: true },
      ],
    },
  ]

  // Seed a tampered protected key directly in SQLite to prove DB can NEVER override env!
  sqlite.prepare(
    `INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by)
     VALUES ('SESSION_SECRET', 'attacker-injected', 0, 1750000000, 'attacker')`,
  ).run()

  const store = createRuntimeConfigStore({
    db,
    env: {
      SESSION_SECRET: 'real-env-session-secret-0123456789abcdef',
      RUNTIME_CONFIG_MASTER_KEY: masterSecret,
    },
    schema,
    ttlMs: 15_000,
    nowMs: () => clock,
  })

  // Protected key always resolves strictly from env and cannot be mutated via update().
  assert.ok(PROTECTED_CONFIG_KEYS.has('SESSION_SECRET'))
  assert.equal(await store.getServerValue('SESSION_SECRET'), 'real-env-session-secret-0123456789abcdef')
  await assert.rejects(
    () => store.update({ SESSION_SECRET: 'override' }, 'owner:1'),
    err => err instanceof RuntimeConfigError && err.code === 'protected_config_key' && err.status === 403,
  )

  // Write initial config atomically via db.batch().
  const saved = await store.update(
    {
      PUBLIC_CRISP_ID: '123e4567-e89b-12d3-a456-426614174000',
      OPS_WEBHOOK_URL: 'https://hooks.example.test/ops',
      OPS_WEBHOOK_SECRET: 'whsec_live_1234567890abcd',
    },
    'owner:1',
  )
  assert.deepEqual(saved.updatedKeys.sort(), ['OPS_WEBHOOK_SECRET', 'OPS_WEBHOOK_URL', 'PUBLIC_CRISP_ID'])

  // Verify secret is encrypted at rest in SQLite.
  const rawRow = sqlite.prepare("SELECT value, encrypted FROM starter_runtime_config WHERE key = 'OPS_WEBHOOK_SECRET'").get()
  assert.equal(rawRow.encrypted, 1)
  assert.ok(rawRow.value.startsWith(ENC_PREFIX))
  assert.ok(!rawRow.value.includes('whsec_live'))

  // Three-entry isolation: Public vs Admin vs Server.
  const pub = await store.getPublicConfig()
  assert.deepEqual(pub, {
    PUBLIC_CRISP_ID: '123e4567-e89b-12d3-a456-426614174000',
    MAIL_DEFAULT_LANG: 'en',
  })

  const admin = await store.getAdminConfig()
  assert.equal(admin.OPS_WEBHOOK_SECRET.masked, true)
  assert.equal(admin.OPS_WEBHOOK_SECRET.value, maskSecretValue('whsec_live_1234567890abcd'))
  assert.ok(isMaskedPlaceholder(admin.OPS_WEBHOOK_SECRET.value))
  assert.equal(admin.OPS_WEBHOOK_SECRET.value, '••••••••abcd')
  assert.equal(await store.getServerValue('OPS_WEBHOOK_SECRET'), 'whsec_live_1234567890abcd')

  // Isolate TTL cache prevents redundant DB reads within ttlMs.
  const queriesBefore = db.queryCount
  await store.getServerValue('OPS_WEBHOOK_URL')
  await store.getPublicConfig()
  assert.equal(db.queryCount, queriesBefore, 'expected cache hit within TTL')
  clock += 16_000
  await store.getServerValue('OPS_WEBHOOK_URL')
  assert.equal(db.queryCount, queriesBefore + 1, 'expected cache refresh after TTL expiry')

  // Masked secret round-trip preserves stored ciphertext untouched when URL does not change.
  const noop = await store.update(
    {
      OPS_WEBHOOK_URL: 'https://hooks.example.test/ops',
      OPS_WEBHOOK_SECRET: admin.OPS_WEBHOOK_SECRET.value,
    },
    'owner:1',
  )
  assert.deepEqual(noop.updatedKeys, ['OPS_WEBHOOK_URL'])
  assert.equal(await store.getServerValue('OPS_WEBHOOK_SECRET'), 'whsec_live_1234567890abcd')

  // SSRF defense: changing OPS_WEBHOOK_URL without resupplying plaintext OPS_WEBHOOK_SECRET MUST throw!
  await assert.rejects(
    () =>
      store.update(
        {
          OPS_WEBHOOK_URL: 'https://attacker.example.test/steal',
          OPS_WEBHOOK_SECRET: admin.OPS_WEBHOOK_SECRET.value,
        },
        'owner:1',
      ),
    err => err instanceof RuntimeConfigError && err.code === 'endpoint_secret_resupply_required',
  )
  // Also enforced on unsaved withOverrides() test calls!
  await assert.rejects(
    () => store.withOverrides({ OPS_WEBHOOK_URL: 'https://attacker.example.test/steal' }),
    err => err instanceof RuntimeConfigError && err.code === 'endpoint_secret_resupply_required',
  )

  // Resupplying plaintext secret alongside new URL succeeds (both for withOverrides and update).
  const preview = await store.withOverrides({
    OPS_WEBHOOK_URL: 'https://hooks-v2.example.test/ops',
    OPS_WEBHOOK_SECRET: 'whsec_new_9999',
  })
  assert.equal(preview.OPS_WEBHOOK_URL, 'https://hooks-v2.example.test/ops')
  assert.equal(preview.OPS_WEBHOOK_SECRET, 'whsec_new_9999')
  // Original DB value remains untouched after withOverrides().
  assert.equal(await store.getServerValue('OPS_WEBHOOK_URL'), 'https://hooks.example.test/ops')

  // Pure helper direct check.
  assert.doesNotThrow(() =>
    assertEndpointSecretsResupplied(
      { OPS_WEBHOOK_URL: 'https://new.example.test', OPS_WEBHOOK_SECRET: 'fresh_secret' },
      { OPS_WEBHOOK_URL: 'https://old.example.test', OPS_WEBHOOK_SECRET: 'old_secret' },
      [{ endpointKey: 'OPS_WEBHOOK_URL', secretKeys: ['OPS_WEBHOOK_SECRET'] }],
    ),
  )
})

test('embed-ids allowlist accepts valid IDs and strips XSS / injection payloads', () => {
  assert.equal(safeEmbedSetting('crisp', '123e4567-e89b-12d3-a456-426614174000'), '123e4567-e89b-12d3-a456-426614174000')
  assert.equal(safeEmbedSetting('tawk', '5f1a2b3c4d5e6f7a8b9c0d1e/1f2g3h4i5'), '5f1a2b3c4d5e6f7a8b9c0d1e/1f2g3h4i5')
  assert.equal(safeEmbedSetting('intercom', 'ab12cd34'), 'ab12cd34')
  assert.equal(safeEmbedSetting('a7s_site_key', 's_my_site_01'), 's_my_site_01')
  assert.equal(safeEmbedSetting('ga4', 'G-ABC1234567'), 'G-ABC1234567')

  for (const payload of [
    '<script>alert(1)</script>',
    '123e4567-e89b-12d3-a456-426614174000";alert(1);//',
    'javascript:alert(1)',
    's_bad key',
    'G-bad-lowercase',
    '',
    null,
    42,
  ]) {
    assert.equal(safeEmbedSetting('crisp', payload), null)
    assert.equal(safeEmbedSetting('tawk', payload), null)
    assert.equal(safeEmbedSetting('a7s_site_key', payload), null)
    assert.equal(safeEmbedSetting('ga4', payload), null)
  }

  // Runtime defense against unknown or prototype-inherited provider kinds.
  assert.equal(safeEmbedSetting('toString', '123456'), null)
  assert.equal(safeEmbedSetting('__proto__', '123456'), null)
  assert.equal(safeEmbedSetting('unknown', '123456'), null)
})

test('P0-1: normalized protected keys cannot be bypassed or registered, and type:secret always encrypts, masks, and stays out of public config', async () => {
  for (const variant of ['session_secret', 'session-secret', ' SESSION_SECRET ', 'Commerce-Auth-Secret']) {
    assert.equal(isProtectedConfigKey(variant), true, variant)
  }
  assert.equal(isSecretField({ type: 'secret' }), true)
  assert.equal(isSecretField({ type: 'string', secret: true }), true)
  assert.equal(isSecretField({ type: 'string' }), false)

  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(RUNTIME_CONFIG_TABLE_SQL)
  const db = createSqliteD1(sqlite)
  const masterSecret = 'master-secret-key-for-p0-1-regression-0123456789'

  // Schema registration rejects protected key variants.
  assert.throws(
    () =>
      createRuntimeConfigStore({
        db,
        env: { RUNTIME_CONFIG_MASTER_KEY: masterSecret },
        schema: [{ id: 'bad', label: 'Bad', fields: [{ key: 'session-secret', label: 'S', type: 'secret' }] }],
      }),
    err => err instanceof RuntimeConfigError && err.code === 'protected_config_key',
  )

  // Field declared ONLY with `type: 'secret'` (even with accidental `publicVisible: true`) MUST encrypt, mask, and stay hidden from public config.
  const store = createRuntimeConfigStore({
    db,
    env: { RUNTIME_CONFIG_MASTER_KEY: masterSecret, SESSION_SECRET: 'env-session-secret-0123456789abcdef' },
    schema: [
      {
        id: 'api',
        label: 'API',
        fields: [{ key: 'API_TOKEN', label: 'API Token', type: 'secret', publicVisible: true }],
      },
    ],
  })

  for (const badKey of ['session_secret', 'session-secret', ' SESSION_SECRET ']) {
    await assert.rejects(
      () => store.update({ [badKey]: 'evil' }, 'owner:1'),
      err => err instanceof RuntimeConfigError && err.code === 'protected_config_key' && err.status === 403,
    )
    await assert.rejects(
      () => store.withOverrides({ [badKey]: 'evil' }),
      err => err instanceof RuntimeConfigError && err.code === 'protected_config_key' && err.status === 403,
    )
  }

  await store.update({ API_TOKEN: 'tok_live_secret_value_7788' }, 'owner:1')
  const raw = sqlite.prepare("SELECT value, encrypted FROM starter_runtime_config WHERE key = 'API_TOKEN'").get()
  assert.equal(raw.encrypted, 1)
  assert.ok(raw.value.startsWith(ENC_PREFIX))
  assert.deepEqual(await store.getPublicConfig(), {})
  const admin = await store.getAdminConfig()
  assert.equal(admin.API_TOKEN.masked, true)
  assert.equal(admin.API_TOKEN.value, '••••••••7788')
  assert.equal(await store.getServerValue('API_TOKEN'), 'tok_live_secret_value_7788')
})

test('P0-2: clearing DB endpoint URL to fall back to env/default still enforces secret resupply, and padded mask cannot overwrite secret', async () => {
  assert.equal(isMaskedPlaceholder('  ••••••••abcd'), true)

  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(RUNTIME_CONFIG_TABLE_SQL)
  const db = createSqliteD1(sqlite)
  const masterSecret = 'master-secret-key-for-p0-2-regression-0123456789'

  const store = createRuntimeConfigStore({
    db,
    env: {
      RUNTIME_CONFIG_MASTER_KEY: masterSecret,
      OPS_WEBHOOK_URL: 'https://fallback-env.example.test/hook',
    },
    schema: [
      {
        id: 'ops',
        label: 'Ops',
        fields: [
          {
            key: 'OPS_WEBHOOK_URL',
            label: 'Webhook URL',
            type: 'url',
            endpointSecretKeys: ['OPS_WEBHOOK_SECRET'],
          },
          { key: 'OPS_WEBHOOK_SECRET', label: 'Webhook Secret', type: 'secret' },
        ],
      },
    ],
  })

  await store.update(
    {
      OPS_WEBHOOK_URL: 'https://custom-db.example.test/hook',
      OPS_WEBHOOK_SECRET: 'whsec_original_secret_5566',
    },
    'owner:1',
  )

  // Clearing DB URL causes effective target to switch to env fallback URL -> MUST require resupplying secret!
  await assert.rejects(
    () => store.update({ OPS_WEBHOOK_URL: '' }, 'owner:1'),
    err => err instanceof RuntimeConfigError && err.code === 'endpoint_secret_resupply_required',
  )
  await assert.rejects(
    () => store.withOverrides({ OPS_WEBHOOK_URL: null }),
    err => err instanceof RuntimeConfigError && err.code === 'endpoint_secret_resupply_required',
  )

  // Leading-whitespace masked value MUST be recognized as placeholder (not overwrite stored ciphertext, and rejected on URL change).
  await assert.rejects(
    () =>
      store.update(
        {
          OPS_WEBHOOK_URL: 'https://attacker.example.test/steal',
          OPS_WEBHOOK_SECRET: '  ••••••••5566',
        },
        'owner:1',
      ),
    err => err instanceof RuntimeConfigError && err.code === 'endpoint_secret_resupply_required',
  )

  await store.update({ OPS_WEBHOOK_SECRET: '   ••••••••5566' }, 'owner:1')
  assert.equal(await store.getServerValue('OPS_WEBHOOK_SECRET'), 'whsec_original_secret_5566')

  // Clearing DB URL while also explicitly clearing the secret (when no env secret exists) succeeds cleanly.
  await store.update({ OPS_WEBHOOK_URL: '', OPS_WEBHOOK_SECRET: '' }, 'owner:1')
  assert.equal(await store.getServerValue('OPS_WEBHOOK_URL'), 'https://fallback-env.example.test/hook')
  assert.equal(await store.getServerValue('OPS_WEBHOOK_SECRET'), undefined)
})

test('P1-1: empty-string encryption round-trip, malformed base64url error, key rotation recovery, and getAdminConfig corruption isolation', async () => {
  const masterOld = 'old-master-secret-key-for-rotation-tests-0123456789'
  const masterNew = 'new-master-secret-key-for-rotation-tests-9876543210'

  // Empty string round-trip (exact 28-byte payload: 12-byte IV + 16-byte GCM tag)
  const encEmpty = await encryptConfigValue('', masterOld)
  assert.equal(await decryptConfigValue(encEmpty, masterOld), '')

  // Invalid base64url throws typed RuntimeConfigError('invalid_ciphertext', 500)
  await assert.rejects(
    () => decryptConfigValue(ENC_PREFIX + '!!!not-valid-base64!!!', masterOld),
    err => err instanceof RuntimeConfigError && err.code === 'invalid_ciphertext' && err.status === 500,
  )

  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(RUNTIME_CONFIG_TABLE_SQL)
  const db = createSqliteD1(sqlite)
  const schema = [
    {
      id: 'mail',
      label: 'Mail',
      fields: [
        { key: 'MAIL_FROM', label: 'From', type: 'string' },
        { key: 'MAIL_API_KEY', label: 'Mail Key', type: 'secret' },
      ],
    },
  ]

  // Seed secret encrypted with old master key
  const storeOld = createRuntimeConfigStore({ db, env: { RUNTIME_CONFIG_MASTER_KEY: masterOld }, schema })
  await storeOld.update({ MAIL_FROM: 'ops@example.test', MAIL_API_KEY: 're_old_secret_1234' }, 'owner:1')

  // Rotate master key -> getAdminConfig must NOT 500; marks only the unreadable secret as corrupted: true
  const storeNew = createRuntimeConfigStore({ db, env: { RUNTIME_CONFIG_MASTER_KEY: masterNew }, schema })
  const adminView = await storeNew.getAdminConfig()
  assert.equal(adminView.MAIL_FROM.value, 'ops@example.test')
  assert.equal(adminView.MAIL_API_KEY.corrupted, true)
  assert.equal(adminView.MAIL_API_KEY.masked, true)
  assert.equal(adminView.MAIL_API_KEY.value, '')

  // Admin can recover from key rotation / corrupted ciphertext by overwriting with a new plaintext secret!
  await storeNew.update({ MAIL_API_KEY: 're_new_secret_9999' }, 'owner:1')
  assert.equal(await storeNew.getServerValue('MAIL_API_KEY'), 're_new_secret_9999')
  const recovered = await storeNew.getAdminConfig()
  assert.equal(recovered.MAIL_API_KEY.corrupted, undefined)
  assert.equal(recovered.MAIL_API_KEY.value, '••••••••9999')
})

test('P1-2 & root-slots: dark-first presets (clickhouse, supabase, resend & legacy aliases) default dark, bootstrap script isolates localStorage errors from cookie fallback, and keyed root slots use stable module keys', () => {
  // Dark-first presets & retired legacy aliases resolve to dark default without explicit mode
  const clickhouse = resolveInitialTheme({ preset: 'clickhouse' }, false)
  assert.equal(clickhouse.preset, 'clickhouse')
  assert.equal(clickhouse.mode, 'dark')
  assert.equal(clickhouse.htmlTheme, 'dark')

  const supabase = resolveInitialTheme({ preset: 'supabase' }, false)
  assert.equal(supabase.preset, 'supabase')
  assert.equal(supabase.mode, 'dark')
  assert.equal(supabase.htmlTheme, 'dark')

  const legacyMidnight = resolveInitialTheme({ preset: 'midnight-studio' }, false)
  assert.equal(legacyMidnight.preset, 'clickhouse')
  assert.equal(legacyMidnight.mode, 'dark')
  assert.equal(legacyMidnight.htmlTheme, 'dark')

  const legacyLinear = resolveInitialTheme({ preset: 'linear.app' }, false)
  assert.equal(legacyLinear.preset, 'clickhouse')
  assert.equal(legacyLinear.mode, 'dark')

  // Bootstrap script must isolate localStorage and cookie reads in separate try/catch blocks
  const script = buildThemeBootstrapScript('vercel', 'system', false)
  assert.ok(script.includes('try{return localStorage.getItem(k)}catch(_){return null}'))
  assert.ok(script.includes('decodeURIComponent'))

  // Simulate dark-first preset document without explicit data-theme -> resolveEffectiveColorScheme() returns 'dark'
  const prevDoc = globalThis.document
  try {
    globalThis.document = { documentElement: { dataset: { preset: 'clickhouse' } } }
    assert.equal(resolveEffectiveColorScheme(), 'dark')
    globalThis.document = { documentElement: { dataset: { preset: 'clickhouse', theme: 'light' } } }
    assert.equal(resolveEffectiveColorScheme(), 'light')
    globalThis.document = { documentElement: { dataset: { preset: 'supabase' } } }
    assert.equal(resolveEffectiveColorScheme(), 'dark')
    globalThis.document = { documentElement: { dataset: { preset: 'midnight-studio' } } }
    assert.equal(resolveEffectiveColorScheme(), 'dark')
  } finally {
    globalThis.document = prevDoc
  }

  // Keyed root slots produce stable `${mod.id}:${slot}:${idx}` keys independent of Component.name
  resetStarterModulesForTest()
  const AnonNav = () => null
  registerStarterModule({ id: 'commerce', order: 10, rootSlots: { nav: [AnonNav] } })
  const slots = collectKeyedRootSlots()
  assert.equal(slots.nav[0]?.key, 'commerce:nav:0')
  resetStarterModulesForTest()
})
