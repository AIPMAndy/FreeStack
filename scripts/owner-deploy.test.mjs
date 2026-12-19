import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { writePrivate } from '../template/media/private-files.mjs'

const repository = fileURLToPath(new URL('../', import.meta.url))

for (const initial of ['fresh', 'existing', 'interrupted'])
test('the 2-key owner command provisions and verifies a ' + initial + ' project through the local fake control plane', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starter-owner-deploy-test-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const project = join(dir, 'project')
  const home = join(dir, 'home')
  const name = 'fixture-owner-site'
  const origin = 'https://' + name + '.example.workers.dev'
  const state = join(dir, 'state.json')
  const secrets = join(dir, 'keys.json')
  await mkdir(home)
  await writePrivate(secrets, {
    BF16_API_KEY: 'fixture-only-bf16-key', EVOLINK_API_KEY: 'fixture-only-evolink-key',
  })
  execFileSync(process.execPath, [join(repository, 'scripts/create.mjs'), '--target', project, '--name', name,
    '--preset', 'launch-assistant'])
  const cfPackage = join(project, 'node_modules/cf')
  await mkdir(cfPackage, { recursive: true })
  await cp(join(repository, 'scripts/fixtures/owner-fake-cf.mjs'), join(cfPackage, 'cf.mjs'))
  await writeFile(join(cfPackage, 'package.json'), JSON.stringify({
    name: 'cf', version: '0.0.0-fixture', exports: { './package.json': './package.json' }, bin: { cf: 'cf.mjs' },
  }))
  function run(...args) {
    const out = execFileSync(process.execPath, ['media/owner-setup.mjs',
      ...(args.includes('--resume-image-tag') ? [] : ['--secrets-file', secrets]), ...args], {
      cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HOME: home, USERPROFILE: home, STARTER_FAKE_STATE: state,
        STARTER_COMMERCE_ACTIVE: 'false', STARTER_MEDIA_OWNER_DB_ID: '',
        NODE_OPTIONS: '--import=' + new URL('./fixtures/owner-fake-worker.mjs', import.meta.url).href },
    })
    assert.doesNotMatch(out, /fixture-only-(bf16|evolink)-key|[a-f\d]{64}/i)
    return JSON.parse(out)
  }
  await writeFile(state, JSON.stringify({ project, name, origin, created: [], secrets: [],
    ...(initial === 'existing' ? { version: randomUUID(), tag: 'preexisting-demo' } : {}),
    failOnce: initial === 'interrupted' }))
  if (initial === 'interrupted') assert.throws(() => run(), /did not complete/)
  const result = initial === 'interrupted' ? run('--resume-image-tag', 'fixture-image-v1') : run()
  assert.equal(result.studio, origin + '/media')
  const readState = async () => JSON.parse(await readFile(state, 'utf8'))
  const first = await readState()
  assert.deepEqual(first.created, ['d1', 'r2', 'queue', 'container'])
  assert.deepEqual(first.secrets.sort(), ['BF16_API_KEY', 'DEMO_ACCESS_CODE', 'EVOLINK_API_KEY', 'MEDIA_OWNER_LOGIN_HASH', 'SESSION_SECRET'])
  assert.equal(first.owner, true)
  if (initial === 'interrupted') assert.equal(first.image,
    'registry.cloudflare.com/' + 'a'.repeat(32) + '/' + name + '-media:fixture-image-v1')
  const database = new DatabaseSync(join(project, '.cloudflare/fake-owner.sqlite'))
  t.after(() => database.close())
  const marker = database.prepare('SELECT origin, mode FROM starter_owner_environment WHERE slot = 1').get()
  assert.equal(marker.origin, origin)
  assert.equal(marker.mode, 'owner')
  assert.ok(database.prepare("SELECT name FROM sqlite_schema WHERE name='starter_media_owner_sessions'").get())
  assert.ok(database.prepare("SELECT name FROM sqlite_schema WHERE name='starter_media_jobs'").get())
  if (initial === 'fresh') return
  assert.equal(run().credential, result.credential)
  const resumed = await readState()
  assert.deepEqual(resumed.created, first.created)
  assert.equal(resumed.db, first.db)
  assert.equal(resumed.hash, first.hash)
  assert.equal(run('--rotate').credential, result.credential)
  const rotated = await readState()
  assert.equal(rotated.db, first.db)
  assert.notEqual(rotated.hash, first.hash)
})

test('ownerSetup explicitly blocks non-default text provider (OpenRouter) and conflicting media settings without mutating site.config.json', async t => {
  const conflicts = [
    [{ textProvider: 'openrouter', openrouterModel: 'openai/gpt-4.1-mini' }, /Owner studio currently supports only the default BF16\.ai \+ EvoLink/],
    [{ textProvider: '   ' }, /bf16 or openrouter/],
    [{ acceptanceOnly: true }, /media\.acceptanceOnly/],
    [{ acceptanceOnly: 'true' }, /media\.acceptanceOnly/],
    [{ bf16Model: 'qwen/qwen4-35b-a3b-uncensored' }, /media\.bf16Model/],
  ]
  for (const [mediaPatch, pattern] of conflicts) {
    const dir = await mkdtemp(join(tmpdir(), 'starter-owner-conflict-block-'))
    t.after(() => rm(dir, { force: true, recursive: true }))
    const project = join(dir, 'project')
    execFileSync(process.execPath, [join(repository, 'scripts/create.mjs'), '--target', project, '--name', 'fixture-owner-or', '--preset', 'launch-assistant'])
    const sitePath = join(project, 'site.config.json')
    const site = JSON.parse(await readFile(sitePath, 'utf8'))
    const customized = { ...site, media: mediaPatch }
    const before = JSON.stringify(customized, null, 2) + '\n'
    await writeFile(sitePath, before)
    const { ownerSetup } = await import(pathToFileURL(join(project, 'media/owner-setup.mjs')).href)
    await assert.rejects(() => ownerSetup(project, { 'dry-run': true }), pattern)
    assert.equal(await readFile(sitePath, 'utf8'), before)
  }
})
