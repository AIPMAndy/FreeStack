import handler from '@tanstack/react-start/server-entry'
import { starter } from './starter-meta'
import { assets, modes, resultAssets, type Asset, type StudioMode } from './catalog'
import { installed } from './features'
import { generateDemo } from './live-provider'
import { agentGuide } from './agent-docs'
import { mcpResponse } from './mcp'
import { json, jsonHeaders, readJson } from './request'
import { checkRateLimit, rateLimitResponse, type RateLimitEnv } from './rate-limit'
import { renderRobotsTxt, renderSitemapXml, resolvePublicOrigin, shouldNoIndex, type SitemapEntry } from './seo'
import { officialDemo, siteSeo } from './studio/site'
import { isOwner, type AdminEnv } from './admin/auth'
import { adminRoute, panel } from './admin/route'
import adminCss from './admin/panel.css?raw'
import adminClient from './admin/client.js?raw'

interface Env extends AdminEnv, RateLimitEnv {
  ASSETS: { fetch(request: Request): Promise<Response> }
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string }
  DEMO_ACCESS_CODE?: string
  SESSION_SECRET?: string
  VERSION_READ_TOKEN?: string
  TEST_PROTECTION?: string
  OFFICIAL_DEMO?: string
  MEDIA_OWNER_MODE?: string
  PUBLIC_AGENT_GUIDE?: string
  SITE_URL?: string
  A7S_ENABLED?: string
  A7S_SITE_KEY?: string
  A7S_COOKIELESS?: string
}

