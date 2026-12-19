import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { previewPort, startPreview } from '../modules/marketing/tests/marketing/preview.mjs'

async function fixture(t, source) {
  const root = await mkdtemp(join(tmpdir(), 'marketing test 中文-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const vite = join(root, 'node_modules/vite')
  await mkdir(vite, { recursive: true })
  await writeFile(join(vite, 'package.json'), JSON.stringify({
    exports: { './package.json': './package.json' }, bin: { vite: 'actual entry.cjs' },
  }))
  await writeFile(join(vite, 'actual entry.cjs'), source)
  return root
}

async function assertReleased(port) {
  await new Promise((accept, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(port, '127.0.0.1', () => probe.close(accept))
  })
}

const serve = String.raw`
const http = require('node:http')
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
if (!process.argv.includes('--strictPort')) process.exit(11)
`

test('project Vite bin metadata works without a shell shim, and shutdown releases the port', async t => {
  const root = await fixture(t, serve + "http.createServer((_, res) => res.end('ok')).listen(port, '127.0.0.1')")
  const port = await previewPort()
  const server = await startPreview(root, port, 5000)
  try { assert.equal(server.url, 'http://127.0.0.1:' + port) }
  finally { await server.close() }
  await assertReleased(port)
})

test('missing Vite package and early CLI exit fail without waiting for the startup timeout', async t => {
  const root = await fixture(t, 'process.exit(13)')
  const port = await previewPort()
  await assert.rejects(startPreview(root, port), /exited early \(13\)/)
  await rm(join(root, 'node_modules'), { recursive: true })
  await assert.rejects(startPreview(root, port), /vite\/package.json/)
  await assertReleased(port)
})

test('a hung readiness request times out and the process and port are released', async t => {
  const root = await fixture(t, serve + "http.createServer(() => {}).listen(port, '127.0.0.1')")
  const port = await previewPort()
  await assert.rejects(startPreview(root, port, 1000), /startup timed out/)
  await assertReleased(port)
})

test('missing bundle explicitly skips SSR locally and fails in acceptance mode', async t => {
  const root = await mkdtemp(join(tmpdir(), 'marketing unbuilt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./create.mjs', import.meta.url)),
    '--target', root, '--modules', 'marketing'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  for (const required of ['false', 'true']) {
    const env = { ...process.env, STARTER_REQUIRE_MARKETING_SSR: required }
    delete env.NODE_TEST_CONTEXT
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'tests/marketing/ssr-contracts.mjs'], {
      cwd: root, encoding: 'utf8', env,
    })
    assert.equal(run.status, required === 'true' ? 1 : 0, run.stderr)
    assert.match(run.stdout, required === 'true' ? /not ok .*built SSR/ : /# SKIP Missing Worker bundle/)
  }
})
