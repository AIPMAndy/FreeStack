import { cp, rename } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { checkLaunch, project, template, temporaryDirectory, testStandaloneVideo } from './fixtures/media-launch.mjs'

testStandaloneVideo(checkLaunch)

for (const modules of ['launch-assistant', 'video']) {
  test(modules + ' skips the full Launch film', async t => {
    checkLaunch(await project(t, '--modules', modules), 'skip')
  })
}

async function without(dir, path, check) {
  const file = join(dir, path)
  await rename(file, file + '.missing')
  try {
    check()
  } finally {
    await rename(file + '.missing', file)
  }
}

test('neither installed marker alone enables the film even with all inputs present', async t => {
  const dir = await project(t, '--preset', 'launch-assistant')
  for (const feature of ['media', 'launch-assistant']) {
    const marker = 'src/features/installed/' + feature + '.ts'
    await t.test('without ' + marker, () => without(dir, marker, () => checkLaunch(dir, 'skip')))
  }
})

async function checkMissingInputs(t, dir) {
  for (const path of [
    'public/sample/launch-film.mp4',
    'public/sample/poster.jpg',
    'public/sample/voiceover.mp3',
    'media/render.py',
    'media/migrations/0001_media_jobs.sql',
  ]) {
    await t.test('without ' + path, () => without(dir, path, () => checkLaunch(dir, 'fail', path)))
  }
}

test('the Launch preset reports each missing input before rendering', async t => {
  await checkMissingInputs(t, await project(t, '--preset', 'launch-assistant'))
})

test('the source template reports each missing input without installed markers', async t => {
  // Copy only the package script and its inputs. Never rename files in the checkout.
  const dir = await temporaryDirectory(t)
  for (const path of ['package.json', 'starter.json', 'src', 'scripts', 'tests/media', 'media', 'migrations', 'public/sample']) {
    await cp(join(template, path), join(dir, path), { recursive: true })
  }
  await checkMissingInputs(t, dir)
})
