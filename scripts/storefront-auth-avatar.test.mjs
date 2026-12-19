import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fixture, origin, request, seedIdentity } from '../modules/commerce/commerce/tests/fixture.ts'

const root = process.cwd()

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@waffo/pancake-ts') {
      return {
        url: 'data:text/javascript,' + encodeURIComponent('export class WaffoPancake {}; export function verifyWebhook(){}'),
        shortCircuit: true,
      }
    }
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) throw err
      const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : path.join(root, 'index.ts')
      const basePath = path.resolve(path.dirname(parentPath), specifier)
      const candidates = []
      if (basePath.includes('/modules/commerce/src/')) {
        candidates.push(basePath.replace('/modules/commerce/src/', '/template/src/'))
      }
      const expanded = []
      for (const c of [basePath, ...candidates]) {
        expanded.push(c, c + '.ts', c + '.tsx', path.join(c, 'index.ts'))
      }
      for (const cand of expanded) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return { url: pathToFileURL(cand).href, shortCircuit: true }
        }
      }
      throw err
    }
  },
})

const { commerce } = await import('../modules/commerce/src/commerce/worker.ts')

function makeBucket() {
  const objects = new Map()
  return {
    async put(key, value) { objects.set(key, value instanceof Uint8Array ? value : new Uint8Array(value)) },
    async get(key) {
      const data = objects.get(key)
      if (!data) return null
      return { body: new ReadableStream({ start(c) { c.enqueue(data); c.close() } }) }
    },
    async delete(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k) },
  }
}

test('avatar GET serves browser img requests with session cookie only and returns 304 on matching ETag', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'root-avatar')
  const env = { ...f.env, MEDIA_BUCKET: makeBucket() }
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6])
  const up = await commerce(
    new Request(`${origin}/api/commerce/profile/avatar`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'X-Account-Scope': `${context.accountId}:${context.scopeVersion}`,
        'Content-Type': 'application/octet-stream',
      },
      body: png,
    }),
    env,
  )
  assert.equal(up.status, 201)
  const { avatarUrl } = await up.json()

  const imgRes = await commerce(new Request(`${origin}${avatarUrl}`, { headers: { Cookie: cookie } }), env)
  assert.equal(imgRes.status, 200)
  assert.equal(imgRes.headers.get('Cache-Control'), 'private, no-cache')
  assert.deepEqual(new Uint8Array(await imgRes.arrayBuffer()), png)

  const notModified = await commerce(
    new Request(`${origin}${avatarUrl}`, { headers: { Cookie: cookie, 'If-None-Match': imgRes.headers.get('ETag') } }),
    env,
  )
  assert.equal(notModified.status, 304)
})

test('forgot-password enforces Turnstile when enabled and remains frictionless when disabled', async t => {
  const f = fixture()
  await seedIdentity(f.sqlite, 'forgot-root')
  const host = new URL(origin).hostname
  const env = {
    ...f.env,
    COMMERCE_PASSWORD_AUTH: 'true',
    TURNSTILE_SITE_KEY: '0x4AAAAAA_root_site',
    TURNSTILE_SECRET_KEY: '0x4AAAAAA_root_secret',
    TURNSTILE_HOSTNAMES: host,
  }

  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      return Response.json(body.response === 'good-forgot-token'
        ? { success: true, action: 'forgot', hostname: host }
        : { success: false, action: 'forgot', hostname: host })
    }
    return origFetch(input, init)
  }

  const beforeMails = f.passwordless.length
  const missing = await commerce(request('auth/password/forgot', { email: 'a@b.example.test' }), env)
  assert.equal(missing.status, 403)
  assert.equal((await missing.json()).error, 'turnstile_token_missing')
  assert.equal(f.passwordless.length, beforeMails, 'missing Turnstile token must not send reset email')

  const ok = await commerce(request('auth/password/forgot', { email: 'a@b.example.test', turnstileToken: 'good-forgot-token' }), env)
  assert.equal(ok.status, 202)

  const plain = await commerce(request('auth/password/forgot', { email: 'plain@example.test' }), { ...f.env, COMMERCE_PASSWORD_AUTH: 'true' })
  assert.equal(plain.status, 202, 'without Turnstile configured forgot remains frictionless')
})
