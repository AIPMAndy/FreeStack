import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { checkRuntime } from '../template/scripts/runtime.ts'
import { targetOrigin, validateSecrets, validateWorker } from '../template/scripts/deployment.mjs'
import { activeVersion, discoverOrigin, verifyProfile } from '../template/scripts/cloudflare.mjs'
import { databaseStatus, ensureMedia, mediaStatus, queueByName } from '../template/scripts/resources.mjs'

const name = 'example-studio'
const origin = 'https://example-studio.workspace.workers.dev'
const resource = name + '-media'
const site = { testProtection: true, officialDemo: true }
const secret = { type: 'secret' }
const text = value => ({ type: 'text', value })
const worker = { name, workersDev: true, previewUrls: false, assets: { runWorkerFirst: true },
  env: { ASSETS: { type: 'assets' }, CF_VERSION_METADATA: { type: 'version-metadata' },
    DEMO_MODE: text('true'), TEST_PROTECTION: text('true'), OFFICIAL_DEMO: text('true'),
    DEMO_ACCESS_CODE: secret, SESSION_SECRET: secret, VERSION_READ_TOKEN: secret } }

test('official Demo rejects mixed modes and incomplete protection at config and output checks', () => {
  assert.throws(() => checkRuntime({ officialDemo: true, testProtection: false }), /testProtection/)
  assert.throws(() => checkRuntime({ ...site, media: { enabled: true } }), /protected Demo/)
  assert.throws(() => checkRuntime({ ...site, officialDemo: 'false' }), /boolean/)
  for (const key of ['STARTER_COMMERCE_ACTIVE', 'STARTER_STRIPE_ENABLED', 'STARTER_DODO_ENABLED', 'STARTER_WAFFO_KEEP_EXISTING']) {
    const previous = process.env[key]
    try {
      process.env[key] = 'true'
      assert.throws(() => checkRuntime(site), /protected Demo/)
    } finally {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    }
  }
  for (const field of Object.keys(worker.env)) {
    const broken = structuredClone(worker)
    delete broken.env[field]
    assert.throws(() => validateWorker(site, { name }, broken))
  }
  assert.throws(() => validateWorker(site, { name }, { ...worker, assets: { runWorkerFirst: false } }))
  for (const key of ['BF16_API_KEY', 'EVOLINK_API_KEY', 'OPENROUTER_API_KEY', 'FAL_KEY', 'COMMERCE_DB', 'STRIPE_SECRET_KEY', 'MEDIA_BUCKET']) {
    assert.throws(() => validateWorker(site, { name }, { ...worker, env: { ...worker.env, [key]: secret } }))
  }
})

test('secret names are taken from the actual bindings and checked without printing values', () => {
  const plan = validateWorker(site, { name }, worker)
  const values = Object.fromEntries(plan.secrets.map(k => [k, randomUUID()]))
  validateSecrets(plan, values)
  validateSecrets(plan, {}, plan.secrets)
  assert.throws(() => validateSecrets(plan, {}), /Missing Worker secret/)
  assert.throws(() => validateSecrets(plan, { ...values, BF16_API_KEY: randomUUID() }), /undeclared/)
  assert.throws(() => validateSecrets(plan, { ...values, VERSION_READ_TOKEN: 'short' }), /minimum 32/)
  assert.throws(() => validateSecrets(plan, { ...values, SESSION_SECRET: values.DEMO_ACCESS_CODE }), /separate/)
})