const accounts = Object.values(import.meta.glob('./commerce/accounts.ts', { eager: true }))[0]
const marketingApi = Object.values(
  import.meta.glob('./marketing/waitlist-api.ts', { eager: true }),
)[0] as { handleWaitlist?: (request: Request, env: Env, url: URL) => Promise<Response> } | undefined
const marketingSitemap = Object.values(
  import.meta.glob('./marketing/sitemap.ts', { eager: true }),
)[0] as { marketingSitemapEntries?: () => SitemapEntry[] } | undefined
const encoder = new TextEncoder()
const cookieName = 'launch_demo'
const sessionTtl = 60 * 60 * 8
const previewFiles = new Set(['MEDIA-LICENSE.txt', ...Object.values(assets).map(asset => asset.file)])
function loopback(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

function analyticsSettings(url: URL, env: Env) {
  const key = env.A7S_SITE_KEY
  if (!installed('a7s') || env.A7S_ENABLED !== 'true' || !key || !/^s_[a-z0-9_-]{4,80}$/i.test(key) ||
      env.A7S_DOMAIN !== url.hostname || (url.protocol !== 'https:' && !(import.meta.env.DEV && loopback(url)))) return null
  return { siteKey: key, cookieless: env.A7S_COOKIELESS !== 'false' }
}

function ownerPage(env: Env, language: 'zh' | 'en') {
  const zh = language === 'zh'
  const enabled = env.A7S_ENABLED === 'true'
  const title = zh ? 'a7S 站主管理' : 'a7S site owner settings'
  const status = zh ? (enabled ? '采集已启用。请在隔离域名核对实际回执。' : '采集已关闭。可以跳过接入。')
    : (enabled ? 'Collection is enabled. Verify receipt on the isolated hostname.' : 'Collection is off. You can skip setup.')
  const actions = zh ? '主漏斗从首页访问开始。预制样例打开后记录 demo_sample_ready，素材完整接收并交给浏览器后记录 asset_download_success。'
    : 'The main funnel starts at the landing page. demo_sample_ready records an opened sample. asset_download_success records a complete asset handed to the browser.'
  const manage = zh ? '预览产品并确认事件和漏斗后，使用 a7S Builder 的 pnpm growth site 配置已授权域名，或用 --decision disable 关闭。统计读取由站主的本机 Agent 发起。'
    : 'After previewing and approving the events and funnel, use pnpm growth site from a7S Builder to configure the authorized domain. Use --decision disable to turn collection off. Site owners can read aggregates with their local agent.'
  return new Response(`<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
    <main><h1>${title}</h1><p>${status}</p><p>${actions}</p><p>${manage}</p><p><a href="/">${zh ? '返回预览' : 'Back to preview'}</a> · <a href="https://a7s.ai/agent.md" rel="noreferrer">${zh ? '接入指南' : 'Setup guide'}</a></p></main></html>`, {
    headers: { ...jsonHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'" },
  })
}

function access(request: Request, env: Env) {
  if (env.MEDIA_OWNER_MODE === 'true' && env.TEST_PROTECTION !== 'true' && env.OFFICIAL_DEMO !== 'true') return 'local'
  if (env.TEST_PROTECTION !== 'true' && !env.DEMO_ACCESS_CODE && !env.SESSION_SECRET &&
      import.meta.env.DEV && loopback(new URL(request.url))) return 'local'
  if ((env.DEMO_ACCESS_CODE?.length ?? 0) >= 24 &&
      (env.SESSION_SECRET?.length ?? 0) >= 32) return 'code'
  return 'unavailable'
}

async function key(secret: string) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

function decode(value: string) {
  try { return Uint8Array.from(atob(value), char => char.charCodeAt(0)) }
  catch { return new Uint8Array() }
}

async function sign(secret: string, body: string) {
  const signature = await crypto.subtle.sign('HMAC', await key(secret), encoder.encode(body))
  return btoa(String.fromCharCode(...new Uint8Array(signature)))
}

async function verify(secret: string, body: string, signature: string) {
  return crypto.subtle.verify('HMAC', await key(secret), decode(signature), encoder.encode(body))
}

async function signedIn(request: Request, env: Env) {
  const type = access(request, env)
  if (type === 'local') return true
  if (type !== 'code' || !env.SESSION_SECRET) return false
  const cookie = request.headers.get('cookie')?.split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
  const [expiry, nonce, signature, extra] = cookie?.split('.') ?? []
  if (extra !== undefined || !/^\d{10}$/.test(expiry ?? '') || !/^[0-9a-f-]{36}$/.test(nonce ?? '') ||
      !signature || Number(expiry) <= Date.now() / 1000) return false
  return verify(env.SESSION_SECRET, expiry + '.' + nonce, signature)
}

async function secretMatches(secret: string, proposed: string, expected: string) {
  return verify(secret, proposed, await sign(secret, expected))
}

async function canReadVersion(request: Request, env: Env) {
  if (env.TEST_PROTECTION !== 'true' || await signedIn(request, env)) return true
  const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1]
  if (!token || !env.VERSION_READ_TOKEN || env.VERSION_READ_TOKEN.length < 32 || !env.SESSION_SECRET) return false
  return secretMatches(env.SESSION_SECRET, token, env.VERSION_READ_TOKEN)
}

function publicGuide(env: Env) {
  return installed('agent-api') && env.PUBLIC_AGENT_GUIDE === 'true'
}

function setCookie(value: string, maxAge: number, url: URL) {
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return { 'Set-Cookie': `${cookieName}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Strict${secure}` }
}

async function api(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname
  if (path === '/api/version' && request.method === 'GET') {
    if (!await canReadVersion(request, env)) return json({ error: 'sign_in_required' }, 401)
    return json({
      starter: starter.version,
      build: starter.source,
      worker: env.CF_VERSION_METADATA?.id ?? null,
      tag: env.CF_VERSION_METADATA?.tag ?? null,
    })
  }
  if (path === '/api/config' && request.method === 'GET') {
    return json({
      ...(!officialDemo && installed('a7s') && await isOwner(request, env, accounts) ? { canAdmin: true } : {}),
      ...(!officialDemo && installed('a7s') && env.A7S_ADMIN_AUTH === 'access' ? { adminSignIn: true } : {}),
      mode: 'demo', access: access(request, env), signedIn: await signedIn(request, env),
      protected: env.TEST_PROTECTION === 'true', ownerSetup: import.meta.env.DEV && loopback(url),
      agentGuidePublic: publicGuide(env), analytics: analyticsSettings(url, env),
    })
  }
  if (request.method === 'POST' && request.headers.get('origin') && request.headers.get('origin') !== url.origin) {
    return json({ error: 'forbidden' }, 403)
  }
  if (path === '/api/session' && request.method === 'DELETE') {
    if (request.headers.get('origin') !== url.origin) return json({ error: 'forbidden' }, 403)
    return json({ signedIn: false }, 200, setCookie('', 0, url))
  }
  if (path === '/api/session' && request.method === 'POST') {
    if (access(request, env) !== 'code' || !env.DEMO_ACCESS_CODE || !env.SESSION_SECRET) {
      return json({ error: 'access_unavailable' }, 503)
    }
    const limit = await checkRateLimit(request, 'session', env)
    if (!limit.allowed) return rateLimitResponse(limit)
    const body = await readJson(request)
    if (typeof body?.code !== 'string' || !await secretMatches(env.SESSION_SECRET, body.code, env.DEMO_ACCESS_CODE)) {
      return json({ error: 'invalid_code' }, 401)
    }
    const session = `${Math.floor(Date.now() / 1000) + sessionTtl}.${crypto.randomUUID()}`
    return json({ signedIn: true }, 200, setCookie(`${session}.${await sign(env.SESSION_SECRET, session)}`, sessionTtl, url))
  }
  if (path === '/api/generate' && request.method === 'POST') {
    if (!await signedIn(request, env)) return json({ error: 'sign_in_required' }, 401)
    const body = await readJson(request)
    if (typeof body?.intro !== 'string' || !body.intro.trim() || body.intro.length > 500 ||
        typeof body.kind !== 'string' || !modes.includes(body.kind as StudioMode) || !installed(body.kind)) {
      return json({ error: 'invalid_request' }, 400)
    }
    return json(generateDemo({ kind: body.kind as StudioMode, intro: body.intro }))
  }
  const asset = path.startsWith('/api/assets/') ? path.slice('/api/assets/'.length) : null
  if (asset && request.method === 'GET' && Object.hasOwn(assets, asset)) {
    if (!await signedIn(request, env)) return json({ error: 'sign_in_required' }, 401)
    if (!modes.some(kind => installed(kind) && resultAssets[kind].includes(asset as Asset))) {
      return json({ error: 'asset_missing' }, 404)
    }
    const file = assets[asset as Asset]
    const media = await env.ASSETS.fetch(new Request(new URL('/sample/' + file.file, url)))
    if (!media.ok || !media.body) return json({ error: 'asset_missing' }, 404)
    const headers = new Headers(jsonHeaders)
    headers.set('Content-Type', file.type)
    headers.set('Content-Disposition', `attachment; filename="${file.file}"`)
    const length = media.headers.get('content-length')
    if (length) headers.set('Content-Length', length)
    return new Response(media.body, { headers })
  }
  return json({ error: 'not_found' }, 404)
}

async function mcp(request: Request, env: Env, url: URL) {
  if (!installed('agent-api')) return json({ error: 'not_found' }, 404)
  const origin = request.headers.get('Origin')
  if (origin && origin !== url.origin) return json({ error: 'forbidden' }, 403)
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })
  const limit = await checkRateLimit(request, 'mcp', env)
  if (!limit.allowed) return rateLimitResponse(limit)
  if (!await signedIn(request, env)) return json({ error: 'sign_in_required' }, 401)
  return mcpResponse(await readJson(request), request.headers.get('MCP-Protocol-Version'), installed('launch-assistant'))
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    if (url.pathname === '/analytics-preview') {
      if (!installed('a7s')) return new Response(null, { status: 404, headers: jsonHeaders })
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: jsonHeaders })
      return panel(url, await signedIn(request, env) ? 'preview' : 'denied', adminCss, adminClient,
        false, !officialDemo && env.A7S_ADMIN_AUTH === 'access')
    }
    if (url.pathname === '/admin' || url.pathname === '/api/admin/analytics') {
      if (!installed('a7s')) return new Response(null, { status: 404, headers: jsonHeaders })
      if (officialDemo || env.OFFICIAL_DEMO === 'true') return json({ error: 'forbidden' }, 403)
      return adminRoute(request, env, adminCss, adminClient, accounts)
    }
    if (url.pathname === '/api/marketing/waitlist' && marketingApi?.handleWaitlist) {
      return marketingApi.handleWaitlist(request, env, url)
    }
    if (url.pathname.startsWith('/api/')) return api(request, env, url)
    if (url.pathname === '/robots.txt' && ['GET', 'HEAD'].includes(request.method)) {
      const origin = resolvePublicOrigin({
        siteUrl: env.SITE_URL || siteSeo.siteUrl,
        analyticsDomain: env.A7S_DOMAIN,
        requestOrigin: url.origin,
      })
      const body = renderRobotsTxt(origin, {
        officialDemo: officialDemo || env.OFFICIAL_DEMO === 'true',
        testProtection: env.TEST_PROTECTION === 'true',
      })
      return new Response(request.method === 'HEAD' ? null : body, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (url.pathname === '/sitemap.xml' && ['GET', 'HEAD'].includes(request.method)) {
      const flags = {
        officialDemo: officialDemo || env.OFFICIAL_DEMO === 'true',
        testProtection: env.TEST_PROTECTION === 'true',
      }
      if (shouldNoIndex(flags)) {
        return new Response(null, { status: 404, headers: jsonHeaders })
      }
      const origin = resolvePublicOrigin({
        siteUrl: env.SITE_URL || siteSeo.siteUrl,
        analyticsDomain: env.A7S_DOMAIN,
        requestOrigin: url.origin,
      })
      const entries: SitemapEntry[] = [
        { path: '/', changefreq: 'weekly', priority: '1.0' },
        { path: '/privacy', changefreq: 'yearly', priority: '0.3' },
        { path: '/terms', changefreq: 'yearly', priority: '0.3' },
        { path: '/refund', changefreq: 'yearly', priority: '0.3' },
        ...(marketingSitemap?.marketingSitemapEntries?.() ?? []),
      ]
      const xml = renderSitemapXml(origin, entries)
      return new Response(request.method === 'HEAD' ? null : xml, {
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (url.pathname === '/starter-owner') {
      if (!installed('a7s') || !import.meta.env.DEV || !loopback(url)) return new Response(null, { status: 404 })
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
      return ownerPage(env, url.searchParams.get('lang') === 'zh' ? 'zh' : 'en')
    }
    if (url.pathname === '/mcp') return mcp(request, env, url)
    if (url.pathname === '/agent.md' && ['GET', 'HEAD'].includes(request.method)) {
      if (!publicGuide(env)) return new Response(null, { status: 404, headers: jsonHeaders })
      const accept = request.headers.get('Accept') ?? ''
      const type = accept.includes('text/html') && !accept.includes('text/markdown') ? 'text/plain' : 'text/markdown'
      return new Response(request.method === 'HEAD' ? null : agentGuide, {
        headers: { ...jsonHeaders, 'Content-Type': type + '; charset=utf-8', Vary: 'Accept' },
      })
    }

    if (env.TEST_PROTECTION === 'true' && ['GET', 'HEAD'].includes(request.method)) {
      // Worker-first routing gates sample files. The app shell's hashed files
      // are safe to serve before sign-in.
      if (/^\/assets\/[a-z0-9_-]+\.[a-z0-9]+$/i.test(url.pathname)) return env.ASSETS.fetch(request)
      if (url.pathname.startsWith('/sample/')) {
        if (!await signedIn(request, env)) return json({ error: 'sign_in_required' }, 401)
        if (!previewFiles.has(url.pathname.slice('/sample/'.length))) return json({ error: 'asset_missing' }, 404)
        const media = await env.ASSETS.fetch(request)
        const headers = new Headers(media.headers)
        headers.set('Cache-Control', 'private, no-store')
        return new Response(media.body, { status: media.status, headers })
      }
    }
    return handler.fetch(request)
  },
}
