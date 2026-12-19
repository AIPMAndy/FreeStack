import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { assetHeaders } from '../template/scripts/asset-headers.ts'

function generate(files, { name = 'client', publicDir = '' } = {}) {
  const emitted = []
  const bundle = Object.fromEntries(files.map(([fileName, immutable = true]) => [fileName, { fileName, immutable }]))
  assetHeaders.generateBundle.call({
    environment: { name, config: { publicDir } },
    emitFile: file => emitted.push(file),
  }, {}, bundle)
  return emitted
}

/**
 * Parses Cloudflare Workers Static Assets `_headers` format into exact-path header rules.
 */
function parseWorkersHeaders(source) {
  const rules = new Map()
  let currentPath = null
  for (const rawLine of source.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue
    if (!/^\s/.test(rawLine)) {
      currentPath = rawLine.trim()
      if (!rules.has(currentPath)) rules.set(currentPath, new Headers())
      continue
    }
    if (!currentPath) continue
    const idx = rawLine.indexOf(':')
    if (idx === -1) continue
    rules.get(currentPath).append(rawLine.slice(0, idx).trim(), rawLine.slice(idx + 1).trim())
  }
  return rules
}

/**
 * Simulates Cloudflare Workers Static Assets serving emitted client files + `_headers` rules,
 * delegating misses (or `runWorkerFirst` paths) directly to the real compiled `template/src/server.ts`.
 */
function createStaticAssetsBinding({ files, headersSource }) {
  const rules = parseWorkersHeaders(headersSource)
  const assetSet = new Set(files.map(file => '/' + file.replace(/^\/+/, '')))
  return {
    has(pathname) {
      return assetSet.has(pathname)
    },
    async fetch(request) {
      const url = new URL(request.url)
      if (!assetSet.has(url.pathname)) {
        return new Response('Not Found', { status: 404 })
      }
      const headers = new Headers({ 'Content-Type': 'application/octet-stream' })
      const matched = rules.get(url.pathname)
      if (matched) {
        for (const [key, value] of matched.entries()) headers.set(key, value)
      }
      return new Response(request.method === 'HEAD' ? null : 'asset-body', { status: 200, headers })
    },
  }
}

async function loadRealServerWorker() {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@tanstack/react-start/server-entry') {
        return { format: 'module', shortCircuit: true, url: 'data:text/javascript,export default { fetch: async () => new Response("ssr-html", { status: 200, headers: { "Content-Type": "text/html", "Set-Cookie": "ssr=1" } }) }' }
      }
      if (specifier.endsWith('?raw')) {
        const resolved = next(specifier.slice(0, -4), context)
        return { ...resolved, url: resolved.url + '?raw' }
      }
      if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
        const base = new URL(specifier, context.parentURL)
        for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
          const candidate = new URL(base.href + ext)
          try {
            if (statSync(fileURLToPath(candidate)).isFile()) {
              return { shortCircuit: true, url: candidate.href }
            }
          } catch {
            // Try next extension.
          }
        }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (url.endsWith('?raw')) {
        return {
          format: 'module',
          shortCircuit: true,
          source: 'export default ' + JSON.stringify(readFileSync(new URL(url.slice(0, -4)), 'utf8')),
        }
      }
      if (url.endsWith('/features/index.ts')) {
        return { format: 'module', shortCircuit: true, source: 'export const installed = () => true' }
      }
      if (url.startsWith('file:') && (new URL(url).pathname.endsWith('/src/server.ts') || new URL(url).pathname.endsWith('/src/kernel/module-registry.ts'))) {
        return {
          format: 'module-typescript',
          shortCircuit: true,
          source: readFileSync(new URL(url), 'utf8')
            .replaceAll('import.meta.env.DEV', 'false')
            .replace(/import\.meta\.glob\([^)]*\)/g, '{}'),
        }
      }
      return next(url, context)
    },
  })

  try {
    const mod = await import(`../template/src/server.ts?asset-blackbox=${Date.now()}`)
    return mod.default
  } finally {
    hooks.deregister()
  }
}

test('only fingerprinted client code, styles and fonts get exact immutable rules', () => {
  const files = [
    'assets/MarketingLayout-C-RrMxEi.css',
    'assets/blog._slug-CUWHZDHa.js',
    'assets/font-latin-eXO_dkmS.woff2',
  ]
  const result = generate([
    ...files.map(name => [name]),
    ['assets/static-20240101.js', false],
    ['assets/fixed.css'],
    ['assets/style-12345678.css.map'],
    ['assets/index-12345678.html'],
    ['assets/*-12345678.js'],
    ['sample/test-12345678.js'],
  ])
  assert.deepEqual(result, [{
    type: 'asset',
    fileName: '_headers',
    source: files.map(name => '/' + name + '\n  Cache-Control: public, max-age=31536000, immutable\n').join(''),
  }])
})