test('profile, workers.dev address and 100 percent active deployment are independent checks', () => {
  const profile = { authenticated: true, tokenValid: true, profile: { name: 'default' }, accounts: [{ id: 'scoped' }] }
  assert.equal(verifyProfile(() => profile, 'default'), 'scoped')
  assert.throws(() => verifyProfile(() => profile, 'other'))
  assert.throws(() => verifyProfile(() => ({ ...profile, accounts: [{}, {}] }), 'default'))
  assert.equal(discoverOrigin(null, name, { subdomain: { url: origin } }), origin)
  assert.equal(discoverOrigin(() => [{ name: 'another', subdomain: { url: origin.replace(name, 'another') } }], name), origin)
  for (const other of [origin + '/other', origin.replace(name, 'other'), origin.replace('https', 'http'), origin + '.example.org']) {
    assert.throws(() => targetOrigin(other, name))
  }
  const version_id = randomUUID()
  assert.equal(activeVersion(() => [{ versions: [{ version_id, percentage: 100 }] }], name), version_id)
  assert.throws(() => activeVersion(() => [{ versions: [{ version_id, percentage: 50 }] }], name))
})

test('D1 preflight uses only SELECT and refuses another site or a populated unmarked database', async () => {
  const plan = { db: randomUUID(), origin, mode: 'test' }
  for (const rows of [[['starter_environment']], [['foreign_table']], [['starter_owner_environment']]]) {
    const cf = args => {
      assert.deepEqual(args.slice(0, 4), ['d1', 'raw', plan.db, '--sql'])
      assert.match(args[4], /^SELECT /)
      return [{ success: true, results: { rows: args[4].includes('sqlite_schema') ? rows : [['https://wrong.test', 'live']] } }]
    }
    await assert.rejects(databaseStatus(cf, plan), /another origin|separate databases|unmarked/)
  }
})

test('queue discovery paginates and selects the exact queue', () => {
  const cf = args => {
    if (args[1] === 'get') return { queue_name: resource, queue_id: args[2] }
    return args[3] === '1' ? Array(100).fill({ queue_name: resource + '-other' }) : [{ queue_name: resource, queue_id: 'match' }]
  }
  assert.equal(queueByName(cf, resource).queue_id, 'match')
})

test('private media recovery accepts cf script fields, rejects other producers and creates only the missing queue', () => {
  const plan = { name, resource }
  const calls = []
  let queue = false, publicAccess = false, producer = name
  const cf = args => {
    const key = args.slice(0, 3).join(' ')
    if (key === 'r2 buckets list') return { buckets: [{ name: resource }] }
    if (key === 'r2 buckets domains') return args[3] === 'managed' ? { enabled: publicAccess } : { domains: [] }
    if (args[1] === 'create') { calls.push(args[0]); queue = true; return {} }
    if (args[1] === 'list') return queue ? [{ queue_name: resource, queue_id: 'q' }] : []
    if (args[1] === 'get') return { queue_name: resource, queue_id: 'q', producers: [{ script: producer, type: 'worker' }] }
    if (key === 'queues consumers list') return [{ script: name, type: 'worker' }]
    assert.fail(key)
  }
  const initial = mediaStatus(cf, plan)
  assert.throws(() => ensureMedia(cf, plan, initial, false))
  ensureMedia(cf, plan, initial, true)
  ensureMedia(cf, plan, mediaStatus(cf, plan, true), true)
  assert.deepEqual(calls, ['queues'])
  producer = 'another'
  assert.throws(() => mediaStatus(cf, plan), /another producer/)
  publicAccess = true
  assert.throws(() => mediaStatus(cf, plan), /private R2/)
})

test('image recovery uses the exact managed repository and an explicitly verified tag', async () => {
  const { registryImage } = await import('../template/scripts/resources.mjs')
  const plan = { resource, renderer: true }
  const account = 'a'.repeat(32)
  const cf = args => {
    assert.deepEqual(args, ['containers', 'images', 'list', '--filter', '^' + resource + '$'])
    return [{ name: resource, tags: ['verified'] }]
  }
  assert.equal(registryImage(cf, plan, account, 'verified'), 'registry.cloudflare.com/' + account + '/' + resource + ':verified')
  assert.throws(() => registryImage(cf, plan, account, 'wrong'))
  assert.throws(() => registryImage(cf, plan, account, '../other'))
  assert.throws(() => registryImage(() => [{ name: 'other', tags: ['verified'] }], plan, account, 'verified'))
})

