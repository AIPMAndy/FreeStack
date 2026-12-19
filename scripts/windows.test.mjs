import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const create = fileURLToPath(new URL('./create.mjs', import.meta.url))
const seven = 'image,tts,media,marketing,commerce,agent-api,a7s'

// Exercise the real CLI on native Windows. Elsewhere give only create.mjs
// Windows-style relative joins, keeping absolute paths usable for disk I/O.
const pathAdapter = 'data:text/javascript,' + encodeURIComponent(
  'export * from "node:path"; import { isAbsolute, join as native, win32 } from "node:path";' +
  'export const join = (first, ...rest) => isAbsolute(first) ? native(first, ...rest.map(part => ' +
  'part.replaceAll(String.fromCharCode(92), "/"))) : win32.join(first, ...rest);')
const preload = 'data:text/javascript,' + encodeURIComponent(
  'import { registerHooks } from "node:module"; registerHooks({resolve(id, ctx, next) {' +
  'if (id === "node:path" && ctx.parentURL?.endsWith("/scripts/create.mjs")) return {shortCircuit:true, url:' +
  JSON.stringify(pathAdapter) + '}; return next(id,ctx) }})')

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'builder 中文 test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const target = join(dir, 'new project')
  function run(...args) {
    return spawnSync(process.execPath, [
      ...(process.platform === 'win32' ? [] : ['--import', preload]),
      create, '--target', target, ...args,
    ], { encoding: 'utf8' })
  }
  function generate(...args) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { target, run, generate }
}

test('seven modules plan, generate and add from a path with spaces and Chinese characters', async t => {
  const { generate, target } = await fixture(t)
  const plan = generate('--modules', seven, '--name', 'demo-local', '--plan')
  await assert.rejects(readdir(target), { code: 'ENOENT' })
  const created = generate('--modules', seven, '--name', 'demo-local')
  assert.equal(created.written, plan.wouldWrite)
  assert.equal(created.kept, 0)
  assert.equal(created.commerce.homeNavigation, true)
  assert.deepEqual((await readdir(join(target, 'public/sample'))).sort(),
    ['MEDIA-LICENSE.txt', 'captions.vtt', 'launch-copy.txt', 'poster.jpg', 'voiceover.mp3'])
  assert.deepEqual((await readdir(join(target, 'src/features/installed'))).sort(),
    ['a7s.ts', 'agent-api.ts', 'image.ts', 'marketing.ts', 'media.ts', 'tts.ts'])
  const starter = JSON.parse(await readFile(join(target, 'starter.json')))
  assert.equal(starter.name, 'demo-local')
  assert.equal(await readFile(join(target, 'src/starter-meta.ts'), 'utf8'),
    'export const starter = ' + JSON.stringify(starter, null, 2) + '\n')
  for (const file of ['media/Dockerfile', 'media/render.py', 'media/route.tsx.template', 'tests/media/render_test.py']) {
    await assert.rejects(readFile(join(target, file)), { code: 'ENOENT' })
  }
  assert.equal(generate('--add', seven).written, 0)
})

test('launch-assistant plan and creation include the launch kit and renderer', async t => {
  const { generate, target } = await fixture(t)
  const args = ['--preset', 'launch-assistant']
  const plan = generate(...args, '--plan')
  assert.equal(generate(...args).written, plan.wouldWrite)
  assert.equal((await readFile(join(target, 'public/sample/launch-kit.zip'))).subarray(0, 2).toString(), 'PK')
  assert.ok((await readFile(join(target, 'media/render.py'))).length)
})

test('empty selection excludes all samples and adding modules preserves a custom home and missing checks', async t => {
  const { generate, target } = await fixture(t)
  generate()
  await assert.rejects(readdir(join(target, 'public/sample')), { code: 'ENOENT' })
  const home = join(target, 'src/routes/index.tsx')
  await writeFile(home, 'custom')
  const checks = ['appearance', 'handoff', 'entry-links'].map(name => join(target, 'tests', name + '.spec.ts'))
  for (const file of checks) await rm(file)
  generate('--add', 'image')
  for (const file of checks) await assert.rejects(readFile(file), { code: 'ENOENT' })
  assert.equal(await readFile(home, 'utf8'), 'custom')
  assert.equal(generate('--add', 'image').written, 0)
})

