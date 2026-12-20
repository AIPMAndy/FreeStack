import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

test('all version references are synchronized to v1.5.0', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const templatePkg = JSON.parse(await readFile(join(root, 'template/package.json'), 'utf8'))
  const starterJson = JSON.parse(await readFile(join(root, 'template/starter.json'), 'utf8'))
  const starterMeta = await readFile(join(root, 'template/src/starter-meta.ts'), 'utf8')

  assert.equal(pkg.version, '1.5.0', 'root package.json should be v1.5.0')
  assert.equal(templatePkg.version, '1.5.0', 'template/package.json should be v1.5.0')
  assert.equal(starterJson.version, '1.5.0', 'template/starter.json should be v1.5.0')
  assert.ok(/version:\s*['"]1\.5\.0['"]/.test(starterMeta), 'starter-meta.ts should be v1.5.0')
})

test('generator identity is freestack everywhere', async () => {
  const starterJson = JSON.parse(await readFile(join(root, 'template/starter.json'), 'utf8'))
  const starterMeta = await readFile(join(root, 'template/src/starter-meta.ts'), 'utf8')

  assert.equal(starterJson.generator, 'freestack', 'starter.json should emit generator=freestack')
  assert.ok(/generator:\s*['"]freestack['"]/.test(starterMeta), 'starter-meta.ts should emit generator=freestack')
})

test('START.md references v1.5.0', async () => {
  const start = await readFile(join(root, 'START.md'), 'utf8')

  assert.ok(start.includes('`v1.5.0`'), 'START.md title should reference v1.5.0')
  assert.ok(start.includes('v1.5.0'), 'START.md should mention v1.5.0 in body')
})

test('template/AGENTS.md references v1.5.0', async () => {
  const agentsMd = await readFile(join(root, 'template/AGENTS.md'), 'utf8')

  assert.ok(agentsMd.includes('v1.5.0'), 'template/AGENTS.md should reference v1.5.0')
})

test('docs/FREESTACK.md references v1.5', async () => {
  const freestack = await readFile(join(root, 'docs/FREESTACK.md'), 'utf8')

  assert.ok(freestack.includes('v1.5') || freestack.includes('1.5'), 'FREESTACK.md should mention v1.5')
})

test('docs/FREESTACK.zh-CN.md references v1.5', async () => {
  const freestackZh = await readFile(join(root, 'docs/FREESTACK.zh-CN.md'), 'utf8')

  assert.ok(freestackZh.includes('v1.5') || freestackZh.includes('1.5'), 'FREESTACK.zh-CN.md should mention v1.5')
})

test('Node.js requirement is >=24.0.0 everywhere', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const templatePkg = JSON.parse(await readFile(join(root, 'template/package.json'), 'utf8'))

  assert.equal(pkg.engines?.node, '>=24.0.0', 'root engines.node should be >=24.0.0')
  assert.equal(templatePkg.engines?.node, '>=24.0.0', 'template engines.node should be >=24.0.0')
})

test('packageManager is pnpm@10.34.5 everywhere', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const templatePkg = JSON.parse(await readFile(join(root, 'template/package.json'), 'utf8'))

  assert.equal(pkg.packageManager, 'pnpm@10.34.5', 'root packageManager should be pnpm@10.34.5')
  assert.equal(templatePkg.packageManager, 'pnpm@10.34.5', 'template packageManager should be pnpm@10.34.5')
})
