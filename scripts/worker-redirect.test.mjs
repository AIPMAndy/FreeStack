import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

// This function runs inside workerd, with all outbound requests routed to the fixture.
async function probe() {
  const base = 'http://127.0.0.1'
  const options = { redirect: 'error' }
  const request = new Request(base + '/ok', options)
  if (request.redirect !== 'error') throw new Error('Unexpected redirect mode')
  const response = await fetch(request)
  if (response.status !== 200 || await response.text() !== 'fixture') throw new Error('Normal request failed')
  try {
    await fetch(base + '/redirect', { ...options, method: 'POST', body: 'probe' })
  } catch (error) {
    if (error instanceof TypeError) return
    throw error
  }
  throw new Error('Expected fetch to reject the redirect')
}

test('generated Worker sends requests with redirect:error and rejects a 302 before following it', async t => {
  const app = await mkdtemp(join(tmpdir(), 'builder-redirect-'))
  t.after(() => rm(app, { recursive: true, force: true }))
  execFileSync(process.execPath, [join(import.meta.dirname, 'create.mjs'), '--target', app, '--name', 'redirect-test'])
  execFileSync('pnpm', ['install', '--frozen-lockfile'], { cwd: app })
  const config = pathToFileURL(join(app, 'cloudflare.config.ts'))
  const { compatibilityDate, compatibilityFlags } = (await import(config.href)).default.worker
  const cf = createRequire(createRequire(config).resolve('cf/package.json'))
  const workerd = createRequire(cf.resolve('miniflare'))('workerd')

  const requests = []
  const upstream = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push([req.method, req.url, body])
    if (req.url === '/redirect') res.writeHead(302, { Location: '/target' })
    res.end('fixture')
  })
  upstream.listen(0, '127.0.0.1')
  try {
    await once(upstream, 'listening')
    await writeFile(join(app, 'test.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "probe", worker = (
      compatibilityDate = ${JSON.stringify(compatibilityDate)},
      compatibilityFlags = ${JSON.stringify(compatibilityFlags ?? [])},
      modules = [(name = "probe.js", esModule = ${JSON.stringify('export default { test: ' + probe + ' }')})],
      globalOutbound = "local"
    )),
    (name = "local", external = (address = "127.0.0.1:${upstream.address().port}", http = ()))
  ]
);`)
    await promisify(execFile)(workerd.default, ['test', 'test.capnp'], {
      cwd: app, timeout: 30_000, killSignal: 'SIGKILL',
    })
    // A TypeError before sending the request must never count as a rejected redirect.
    assert.deepEqual(requests, [['GET', '/ok', ''], ['POST', '/redirect', 'probe']])
  } finally {
    t.diagnostic(JSON.stringify({ workerd: workerd.version, compatibilityDate, compatibilityFlags, requests }))
    const closed = new Promise(resolve => upstream.close(resolve))
    upstream.closeAllConnections()
    await closed
  }
})
