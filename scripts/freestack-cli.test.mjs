import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const cli = join(root, 'scripts', 'freestack.mjs')

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
}

test('freestack CLI prints help, version, and machine-readable info', async () => {
  const help = run(['--help'])
  assert.equal(help.status, 0)
  for (const command of ['create', 'upgrade', 'doctor', 'info', 'version']) {
    assert.ok(help.stdout.includes(command), command)
  }

  const version = run(['version'])
  assert.equal(version.status, 0)
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(version.stdout.trim(), pkg.version)

  const info = run(['info', '--json'])
  assert.equal(info.status, 0)
  const payload = JSON.parse(info.stdout)
  assert.equal(payload.name, 'FreeStack')
  assert.equal(payload.version, pkg.version)
  assert.equal(payload.generator, 'freestack')
  assert.equal(payload.templateVersion, pkg.version)
})

test('freestack doctor validates the checkout and reports JSON checks', () => {
  const result = run(['doctor', '--json'])
  const report = JSON.parse(result.stdout)
  assert.equal(Array.isArray(report.checks), true)
  assert.ok(report.checks.some(item => item.id === 'version' && item.ok))
  assert.ok(report.checks.some(item => item.id === 'generator' && item.ok))
  assert.ok(report.checks.some(item => item.id === 'theme' && item.ok))
  assert.equal(result.status, report.ok ? 0 : 1)
  assert.equal(report.ok, true)

  const human = run(['doctor'])
  assert.equal(human.status, 0)
  assert.ok(human.stdout.includes('FreeStack checkout is healthy.'))
})

test('freestack CLI rejects unknown commands and forwards create --help', () => {
  const unknown = run(['nope'])
  assert.notEqual(unknown.status, 0)
  assert.ok(unknown.stderr.includes('Unknown command: nope'))

  const createHelp = run(['create', '--help'])
  assert.equal(createHelp.status, 0)
  assert.ok(createHelp.stdout.includes('pnpm create:starter'))
})