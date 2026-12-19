import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const runner = join(import.meta.dirname, '../template/scripts/test.mjs')
const posixOnly = { skip: process.platform === 'win32' && 'The native stand-in is a POSIX shell script' }

// A core-only project runs build, typecheck and test:e2e. The stand-in pnpm records each call
// in calls.log and fails with exit code 3 on the script named in FAIL_SCRIPT.
async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'builder test-runner-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'scripts'))
  await copyFile(runner, join(dir, 'scripts/test.mjs'))
  return dir
}

function check(dir, pnpm, env = {}) {
  return spawnSync(process.execPath, ['scripts/test.mjs'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, FAIL_SCRIPT: '', ...env, npm_execpath: pnpm },
  })
}

async function calls(dir) {
  return (await readFile(join(dir, 'calls.log'), 'utf8')).trim().split('\n')
}

async function nativePnpm(dir) {
  const pnpm = join(dir, 'pnpm')
  await writeFile(pnpm, '#!/bin/sh\necho "$*" >> calls.log\n[ "$2" = "$FAIL_SCRIPT" ] && exit 3\nexit 0\n')
  await chmod(pnpm, 0o755)
  return pnpm
}

test('pnpm test runs a JavaScript pnpm entry through Node', async t => {
  const dir = await project(t)
  const pnpm = join(dir, 'pnpm.cjs')
  await writeFile(pnpm, [
    "const { appendFileSync } = require('node:fs')",
    "appendFileSync('calls.log', process.argv.slice(2).join(' ') + '\\n')",
    "if (process.argv[3] === process.env.FAIL_SCRIPT) process.exit(3)",
  ].join('\n') + '\n')
  const result = check(dir, pnpm)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(await calls(dir), ['run build', 'run typecheck', 'run test:e2e'])
})

test('pnpm test runs the standalone pnpm executable directly', posixOnly, async t => {
  const dir = await project(t)
  const result = check(dir, await nativePnpm(dir))
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(await calls(dir), ['run build', 'run typecheck', 'run test:e2e'])
})

test('pnpm test stops with the exit code of a failing step from the standalone pnpm', posixOnly, async t => {
  const dir = await project(t)
  const result = check(dir, await nativePnpm(dir), { FAIL_SCRIPT: 'typecheck' })
  assert.equal(result.status, 3, result.stderr)
  assert.deepEqual(await calls(dir), ['run build', 'run typecheck'])
})
