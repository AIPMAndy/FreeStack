import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'

test('sample preview and sample downloads only require access code on TEST_PROTECTION deployments', async () => {
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (id === '@tanstack/react-start/server-entry') {
        return { url: 'data:text/javascript,export default { fetch: () => new Response("ok") }', shortCircuit: true }
      }
      if (id.startsWith('.') && !/\.\w+(\?raw)?$/.test(id)) {
        return next(id + (id === './features' ? '/index.ts' : '.ts'), context)
      }
      return next(id, context)
    },
    load(url, context, next) {
      if (url.endsWith('?raw')) {
        return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')) }
      }
      if (url.endsWith('/features/index.ts')) {
        return { format: 'module', shortCircuit: true, source: 'export const installed = () => true' }
      }
      if (new URL(url).pathname.endsWith('/src/server.ts')) {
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
    const { default: serverEntry } = await import('../template/src/server.ts')
    const baseEnv = {
      ASSETS: {
        fetch: async request => {
          const path = new URL(request.url).pathname
          if (path.endsWith('poster.jpg')) {
            return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'Content-Type': 'image/jpeg' } })
          }
          return new Response('asset')
        },
      },
      DEMO_ACCESS_CODE: 'x'.repeat(32),
      SESSION_SECRET: 'y'.repeat(40),
      DEMO_MODE: 'true',
      SITE_URL: 'https://product.example',
      RATE_LIMIT_SESSION_MAX: '20',
      RATE_LIMIT_SESSION_WINDOW: '60',
    }

    // Non-protected commercial deployment: demo access code must NOT block sample preview or downloads.
    const publicEnv = { ...baseEnv, TEST_PROTECTION: 'false' }
    const gen = await serverEntry.fetch(
      new Request('https://product.example/api/generate', {
        method: 'POST',
        headers: { Origin: 'https://product.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'launch-assistant', intro: 'My launch product' }),
      }),
      publicEnv,
    )
    assert.equal(gen.status, 200)
    const sampleAsset = await serverEntry.fetch(new Request('https://product.example/api/assets/image'), publicEnv)
    assert.equal(sampleAsset.status, 200)
    // Access-code session endpoint itself still validates credentials rather than accepting arbitrary codes.
    const badLogin = await serverEntry.fetch(
      new Request('https://product.example/api/session', {
        method: 'POST',
        headers: { Origin: 'https://product.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'wrong-code-0000000000' }),
      }),
      publicEnv,
    )
    assert.equal(badLogin.status, 401)

    // Protected test deployment: sample endpoints stay locked behind demo sign-in.
    const lockedEnv = { ...baseEnv, TEST_PROTECTION: 'true' }
    const lockedGen = await serverEntry.fetch(
      new Request('https://demo.example/api/generate', {
        method: 'POST',
        headers: { Origin: 'https://demo.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'launch-assistant', intro: 'My launch product' }),
      }),
      lockedEnv,
    )
    assert.equal(lockedGen.status, 401)
    const lockedAsset = await serverEntry.fetch(new Request('https://demo.example/api/assets/image'), lockedEnv)
    assert.equal(lockedAsset.status, 401)
  } finally {
    hooks.deregister()
  }
})