test('a customized legacy base conflict is visible in the plan and blocks installation', async t => {
  const { target, run } = await fixture(t)
  await cp(new URL('./fixtures/legacy-base-v1', import.meta.url), target, { recursive: true })
  const analytics = join(target, 'src/analytics.ts')
  await writeFile(analytics, '// customized\n')
  const name = JSON.parse(await readFile(join(target, 'starter.json'))).name
  const args = ['--name', name, '--add', 'marketing']
  const plan = run(...args, '--plan')
  assert.equal(plan.status, 1)
  assert.ok(JSON.parse(plan.stdout).conflicts.some(item => item.path === 'src/analytics.ts'))
  assert.match(run(...args).stderr, /Incompatible customized base/)
  await assert.rejects(readFile(join(target, 'src/routes/landing.tsx')), { code: 'ENOENT' })
  assert.equal(await readFile(analytics, 'utf8'), '// customized\n')
})

test('Biome lock includes package metadata, optional edges and snapshots for every published target', async () => {
  const lock = (await readFile(new URL('../template/pnpm-lock.yaml', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')
  const [packages, snapshots] = lock.split('\nsnapshots:\n')
  const { devDependencies } = JSON.parse(await readFile(new URL('../template/package.json', import.meta.url)))
  const version = devDependencies['@biomejs/biome']
  const biome = snapshots.split("  '@biomejs/biome@" + version + "':\n    optionalDependencies:\n")[1].split('\n\n')[0]
  for (const platform of ['win32-x64', 'win32-arm64', 'android-arm64', 'android-x64', 'darwin-x64',
    'darwin-arm64', 'linux-x64', 'linux-arm64', 'linux-x64-musl', 'linux-arm64-musl']) {
    const name = '@biomejs/cli-' + platform
    const header = "  '" + name + '@' + version + "':\n"
    const block = packages.split(header)[1]?.split('\n\n')[0]
    const [os, cpu] = platform.split('-')
    assert.ok(block?.includes('resolution: {integrity: sha512-') && block.includes('cpu: [' + cpu + ']') &&
      block.includes('os: [' + os + ']'), name)
    assert.ok(biome.split('\n').includes("      '" + name + "': " + version), name)
    assert.ok(snapshots.includes(header + '    optional: true\n'), name)
  }
})

test('cf-bin.mjs resolves cf CLI via fileURLToPath without bare pnpm spawns or .pathname bugs', async t => {
  const { resolveCfBin } = await import('../template/scripts/cf-bin.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'cf bin 中文 test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const projectDir = join(dir, 'app space')
  const cfPkgDir = join(projectDir, 'node_modules', 'cf', 'bin')
  await import('node:fs/promises').then(async fs => {
    await fs.mkdir(cfPkgDir, { recursive: true })
    await fs.writeFile(join(projectDir, 'package.json'), JSON.stringify({ name: 'win-test', private: true }))
    await fs.writeFile(join(projectDir, 'node_modules', 'cf', 'package.json'), JSON.stringify({ name: 'cf', version: '1.0.0', bin: { cf: 'bin/cf.js' } }))
    await fs.writeFile(join(cfPkgDir, 'cf.js'), 'console.log("ok")\n')
  })

  const resolved = resolveCfBin(projectDir)
  assert.equal(resolved.cli, join(cfPkgDir, 'cf.js'))
  assert.equal(resolved.version, '1.0.0')

  for (const rel of [
    '../template/scripts/bundle-budget.mjs',
    '../template/scripts/cloudflare.mjs',
    '../modules/commerce/commerce/local.mjs',
  ]) {
    const src = await readFile(new URL(rel, import.meta.url), 'utf8')
    assert.ok(!src.includes("spawnSync('pnpm'"), `${rel} must not invoke bare pnpm binary on Windows`)
    assert.ok(!src.includes("spawn('pnpm'"), `${rel} must not invoke bare pnpm binary on Windows`)
    assert.ok(!src.includes('import.meta.url).pathname'), `${rel} must use fileURLToPath instead of URL.pathname`)
  }
})
