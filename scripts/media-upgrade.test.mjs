import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { configureProjectChecks } from './project-checks.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = 'package.json'
const legacyFiles = ['contracts', 'service', 'store'].map(name => 'src/media/' + name + '.ts')

function run(target, ...args) {
  return spawnSync(process.execPath, [join(root, 'scripts/create.mjs'), '--target', target, ...args], { encoding: 'utf8' })
}

function create(target, ...args) {
  const result = run(target, ...args)
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

async function legacy(t, { media = true, missingManifest = false, script } = {}) {
  const target = await mkdtemp(join(tmpdir(), 'media-upgrade-'))
  t.after(() => rm(target, { recursive: true, force: true }))
  create(target, ...(media ? ['--modules', 'media'] : []))
  for (const path of legacyFiles) {
    await copyFile(join(root, 'scripts/fixtures/legacy-v103-media', path), join(target, path))
  }
  const path = join(target, manifest)
  if (missingManifest) await rm(path)
  else {
    const pkg = JSON.parse(await readFile(path))
    pkg.scripts['test:media'] = script
    pkg.scripts['test:core'] = 'node custom-core.mjs'
    await writeFile(path, JSON.stringify(pkg))
  }
  return target
}

async function snapshot(target) {
  const hash = createHash('sha256')
  const entries = await readdir(target, { recursive: true, withFileTypes: true })
  const files = entries.map(entry => [join(entry.parentPath, entry.name), entry.isFile()]).sort()
  for (const [path, isFile] of files) {
    hash.update(path)
    if (isFile) hash.update(await readFile(path))
  }
  return hash.digest('hex')
}

test('all default test commands and media modules work with type stripping alone', async () => {
  const template = join(root, 'template')
  const pkg = JSON.parse(await readFile(join(template, manifest)))
  const checks = JSON.parse(configureProjectChecks('{}', { media: true, marketing: true, sandbox: true }))
  const removedFlag = '--experimental-' + 'transform-types'
  for (const scripts of [pkg.scripts, checks.scripts]) {
    for (const [name, command] of Object.entries(scripts)) {
      if (name.startsWith('test')) assert.ok(!command.includes(removedFlag), name)
    }
  }
  assert.equal(pkg.scripts['test:media'], checks.scripts['test:media'])
  for (const file of ['runtime-hardening.test.mjs', 'project-checks.mjs']) {
    assert.ok(!(await readFile(join(root, 'scripts', file), 'utf8')).includes(removedFlag), file)
  }
  for (const file of await readdir(join(template, 'src/media'), { recursive: true })) {
    if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue
    const source = await readFile(join(template, 'src/media', file), 'utf8')
    assert.doesNotThrow(() => stripTypeScriptTypes(source, { mode: 'strip' }), file)
  }
})

for (const feature of ['media', 'marketing', 'sandbox', 'commerce', 'credit-packs']) {
  test('restoring test:media via --add ' + feature + ' migrates only stock files, once', async t => {
    const target = await legacy(t, { media: feature !== 'media' })
    const renderer = join(target, 'src/media/renderer.ts')
    const custom = await readFile(renderer, 'utf8') + '\n// constructor(private state: RendererState)\n'
    await writeFile(renderer, custom)
    const args = ['--add', feature]
    const before = await snapshot(target)
    const plan = create(target, ...args, '--plan')
    assert.equal(await snapshot(target), before)
    for (const path of legacyFiles) assert.ok(plan.upgrades.includes(path), path)
    assert.equal(create(target, ...args).written, plan.wouldWrite)
    assert.equal(await readFile(renderer, 'utf8'), custom)
    const { scripts } = JSON.parse(await readFile(join(target, manifest)))
    assert.equal(scripts['test:core'], 'node custom-core.mjs')
    assert.match(scripts['test:media'], /^node --import /)
    for (const path of legacyFiles) stripTypeScriptTypes(await readFile(join(target, path), 'utf8'), { mode: 'strip' })
    assert.equal(create(target, ...args).written, 0)
  })
}

test('restore both tests for a missing manifest even when adding a non-media feature to core', async t => {
  const target = await legacy(t, { media: false, missingManifest: true })
  const args = ['--add', 'a7s']
  assert.deepEqual(create(target, ...args, '--plan').upgrades, legacyFiles)
  create(target, ...args)
  const { scripts } = JSON.parse(await readFile(join(target, manifest)))
  for (const name of ['test:core', 'test:media']) assert.match(scripts[name], /^node --import /)
  assert.equal(create(target, ...args).written, 0)
})

test('existing test commands retain ownership of the old media sources', async t => {
  const script = 'node custom-media.mjs'
  const target = await legacy(t, { script })
  const service = join(target, 'src/media/service.ts')
  const customized = await readFile(service, 'utf8') + '\n// custom\n'
  await writeFile(service, customized)
  create(target, '--add', 'marketing')
  assert.equal(JSON.parse(await readFile(join(target, manifest))).scripts['test:media'], script)
  assert.equal(await readFile(service, 'utf8'), customized)
  for (const path of legacyFiles.filter(path => !path.endsWith('service.ts'))) {
    assert.deepEqual(await readFile(join(target, path)), await readFile(join(root, 'scripts/fixtures/legacy-v103-media', path)))
  }
})

for (const missingManifest of [false, true]) {
  test('custom syntax blocks plan and execution before any write with missing ' + (missingManifest ? manifest : 'test:media'), async t => {
    const target = await legacy(t, { missingManifest, media: !missingManifest })
    const bad = ['src/media/service.ts', 'src/media/ai/registry.ts']
    for (const path of bad) {
      const file = join(target, path)
      await writeFile(file, await readFile(file, 'utf8') + '\nexport enum Custom { One }\n')
    }
    const before = await snapshot(target)
    for (const flags of [['--plan'], []]) {
      const result = run(target, '--add', 'credit-packs', ...flags)
      assert.equal(result.status, 1)
      const message = flags.length ? result.stdout : result.stderr
      for (const path of bad) assert.ok(message.includes(path), message)
      assert.match(message, /explicit fields and assignments/)
      assert.equal(await snapshot(target), before)
    }
  })
}
