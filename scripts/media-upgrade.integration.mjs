// Run with node --test scripts/media-upgrade.integration.mjs in a full checkout
// with the public release tags. Exercise each release's own generator and tests.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const tags = [
  ...Array.from({ length: 11 }, (_, i) => 'v1.0.' + (i + 2)),
  ...Array.from({ length: 5 }, (_, i) => 'v1.1.' + i),
  'v1.2.0',
]

function node(cwd, args, env = process.env) {
  return execFileSync(process.execPath, args, { cwd, encoding: 'utf8', env, stdio: 'pipe' })
}

function outside(text) {
  const start = text.indexOf('export class Media')
  const constructor = text.indexOf('  constructor(', start)
  const end = text.indexOf('}', text.indexOf('{', constructor))
  assert.ok(start >= 0 && constructor > start && end > constructor)
  return text.slice(0, start) + text.slice(end + 1)
}

for (const tag of tags) {
  test(tag + ' retains its own media runtime when restoring missing test commands', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'media-release-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const archive = join(dir, 'source.tar')
    const source = join(dir, 'source')
    const project = join(dir, 'core')
    const recovery = join(dir, 'recovery')
    await mkdir(source)
    execFileSync('git', ['archive', '--output', archive, 'refs/tags/' + tag, 'package.json', 'scripts', 'template', 'modules'], { cwd: root })
    execFileSync('tar', ['-xf', archive, '-C', source])
    node(source, ['scripts/create.mjs', '--target', project])
    const pkg = JSON.parse(await readFile(join(project, 'package.json')))
    // v1.0.2 predates the generated manifest version field.
    assert.equal(pkg.version, tag === 'v1.0.2' ? undefined : tag.slice(1))

    // Pre-1.2 bases require an independent UI upgrade. Supply the current build
    // dependencies and tooling but retain the original scripts, sources and tests.
    const current = JSON.parse(await readFile(join(root, 'template/package.json')))
    for (const file of ['vite.config.ts', 'pnpm-lock.yaml']) {
      await copyFile(join(root, 'template', file), join(project, file))
    }
    pkg.dependencies = current.dependencies
    pkg.devDependencies = current.devDependencies
    delete pkg.scripts['test:media']
    await writeFile(join(project, 'package.json'), JSON.stringify(pkg))
    await cp(project, recovery, { recursive: true })
    await rm(join(recovery, 'package.json'))

    const env = { ...process.env, STARTER_COMMERCE_FIXTURE: join(source, 'modules/commerce') }
    delete env.NODE_TEST_CONTEXT
    for (const [target, feature] of [[project, 'media'], [recovery, 'a7s']]) {
      const add = (...flags) => JSON.parse(node(root, ['scripts/create.mjs', '--target', target, '--add', feature, ...flags]))
      const plan = add('--plan')
      const paths = ['contracts', 'renderer', 'service', 'store'].map(name => 'src/media/' + name + '.ts')
      const expected = tag === 'v1.2.0' ? paths.slice(0, 3) : paths
      assert.deepEqual(plan.upgrades.filter(path => path.startsWith('src/media/')).sort(), expected)
      assert.equal(add().written, plan.wouldWrite)
      assert.equal(add().written, 0)
      for (const path of paths) {
        const original = await readFile(join(source, 'template', path), 'utf8')
        const actual = await readFile(join(target, path), 'utf8')
        // Only field declarations and constructors may change.
        assert.equal(outside(actual), outside(original), path)
      }
      if (target === project) {
        assert.equal(JSON.parse(await readFile(join(target, 'package.json'))).scripts['test:core'], pkg.scripts['test:core'])
      } else {
        node(target, ['--run', 'test:core'], env)
      }
      node(target, ['--run', 'test:media'], env)
    }
  })
}