test('skip SSR, empty bundles and existing header policies', t => {
  const files = [['assets/entry-CbCiYF4x.js']]
  assert.deepEqual(generate(files, { name: 'ssr' }), [])
  assert.deepEqual(generate([]), [])
  assert.deepEqual(generate([...files, ['_headers', false]]), [])
  const publicDir = mkdtempSync(join(tmpdir(), 'starter-headers-'))
  t.after(() => rmSync(publicDir, { recursive: true, force: true }))
  writeFileSync(join(publicDir, '_headers'), '/assets/*\n  Cache-Control: no-store\n')
  assert.deepEqual(generate(files, { publicDir }), [])
})

test('fonts never evict fingerprinted JS/CSS route chunks when bundle approaches 100 rules', () => {
  const scripts = Array.from({ length: 105 }, (_, i) => ['assets/chunk-' + String(i).padStart(8, '0') + '.js'])
  const fonts = Array.from({ length: 10 }, (_, i) => ['assets/geist-latin-' + String(i).padStart(8, '0') + '.woff2'])
  const [{ source }] = generate([...fonts, ...scripts])
  const rules = source.match(/^\/assets\//gm) ?? []
  assert.equal(rules.length, 100)
  assert.equal((source.match(/\.woff2/g) ?? []).length, 0)
})

test('stay within the Workers rule limit independently of bundle order', () => {
  const files = Array.from({ length: 105 }, (_, i) => ['assets/chunk-' + String(i).padStart(8, '0') + '.js'])
  const [{ source }] = generate(files)
  assert.equal(source.match(/^\/assets\//gm).length, 100)
  assert.equal(generate(files.reverse())[0].source, source)
})

test('P1-3 black-box: real template/src/server.ts + emitted _headers serve fingerprinted assets immutable and return 404 no-store with zero Set-Cookie on missing /assets/*', async () => {
  const fingerprinted = [
    'assets/entry-CbCiYF4x.js',
    'assets/tokens-a1B2c3D4.css',
    'assets/inter-9f8e7d6c.woff2',
  ]
  const unhashed = ['assets/fixed.css']
  const [{ source }] = generate([
    ...fingerprinted.map(name => [name, true]),
    ...unhashed.map(name => [name, false]),
  ])

  const worker = await loadRealServerWorker()
  const assetsBinding = createStaticAssetsBinding({
    files: [...fingerprinted, ...unhashed],
    headersSource: source,
  })

  // Edge dispatcher matching Cloudflare Workers Static Assets routing:
  // - Standard mode: existing static asset served by ASSETS; missing /assets/* falls through to real Worker.
  // - Protected mode (runWorkerFirst): all requests hit real Worker first, which delegates valid /assets/* to env.ASSETS.
  async function edgeDispatch(request, { testProtection }) {
    const url = new URL(request.url)
    const env = {
      ASSETS: assetsBinding,
      TEST_PROTECTION: testProtection ? 'true' : 'false',
      DEMO_ACCESS_CODE: 'x'.repeat(32),
      SESSION_SECRET: 'y'.repeat(40),
    }
    if (!testProtection && assetsBinding.has(url.pathname)) {
      return assetsBinding.fetch(request)
    }
    return worker.fetch(request, env)
  }

  for (const testProtection of [false, true]) {
    // 1) Every fingerprinted asset returns 200 with exact immutable Cache-Control and zero Set-Cookie.
    for (const file of fingerprinted) {
      for (const method of ['GET', 'HEAD']) {
        const res = await edgeDispatch(new Request('https://app.example.test/' + file, { method }), { testProtection })
        assert.equal(res.status, 200, `${file} (${method}, protected=${testProtection})`)
        assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable')
        assert.equal(res.headers.get('set-cookie'), null)
      }
    }

    // 2) Unhashed asset under /assets/ must NOT receive immutable.
    const fixedRes = await edgeDispatch(new Request('https://app.example.test/assets/fixed.css'), { testProtection })
    assert.equal(fixedRes.status, 200)
    assert.doesNotMatch(fixedRes.headers.get('cache-control') ?? '', /immutable/i)
    assert.equal(fixedRes.headers.get('set-cookie'), null)

    // 3) Missing /assets/nonexistent-deadbeef.js MUST return 404, Cache-Control: no-store, NO immutable, NO Set-Cookie.
    for (const method of ['GET', 'HEAD']) {
      const missing = await edgeDispatch(
        new Request('https://app.example.test/assets/nonexistent-deadbeef.js', { method }),
        { testProtection },
      )
      assert.equal(missing.status, 404, `missing (${method}, protected=${testProtection})`)
      assert.equal(missing.headers.get('cache-control'), 'no-store')
      assert.doesNotMatch(missing.headers.get('cache-control') ?? '', /immutable/i)
      assert.equal(missing.headers.get('set-cookie'), null)
    }
  }
})