test('renderer shares readiness, observes exit, and submits a concurrent encode only once', async () => {
  const { readFile } = await import('node:fs/promises')
  const { stripTypeScriptTypes } = await import('node:module')
  const source = await readFile(new URL('../template/src/media/renderer.ts', import.meta.url), 'utf8')
  const js = stripTypeScriptTypes(source.replace("import { DurableObject } from 'cloudflare:workers'", 'class DurableObject {}'), { mode: 'strip' })
  const { MediaRenderer } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
  const ready = Promise.withResolvers()
  const exited = Promise.withResolvers()
  let probes = 0, encodes = 0, starts = 0, monitored
  const container = {
    running: false,
    start(options) {
      assert.equal(options.enableInternet, false)
      starts++
      this.running = true
    },
    setInactivityTimeout: async () => {},
    monitor: () => exited.promise,
    getTcpPort: () => ({
      fetch: async (url, options) => {
        if (url.endsWith('/health')) {
          probes++
          await ready.promise
          return new Response(null, { status: 204 })
        }
        encodes++
        assert(options.body instanceof ArrayBuffer)
        return new Response('encoded')
      },
    }),
  }
  const renderer = new MediaRenderer({ container, waitUntil(promise) { monitored = promise } }, {})
  const render = () => renderer.fetch(new Request('http://internal/render', { method: 'POST', body: '{}' }))
  const health = renderer.fetch(new Request('http://internal/health'))
  const first = render()
  assert.equal((await render()).status, 503)
  ready.resolve()
  assert.equal((await health).status, 204)
  assert.equal(await (await first).text(), 'encoded')
  assert.deepEqual([starts, probes, encodes], [1, 1, 1])
  exited.resolve()
  await monitored
  container.running = false
  container.monitor = () => Promise.reject(new Error('unexpected exit code: 2'))
  container.getTcpPort = () => ({ fetch: async () => { throw new Error('cold') } })
  const failure = await render()
  assert.equal(failure.status, 503)
  assert.equal(failure.headers.get('X-Renderer-Status'), 'exit-2')
  assert.equal(encodes, 1)
})

test('a Container rollout checks the individual application and its actual DO namespace', () => {
  let script = name
  const cf = args => {
    const key = args.slice(0, 3).join(' ')
    if (key === 'r2 buckets list') return { buckets: [] }
    if (args[0] === 'queues') return []
    if (key === 'containers applications list') return [{ name: resource, id: 'app', configuration: { image: 'old' } }]
    if (key === 'containers applications get') {
      assert.equal(args[3], 'app')
      return { name: resource, id: 'app', configuration: { image: 'current' }, max_instances: 1,
        scheduling_policy: 'default', durable_objects: { namespace_id: 'ns' } }
    }
    if (key === 'durable-objects namespaces list') return [{ id: 'ns', script, class: 'MediaRenderer', use_sqlite: true }]
    assert.fail(key)
  }
  const plan = { name, resource, renderer: true }
  assert.equal(mediaStatus(cf, plan).app.configuration.image, 'current')
  script = 'unrelated'
  assert.throws(() => mediaStatus(cf, plan), /namespace/)
})

