import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
const [area, verb, part, action] = args
const value = flag => args[args.indexOf(flag) + 1]
const statePath = process.env.STARTER_FAKE_STATE
const state = JSON.parse(readFileSync(statePath))
const project = state.project
const site = JSON.parse(readFileSync(join(project, 'site.config.json')))
const name = state.name
const resource = name + '-media'
const save = () => writeFileSync(statePath, JSON.stringify(state))
const respond = data => console.log(JSON.stringify(data))
const text = value => ({ type: 'text', value })
const secret = { type: 'secret' }
const subdomain = { url: state.origin, enabled: true, previews_enabled: false }

function build() {
  const output = join(project, '.cloudflare/output/v1')
  const worker = join(output, 'workers/default')
  const container = join(output, 'containers', resource)
  mkdirSync(worker, { recursive: true })
  mkdirSync(container, { recursive: true })
  const env = {
    ASSETS: { type: 'assets' }, CF_VERSION_METADATA: { type: 'version-metadata' },
    DEMO_MODE: text('false'), TEST_PROTECTION: text('false'), OFFICIAL_DEMO: text('false'),
    DEMO_ACCESS_CODE: secret, SESSION_SECRET: secret, MEDIA_OWNER_LOGIN_HASH: secret,
    MEDIA_OWNER_MODE: text('true'), MEDIA_OWNER_ORIGIN: text(process.env.STARTER_MEDIA_OWNER_ORIGIN),
    MEDIA_OWNER_DB: { type: 'd1', id: process.env.STARTER_MEDIA_OWNER_DB_ID },
    MEDIA_LIVE: text('true'), MEDIA_EXTERNAL: text('false'), MEDIA_OUTPUT_HOSTS: text(site.media.outputHosts.join(',')),
    BF16_API_KEY: secret, EVOLINK_API_KEY: secret,
    MEDIA_BUCKET: { type: 'r2', name: resource }, MEDIA_QUEUE: { type: 'queue', name: resource },
    MEDIA_RENDERER: { type: 'durable-object', worker: name, exportName: 'MediaRenderer' },
    MEDIA_RENDERER_POOL_SIZE: text(String(site.media.rendererPoolSize ?? 4)),
  }
  writeFileSync(join(worker, 'worker.config.json'), JSON.stringify({
    name, env, workersDev: true, previewUrls: false, assets: { runWorkerFirst: false },
    triggers: [{ type: 'queue', name: resource, maxBatchSize: 1 }, { type: 'scheduled', schedule: '* * * * *' }],
    exports: { MediaRenderer: { storage: 'sqlite', container: resource } },
  }))
  writeFileSync(join(container, 'container.config.json'), JSON.stringify({
    image: { localReference: 'fixture-renderer' }, maxInstances: site.media.rendererPoolSize ?? 4, instanceType: 'standard-2',
  }))
  // Emit minimal prebuilt server bundle and Vite client manifest artifacts so deploy.mjs budget checks run.
  mkdirSync(join(worker, 'bundle'), { recursive: true })
  writeFileSync(join(worker, 'bundle/index.js'), 'export default { fetch() { return new Response("fixture") } }\n')
  mkdirSync(join(worker, 'assets/.vite'), { recursive: true })
  mkdirSync(join(worker, 'assets/assets'), { recursive: true })
  writeFileSync(join(worker, 'assets/assets/index-fixture.js'), 'export const fixtureEntry = true;\n')
  writeFileSync(join(worker, 'assets/.vite/manifest.json'), JSON.stringify({
    'index.html': { file: 'assets/index-fixture.js', isEntry: true, imports: [] },
  }))
}

