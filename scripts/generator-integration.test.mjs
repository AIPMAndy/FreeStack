import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const node = process.execPath

test('freestack create generates valid project with correct metadata', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'freestack-gen-test-'))
  const targetDir = join(tmpDir, 'test-project')

  try {
    // Generate without plan check (plan is informational)
    execFileSync(
      node,
      [join(root, 'scripts/create.mjs'), '--target', targetDir, '--modules', 'image'],
      { stdio: 'pipe', cwd: root },
    )

    // Verify project was created
    assert.ok(existsSync(join(targetDir, 'package.json')), 'package.json should exist')
    assert.ok(existsSync(join(targetDir, 'starter.json')), 'starter.json should exist')

    // Verify starter.json
    const starterJson = JSON.parse(await readFile(join(targetDir, 'starter.json'), 'utf8'))
    assert.equal(starterJson.generator, 'freestack', 'generator should be freestack')
    assert.equal(starterJson.version, '1.5.0', 'version should be 1.5.0')

    // Verify site.config.json has freestack theme
    const siteConfig = JSON.parse(await readFile(join(targetDir, 'site.config.json'), 'utf8'))
    assert.equal(siteConfig.theme?.preset, 'freestack', 'default theme should be freestack')

    // Verify starter-meta.ts
    const starterMeta = await readFile(join(targetDir, 'src/starter-meta.ts'), 'utf8')
    assert.ok(/["']generator["']:\s*["']freestack["']/.test(starterMeta), 'starter-meta.ts should emit generator=freestack')
    assert.ok(/["']version["']:\s*["']1\.5\.0["']/.test(starterMeta), 'starter-meta.ts should have version 1.5.0')

    // Verify AGENTS.md shipped
    const agentsMd = await readFile(join(targetDir, 'AGENTS.md'), 'utf8')
    assert.ok(agentsMd.includes('FreeStack'), 'AGENTS.md should mention FreeStack')

    // Verify package.json
    const pkgJson = JSON.parse(await readFile(join(targetDir, 'package.json'), 'utf8'))
    assert.equal(pkgJson.packageManager, 'pnpm@10.34.5', 'packageManager should be pnpm@10.34.5')

  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('generated project has correct engine requirements', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'freestack-engine-test-'))
  const targetDir = join(tmpDir, 'engine-project')

  try {
    execFileSync(
      node,
      [join(root, 'scripts/create.mjs'), '--target', targetDir, '--modules', 'image'],
      { stdio: 'pipe', cwd: root },
    )

    const pkgJson = JSON.parse(await readFile(join(targetDir, 'package.json'), 'utf8'))
    assert.equal(pkgJson.engines?.node, '>=24.0.0', 'engines.node should be >=24.0.0')

  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})
