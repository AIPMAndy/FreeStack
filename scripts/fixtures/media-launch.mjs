import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const launch = 'launch runs all configured stages and stores the actual private 15-second film and asset bundle'
const otherContracts = [
  'live film completion emits the growth marker only once and never includes the task ID',
  'owner launch traverses providers, queue, render binding and private downloads with synthetic or authorized archive',
  'AI provider layer decouples Text/Image/Video/TTS strategies via registry without changing MediaService orchestration',
  'renderer pool strictly caps total probe duration within 45s budget using fine-grained clock and real AbortSignal timeout (I11)',
]
export const template = fileURLToPath(new URL('../../template/', import.meta.url))
const reporter = new URL('./media-reporter.mjs', import.meta.url)

function create(target, ...args) {
  execFileSync(process.execPath, [fileURLToPath(new URL('../create.mjs', import.meta.url)), '--target', target, ...args])
}

export async function temporaryDirectory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'media-launch-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

export async function project(t, ...args) {
  const dir = await temporaryDirectory(t)
  create(dir, ...args)
  return dir
}

export function testStandaloneVideo(check) {
  test('adding video to image and media keeps the full Launch contract skipped', async t => {
    const dir = await project(t, '--modules', 'image,media')
    check(dir, 'skip')
    create(dir, '--add', 'video')
    check(dir, 'skip')
  })

  for (const modules of ['video,media', 'image,video,tts,media']) {
    test(modules + ' skips the full Launch film', async t => {
      check(await project(t, '--modules', modules), 'skip')
    })
  }
}

function runMedia(cwd, expected, filter = '') {
  // Use the project's package script for both the focused and full runs.
  const env = { ...process.env, NODE_OPTIONS: '--test-reporter=' + reporter.href + filter, PYTHONDONTWRITEBYTECODE: '1' }
  delete env.NODE_TEST_CONTEXT
  delete env.STARTER_COMMERCE_FIXTURE
  delete env.STARTER_OWNER_MEDIA_FIXTURE
  const result = spawnSync(process.execPath, ['--run', 'test:media'], { cwd, env, encoding: 'utf8' })
  if (result.error) throw result.error
  assert.equal(result.status, expected === 'fail' ? 1 : 0, result.stderr + result.stdout)
  return result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
}

function named(results, name, status) {
  const matches = results.filter(item => item.name === name)
  assert.deepEqual(matches.map(item => item.status), [status], name)
  return matches[0]
}

export function checkLaunch(cwd, expected, missing) {
  const results = runMedia(cwd, expected, ` --test-name-pattern="^${launch}$"`)
  const film = named(results, launch, expected)
  assert.ok(!results.some(item => otherContracts.includes(item.name)), 'Expected only the Launch contract')
  if (expected === 'fail') {
    assert.deepEqual(results.filter(item => item.status === 'fail').map(item => item.name), [launch])
    assert.equal(film.error, 'Missing Launch fixture: ' + missing)
  }
}

export function checkMedia(cwd, expected) {
  const results = runMedia(cwd, expected)
  named(results, launch, expected)
  for (const name of otherContracts) named(results, name, 'pass')
}