function database() {
  if (verb === 'list') return state.db ? [{ uuid: state.db, name: name + '-owner' }] : []
  if (verb === 'create') {
    if (state.db) throw new Error('Duplicate D1 creation')
    state.db = randomUUID()
    state.created.push('d1')
    save()
    return { uuid: state.db }
  }
  const sql = new DatabaseSync(join(project, '.cloudflare/fake-owner.sqlite'))
  try {
    if (verb === 'raw') {
      const statement = sql.prepare(value('--sql'))
      const params = args.flatMap((arg, index) => arg === '--params' ? [args[index + 1]] : [])
      const rows = /^SELECT/i.test(value('--sql')) ? statement.all(...params).map(row => Object.values(row)) : []
      if (!/^SELECT/i.test(value('--sql'))) statement.run(...params)
      return [{ success: true, results: { rows } }]
    }
    if (verb === 'migrations' && part === 'apply') {
      const table = value('--table')
      const dir = join(project, value('--dir'))
      if (!['starter_media_migrations', 'starter_owner_migrations'].includes(table)) throw new Error('Wrong migration scope')
      sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY, name TEXT UNIQUE)`)
      for (const filename of readdirSync(dir).filter(file => file.endsWith('.sql')).sort()) {
        if (sql.prepare(`SELECT 1 FROM ${table} WHERE name = ?`).get(filename)) continue
        sql.exec(readFileSync(join(dir, filename), 'utf8'))
        sql.prepare(`INSERT INTO ${table} (name) VALUES (?)`).run(filename)
      }
      return []
    }
    throw new Error('Unknown fake D1 operation')
  } finally { sql.close() }
}

if (area === 'build') build()
else if (area === 'auth' && verb === 'whoami') respond({
  authenticated: true, tokenValid: true, profile: { name: value('--profile') }, accounts: [{ id: 'a'.repeat(32) }],
})
else if (area === 'workers' && verb === 'get') {
  if (state.version) respond({ name, subdomain })
  else { console.error('10007 worker not found'); process.exitCode = 1 }
} else if (area === 'workers' && verb === 'list') respond([{ name: 'fixture-existing', subdomain: {
  url: state.origin.replace(name + '.', 'fixture-existing.'),
} }])
else if (area === 'workers' && verb === 'check') respond({ bundle: { gzipSizeBytes: 1234 } })
else if (area === 'workers' && verb === 'deployments') respond([{ versions: [{ version_id: state.version, percentage: 100 }] }])
else if (area === 'workers' && verb === 'versions') respond({ id: state.version, annotations: { 'workers/tag': state.tag } })
else if (area === 'workers' && verb === 'secrets') respond(state.secrets.map(name => ({ name })))
else if (area === 'd1') respond(database())
else if (area === 'r2' && part === 'list') respond({ buckets: state.bucket ? [{ name: resource, creation_date: state.bucket }] : [] })
else if (area === 'r2' && part === 'create') {
  if (state.bucket) throw new Error('Duplicate bucket creation')
  state.bucket = 'fixture-creation'
  state.created.push('r2')
  save()
  respond({})
} else if (area === 'r2' && part === 'domains') respond(action === 'managed' ? { enabled: false } : [])
else if (area === 'queues' && verb === 'list') respond(state.queue ? [{ queue_name: resource, queue_id: state.queue }] : [])
else if (area === 'queues' && verb === 'get') respond({ queue_name: resource, queue_id: state.queue })
else if (area === 'queues' && verb === 'consumers') respond(state.app ? [{ type: 'worker', script: name }] : [])
else if (area === 'queues' && verb === 'create') {
  if (state.queue) throw new Error('Duplicate queue creation')
  state.queue = randomUUID()
  state.created.push('queue')
  save()
  respond({})
} else if (area === 'containers' && verb === 'applications' && part === 'list') {
  respond(state.app ? [{ name: resource, id: state.app, configuration: { image: 'stale-list-image' } }] : [])
} else if (area === 'containers' && verb === 'applications' && part === 'get' && action === state.app) {
  respond({ name: resource, id: state.app, max_instances: site.media.rendererPoolSize ?? 4, scheduling_policy: 'default',
    durable_objects: { namespace_id: 'fixture-media-renderer' }, configuration: { image: state.image } })
}
else if (area === 'containers' && verb === 'images') respond([{ name: resource, tags: ['fixture-image-v1'] }])
else if (area === 'durable-objects' && verb === 'namespaces') respond([{
  id: 'fixture-media-renderer', script: name, class: 'MediaRenderer', use_sqlite: true,
}])
else if (area === 'deploy' && args.includes('--dry-run')) respond({})
else if (area === 'deploy') {
  if (args.includes('--secrets-file')) {
    const secrets = JSON.parse(readFileSync(value('--secrets-file')))
    state.secrets = Object.keys(secrets)
    state.hash = secrets.MEDIA_OWNER_LOGIN_HASH
  }
  const container = join(project, '.cloudflare/output/v1/containers', resource, 'container.config.json')
  state.image = JSON.parse(readFileSync(container, 'utf8')).image.reference
  state.version = randomUUID()
  state.tag = value('--tag')
  state.owner = true
  if (state.failOnce) {
    state.failOnce = false
    save()
    console.error('Fixture Container upload interrupted after Worker activation')
    process.exit(1)
  }
  if (!state.app) {
    state.created.push('container')
    state.app = randomUUID()
  }
  save()
} else throw new Error('Unexpected fake cf command: ' + [area, verb, part].join(' '))