test('OpenRouter text provider drives selector, model and OPENROUTER_API_KEY secret without requiring BF16_API_KEY, and rejects owner/acceptance modes', async t => {
  const { execFileSync } = await import('node:child_process')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { fileURLToPath, pathToFileURL } = await import('node:url')
  const dir = await mkdtemp(join(tmpdir(), 'starter-openrouter-cf-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const project = join(dir, 'project')
  const repoRoot = fileURLToPath(new URL('../', import.meta.url))
  execFileSync(process.execPath, [
    join(repoRoot, 'scripts/create.mjs'),
    '--target', project,
    '--name', name,
    '--modules', 'agent-api,media,commerce',
  ])
  const { resolveTextProviderConfig } = await import(pathToFileURL(join(project, 'media/text-provider.ts')).href)
  const { validateWorker: projectValidateWorker, validateSecrets: projectValidateSecrets } = await import(
    pathToFileURL(join(project, 'scripts/deployment.mjs')).href
  )
  const { checkRuntime: projectCheckRuntime } = await import(
    pathToFileURL(join(project, 'scripts/runtime.ts')).href
  )
  const dbId = randomUUID()
  const prev = {
    STARTER_COMMERCE_ACTIVE: process.env.STARTER_COMMERCE_ACTIVE,
    STARTER_COMMERCE_DB_ID: process.env.STARTER_COMMERCE_DB_ID,
    STARTER_COMMERCE_ORIGIN: process.env.STARTER_COMMERCE_ORIGIN,
    STARTER_COMMERCE_MODE: process.env.STARTER_COMMERCE_MODE,
  }
  try {
    process.env.STARTER_COMMERCE_ACTIVE = 'true'
    process.env.STARTER_COMMERCE_DB_ID = dbId
    process.env.STARTER_COMMERCE_ORIGIN = origin
    process.env.STARTER_COMMERCE_MODE = 'live'

    // 1) Default BF16 config keeps legacy secret & binding contract
    const defaultResolved = resolveTextProviderConfig({ units: { 'agent-api': 1 } })
    assert.equal(defaultResolved.provider, 'bf16')
    assert.equal(defaultResolved.secretKey, 'BF16_API_KEY')
    assert.equal(defaultResolved.selectorBinding, null)

    // 2) OpenRouter config generates selector, model and OPENROUTER_API_KEY without BF16_API_KEY
    const orSite = {
      testProtection: false,
      media: {
        enabled: true,
        textProvider: 'openrouter',
        openrouterModel: 'openai/gpt-4.1-mini',
        units: { 'agent-api': 1 },
      },
    }
    const orResolved = resolveTextProviderConfig(orSite.media)
    assert.deepEqual(orResolved, {
      provider: 'openrouter',
      needsText: true,
      secretKey: 'OPENROUTER_API_KEY',
      modelBinding: { key: 'OPENROUTER_MODEL', value: 'openai/gpt-4.1-mini' },
      selectorBinding: { key: 'MEDIA_TEXT_PROVIDER', value: 'openrouter' },
    })

    const orWorker = {
      name,
      workersDev: true,
      previewUrls: false,
      assets: { runWorkerFirst: false },
      triggers: [
        { type: 'queue', name: resource, maxBatchSize: 1 },
        { type: 'scheduled', schedule: '* * * * *' },
      ],
      env: {
        ASSETS: { type: 'assets' },
        CF_VERSION_METADATA: { type: 'version-metadata' },
        DEMO_MODE: text('false'),
        TEST_PROTECTION: text('false'),
        OFFICIAL_DEMO: text('false'),
        DEMO_ACCESS_CODE: secret,
        SESSION_SECRET: secret,
        COMMERCE_DB: { type: 'd1', id: dbId },
        COMMERCE_AUTH_SECRET: secret,
        COMMERCE_MODE: text('live'),
        COMMERCE_ORIGIN: text(origin),
        MEDIA_LIVE: text('true'),
        MEDIA_BUCKET: { type: 'r2', name: resource },
        MEDIA_QUEUE: { type: 'queue', name: resource },
        MEDIA_TEXT_PROVIDER: text('openrouter'),
        OPENROUTER_MODEL: text('openai/gpt-4.1-mini'),
        OPENROUTER_API_KEY: secret,
      },
    }
    const plan = projectValidateWorker(orSite, { name }, orWorker)
    assert.ok(plan.secrets.includes('OPENROUTER_API_KEY'))
    assert.equal(plan.secrets.includes('BF16_API_KEY'), false)
    const supplied = Object.fromEntries(plan.secrets.map(k => [k, randomUUID()]))
    projectValidateSecrets(plan, supplied)
    assert.throws(() => projectValidateSecrets(plan, { ...supplied, BF16_API_KEY: randomUUID() }), /undeclared/)

    // P2-1: Bidirectional validateWorker checks reject BF16_API_KEY paired with stray MEDIA_TEXT_PROVIDER=openrouter
    const defaultSite = {
      testProtection: false,
      media: { enabled: true, units: { 'agent-api': 1 } },
    }
    const defaultWorkerWithWrongSelector = {
      ...orWorker,
      env: {
        ...orWorker.env,
        MEDIA_TEXT_PROVIDER: text('openrouter'),
        OPENROUTER_MODEL: undefined,
        OPENROUTER_API_KEY: undefined,
        BF16_API_KEY: secret,
      },
    }
    delete defaultWorkerWithWrongSelector.env.OPENROUTER_MODEL
    delete defaultWorkerWithWrongSelector.env.OPENROUTER_API_KEY
    assert.throws(
      () => projectValidateWorker(defaultSite, { name }, defaultWorkerWithWrongSelector),
      /MEDIA_TEXT_PROVIDER/,
    )

    // P1-4: Non-boolean acceptanceOnly (string "true", number 1, string "false") rejected strictly
    for (const badAcceptance of ['true', 1, 'false', 0]) {
      assert.throws(
        () => projectCheckRuntime({
          testProtection: false,
          media: { enabled: true, acceptanceOnly: badAcceptance, textProvider: 'openrouter', openrouterModel: 'openai/gpt-4.1-mini', units: { 'agent-api': 1 } },
        }),
        /boolean/i,
      )
      assert.throws(
        () => resolveTextProviderConfig({
          acceptanceOnly: badAcceptance,
          textProvider: 'openrouter',
          openrouterModel: 'openai/gpt-4.1-mini',
          units: { 'agent-api': 1 },
        }),
        /boolean/i,
      )
    }

    // 3) Missing or invalid model / conflicting bf16Model rejected by checkRuntime
    assert.throws(
      () => projectCheckRuntime({ testProtection: false, media: { enabled: true, textProvider: 'openrouter', units: { 'agent-api': 1 } } }),
      /media\.openrouterModel/,
    )
    assert.throws(
      () => projectCheckRuntime({ testProtection: false, media: { enabled: true, textProvider: 'openrouter', openrouterModel: 'bad model', units: { 'agent-api': 1 } } }),
      /whitespace/,
    )
    assert.throws(
      () => projectCheckRuntime({ testProtection: false, media: { enabled: true, textProvider: 'openrouter', openrouterModel: 'openai/gpt-4.1-mini', bf16Model: 'deepseek/x', units: { 'agent-api': 1 } } }),
      /Remove media\.bf16Model/,
    )
    assert.throws(
      () => projectCheckRuntime({ testProtection: false, media: { enabled: true, openrouterModel: 'openai/gpt-4.1-mini', units: { 'agent-api': 1 } } }),
      /media\.textProvider/,
    )
    assert.throws(
      () => projectCheckRuntime({ testProtection: false, media: { enabled: true, textProvider: 'fal', units: { 'agent-api': 1 } } }),
      /bf16 or openrouter/,
    )

    // 4) Owner mode and acceptanceOnly explicitly reject OpenRouter
    assert.throws(
      () => resolveTextProviderConfig({ ownerMode: true, textProvider: 'openrouter', openrouterModel: 'openai/gpt-4.1-mini', units: { 'launch-assistant': 1 } }),
      /Owner studio currently supports only the default BF16\.ai \+ EvoLink/,
    )
    assert.throws(
      () => projectCheckRuntime({ testProtection: false, media: { enabled: true, acceptanceOnly: true, textProvider: 'openrouter', openrouterModel: 'openai/gpt-4.1-mini', units: { 'agent-api': 1 } } }),
      /Paid acceptance mode currently supports only the default BF16\.ai \+ EvoLink/,
    )
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
