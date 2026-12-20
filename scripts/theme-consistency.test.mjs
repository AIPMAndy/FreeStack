import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

test('freestack theme is defined in theme.ts with correct labels', async () => {
  const themeSrc = await readFile(join(root, 'template/src/theme.ts'), 'utf8')

  assert.ok(/id:\s*['"]freestack['"]/.test(themeSrc), 'theme.ts should define freestack id')
  assert.ok(/label:\s*['"]FreeStack Jade['"]/.test(themeSrc), 'theme.ts should have label "FreeStack Jade"')
  assert.ok(/labelZh:\s*['"]FreeStack 墨青['"]/.test(themeSrc), 'theme.ts should have labelZh "FreeStack 墨青"')
  assert.ok(/featured:\s*true/.test(themeSrc), 'freestack theme should be featured')
})

test('site.config.json defaults to freestack theme', async () => {
  const siteConfig = JSON.parse(await readFile(join(root, 'template/site.config.json'), 'utf8'))

  assert.equal(siteConfig.theme?.preset, 'freestack', 'site.config.json should default to freestack theme')
  assert.ok(['system', 'light', 'dark'].includes(siteConfig.theme?.mode), 'theme.mode should be valid')
})

test('freestack CLI checks theme consistency in doctor', async () => {
  const cliSrc = await readFile(join(root, 'scripts/freestack.mjs'), 'utf8')

  assert.ok(cliSrc.includes("check('theme'"), 'doctor should check theme preset')
  assert.ok(cliSrc.includes("check('theme:def'"), 'doctor should check theme definition')
  assert.ok(cliSrc.includes('FreeStack Jade'), 'doctor should verify FreeStack Jade label')
})

test('README documents freestack theme and v1.5.0', async () => {
  const readme = await readFile(join(root, 'README.md'), 'utf8')

  assert.ok(readme.includes('FreeStack Jade') || readme.includes('freestack'), 'README should mention freestack theme')
  assert.ok(readme.includes('v1.5.0'), 'README should reference v1.5.0')
  assert.ok(readme.includes('https://github.com/AIPMAndy/FreeStack'), 'README should have repo URL')
})

test('Chinese README documents theme and version', async () => {
  const readmeZh = await readFile(join(root, 'README.zh-CN.md'), 'utf8')

  assert.ok(readmeZh.includes('墨青') || readmeZh.includes('freestack'), 'README.zh-CN should mention 墨青 theme')
  assert.ok(readmeZh.includes('v1.5.0'), 'README.zh-CN should reference v1.5.0')
  assert.ok(readmeZh.includes('https://github.com/AIPMAndy/FreeStack'), 'README.zh-CN should have repo URL')
})
