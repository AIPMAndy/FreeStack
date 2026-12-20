import handler from '@tanstack/react-start/server-entry'
import { localeRedirect, pageLocales, publicHref } from './locale-paths'
import { starter } from './starter-meta'
;(globalThis as { __FREESTACK_STARTER_NAME__?: string }).__FREESTACK_STARTER_NAME__ = starter.name
import { assets, modes, resultAssets, type Asset, type StudioMode } from './catalog'
import { installed } from './features'
import { generateDemo } from './live-provider'
import { agentGuide } from './agent-docs'
import { mcpResponse } from './mcp'
import { json, jsonHeaders, readJson } from './request'
import { checkRateLimit, rateLimitResponse, type RateLimitEnv } from './rate-limit'
import { turnstilePublicSiteKey, type TurnstileEnv } from './turnstile'
import {
  renderLlmsTxt,
  renderRobotsTxt,
  renderSitemapXml,
  resolvePublicOrigin,
  setServerRequestOriginProvider,
  shouldNoIndex,
  type SitemapEntry,
} from './seo'
import { officialDemo, siteSeo, siteTheme, testProtection } from './studio/site'
import { resolveAdminPrincipal, type AdminEnv } from './admin/auth'
import { installAdminAgentAuthenticator } from './admin/control-plane/auth'
import type { AdminOperationRegistry } from './admin/control-plane/registry'
import { matchPermission } from './admin/control-plane/ceiling'
import type { AdminDatabase, ErasedAdminOperationSpec } from './admin/control-plane/contracts'
import { handleOwnerControlPlaneRequest, isOwnerControlPlanePath } from './admin/control-plane/http'
import { ADMIN_PRIVATE_HEADERS, handleAdminApiRequest } from './admin/control-plane/http-adapter'
import { recordClientEvent } from './admin/events'
import { createAdminOperationRegistry } from './admin/operations/index'
import { panel } from './admin/route'
import type { AdminTimelineProvider } from './kernel/contracts'
import adminCss from './admin/panel.css?raw'
import adminClient from './admin/client.js?raw'
import { getStarterModules } from './kernel/module-registry'
import './kernel/module-server-loader'
import { resolveEffectiveRuntimeEnv } from './admin/runtime-env'
import {
  injectPublicSiteConfigIntoHtml,
  resolvePublicSiteConfig,
  setServerPublicConfigReader,
} from './kernel/public-config'
import {
  getWorkerAdminLocale,
  getWorkerPublicSiteConfig,
  getWorkerRequest,
  runWithWorkerRequestContext,
} from './kernel/request-env'
import { injectRuntimeThemeIntoHtml, resolveRuntimeThemeOverrides } from './kernel/runtime-theme'
import { withBaselineSecurityHeaders } from './kernel/security-headers'
import {
  injectViewAsBannerIntoHtml,
  resolveActiveViewAsSession,
  viewAsBannerDto,
  withViewAsGuard,
} from './kernel/view-as-guard'
import { composeWorkerPipeline } from './kernel/worker-pipeline'

import {
  injectAdminLocaleIntoHtml,
  resolveAdminBootLocale,
  setServerAdminLocaleReader,
} from './admin/ui/boot-locale'

setServerPublicConfigReader(getWorkerPublicSiteConfig)
setServerAdminLocaleReader(getWorkerAdminLocale)
setServerRequestOriginProvider(() => {
  const current = getWorkerRequest()
  return current ? new URL(current.url).origin : undefined
})

interface Env extends AdminEnv, RateLimitEnv, TurnstileEnv {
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
  SITE_TITLE?: string
  BRAND_NAME?: string
  A7S_ENABLED?: string
  A7S_SITE_KEY?: string
  A7S_COOKIELESS?: string
}

const accounts = Object.values(import.meta.glob('./commerce/accounts.ts', { eager: true }))[0] as {
  resolveAccount?: (request: Request, env: unknown) => Promise<{ userId: string; accountId: string; source: string }>
} | undefined
const marketingApi = Object.values(import.meta.glob('./marketing/waitlist-api.ts', { eager: true }))[0] as { handleWaitlist?: (request: Request, env: Env, url: URL) => Promise<Response> } | undefined
const marketingSitemap = Object.values(import.meta.glob('./marketing/sitemap.ts', { eager: true }))[0] as {
  marketingSitemapEntries?: () => SitemapEntry[]
  resolveMarketingSitemapEntries?: (env?: Record<string, unknown>) => Promise<SitemapEntry[]>
} | undefined
const marketingContent = Object.values(import.meta.glob('./marketing/content.ts', { eager: true }))[0] as {
  findBlogPost?: (slug: string) => unknown
  resolveBlogPageSelection?: (
    slug: string,
    env?: Record<string, unknown>,
    options?: { locale?: string; allowDraftPreview?: boolean; request?: Request },
  ) => Promise<{ post: unknown | null; existsPublicly: boolean }>
  loadMergedBlogPosts?: (
    env?: Record<string, unknown>,
    options?: { locale?: string; defaultLocale?: string },
  ) => Promise<Array<{ slug: string; title?: string; summary?: string; lang?: string; status?: string }>>
} | undefined
const commerceAdminMod = Object.values(import.meta.glob('./commerce/admin-operations.ts', { eager: true }))[0] as {
  commerceAdminOperations?: readonly ErasedAdminOperationSpec[]
  registerTimelineProvider?: (provider: AdminTimelineProvider) => () => void
} | undefined
const marketingAdminMod = Object.values(import.meta.glob('./marketing/admin-operations.ts', { eager: true }))[0] as {
  marketingAdminOperations?: readonly ErasedAdminOperationSpec[]
} | undefined
const mediaAdminMod = Object.values(import.meta.glob('./media/admin-jobs.ts', { eager: true }))[0] as {
  mediaAdminOperations?: readonly ErasedAdminOperationSpec[]
  mediaJobsTimelineProvider?: AdminTimelineProvider
} | undefined

if (commerceAdminMod?.registerTimelineProvider && mediaAdminMod?.mediaJobsTimelineProvider) {
  commerceAdminMod.registerTimelineProvider(mediaAdminMod.mediaJobsTimelineProvider)
}

installAdminAgentAuthenticator()

let cachedAdminRegistry: AdminOperationRegistry | null = null

function getAdminRegistry(): AdminOperationRegistry {
  if (!cachedAdminRegistry) {
    cachedAdminRegistry = createAdminOperationRegistry([
      ...(commerceAdminMod?.commerceAdminOperations ?? []),
      ...(marketingAdminMod?.marketingAdminOperations ?? []),
      ...(mediaAdminMod?.mediaAdminOperations ?? []),
    ])
  }
  return cachedAdminRegistry
}

function hasCommerceInstalled(env: Env): boolean {
  return installed('commerce') || Boolean(accounts || commerceAdminMod || env.COMMERCE_DB)
}

function hasAdminSurface(env: Env): boolean {
  return installed('a7s') || hasCommerceInstalled(env) || installed('marketing') || installed('media')
}

function resolveRequestPublicSiteConfig(env: Env, isDemoLocked: boolean) {
  return resolvePublicSiteConfig(env as unknown as Record<string, unknown>, {
    officialDemo: isDemoLocked,
    fallbackTitle: siteSeo.title,
    fallbackSubtitle: siteSeo.description,
  })
}

function listInstalledModuleNames(env: Env): string[] {
  const candidates = ['a7s', 'commerce', 'marketing', 'media', 'sandbox', 'agent-api', 'launch-assistant']
  const names = new Set(candidates.filter(name => installed(name)))
  if (hasCommerceInstalled(env)) names.add('commerce')
  return [...names]
}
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
  const title = zh ? 'A7s Analytics 接入管理' : 'A7s Analytics owner settings'
  const status = zh ? (enabled ? '已开启 A7s Analytics 行为记录，请在独立测试域名核对实际事件。' : '尚未开启 A7s Analytics，可以暂时跳过。')
    : (enabled ? 'A7s Analytics collection is enabled. Verify receipt on the isolated hostname.' : 'A7s Analytics is off. You can skip setup for now.')
  const actions = zh ? '默认记录从首页进入后的两步关键动作：打开预制样例记录 demo_sample_ready，素材完整交给浏览器下载记录 asset_download_success。'
    : 'Default events track two key steps after landing: demo_sample_ready when a sample opens, and asset_download_success when a complete asset reaches the browser.'
  const manage = zh ? '预览产品并确认要记录的动作后，在 FreeStack 目录运行 pnpm growth site 配置已授权域名，或用 --decision disable 关闭。日常可让本机 Agent 读真实数据并草拟改版。'
    : 'After previewing and approving the events, run pnpm growth site from FreeStack to configure your authorized domain, or pass --decision disable to turn it off. Your local agent can read verified aggregates to draft targeted fixes.'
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
    const turnstileSiteKey = turnstilePublicSiteKey(env)
    const adminAvailable = !officialDemo && hasAdminSurface(env)
    const principal = adminAvailable ? await resolveAdminPrincipal(request, env, accounts) : null
    const site = await resolveRequestPublicSiteConfig(env, officialDemo || env.OFFICIAL_DEMO === 'true')
    return json({
      ...(principal && principal.kind !== 'admin_agent' ? { canAdmin: true } : {}),
      ...(adminAvailable && env.A7S_ADMIN_AUTH === 'access' ? { adminSignIn: true } : {}),
      ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
      mode: 'demo', access: access(request, env), signedIn: await signedIn(request, env),
      protected: env.TEST_PROTECTION === 'true', ownerSetup: import.meta.env.DEV && loopback(url),
      agentGuidePublic: publicGuide(env), analytics: analyticsSettings(url, env),
      site,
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
    if (env.TEST_PROTECTION === 'true' && !await signedIn(request, env)) return json({ error: 'sign_in_required' }, 401)
    const body = await readJson(request)
    if (typeof body?.intro !== 'string' || !body.intro.trim() || body.intro.length > 500 ||
        typeof body.kind !== 'string' || !modes.includes(body.kind as StudioMode) || !installed(body.kind)) {
      return json({ error: 'invalid_request' }, 400)
    }
    return json(generateDemo({ kind: body.kind as StudioMode, intro: body.intro }))
  }
  const asset = path.startsWith('/api/assets/') ? path.slice('/api/assets/'.length) : null
  if (asset && request.method === 'GET' && Object.hasOwn(assets, asset)) {
    if (env.TEST_PROTECTION === 'true' && !await signedIn(request, env)) return json({ error: 'sign_in_required' }, 401)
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

const baseWorker = {
  async fetch(request: Request, env: Env, ctx?: unknown) {
    const url = new URL(request.url)
    const reqEnv = await resolveEffectiveRuntimeEnv(env)
    const waitUntil =
      ctx && typeof ctx === 'object' && 'waitUntil' in ctx && typeof (ctx as { waitUntil?: unknown }).waitUntil === 'function'
        ? (promise: Promise<unknown>) => (ctx as { waitUntil: (p: Promise<unknown>) => void }).waitUntil(promise)
        : undefined
    if (request.method === 'GET' || request.method === 'HEAD') {
      const location = localeRedirect(url)
      if (location) return new Response(null, { status: 301, headers: { Location: location } })
    }
    if (url.pathname === '/analytics-preview') {
      if (!installed('a7s')) return new Response(null, { status: 404, headers: jsonHeaders })
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: jsonHeaders })
      return panel(url, await signedIn(request, reqEnv) ? 'preview' : 'denied', adminCss, adminClient,
        false, !officialDemo && reqEnv.A7S_ADMIN_AUTH === 'access')
    }
    if (isOwnerControlPlanePath(url.pathname)) {
      if (officialDemo || reqEnv.OFFICIAL_DEMO === 'true') return json({ error: 'forbidden', status: 'denied' }, 403)
      return handleOwnerControlPlaneRequest({
        request,
        env: reqEnv as unknown as Record<string, unknown> & AdminEnv & RateLimitEnv,
        registry: getAdminRegistry(),
        accounts,
        waitUntil,
      })
    }
    if (url.pathname.startsWith('/api/admin/')) {
      if (url.pathname === '/api/admin/analytics' && !installed('a7s')) {
        return new Response(null, { status: 404, headers: jsonHeaders })
      }
      if (officialDemo || reqEnv.OFFICIAL_DEMO === 'true') return json({ error: 'forbidden', status: 'denied' }, 403)
      return handleAdminApiRequest({
        request,
        env: reqEnv as unknown as Record<string, unknown> & AdminEnv & RateLimitEnv,
        registry: getAdminRegistry(),
        accounts,
        installedModules: listInstalledModuleNames(reqEnv),
        waitUntil,
      })
    }
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      if (!hasAdminSurface(reqEnv)) {
        return new Response(null, { status: 404, headers: jsonHeaders })
      }
      if (officialDemo || reqEnv.OFFICIAL_DEMO === 'true') {
        return new Response(null, { status: 403, headers: ADMIN_PRIVATE_HEADERS })
      }
      if (!['GET', 'HEAD'].includes(request.method)) {
        return new Response(null, { status: 405, headers: { ...ADMIN_PRIVATE_HEADERS, Allow: 'GET, HEAD' } })
      }
      const principal = await resolveAdminPrincipal(request, reqEnv, accounts)
      if (!principal) {
        return panel(url, 'denied', adminCss, '', reqEnv.A7S_ADMIN_AUTH === 'account')
      }
      if (principal.kind === 'admin_agent') {
        return Response.json({ error: 'forbidden' }, { status: 403, headers: ADMIN_PRIVATE_HEADERS })
      }
      if (typeof handler?.fetch === 'function') {
        const publicSiteConfig = await resolveRequestPublicSiteConfig(reqEnv, false)
        const adminLocale = resolveAdminBootLocale({
          pathname: url.pathname,
          search: url.search,
          cookieHeader: request.headers.get('cookie'),
          acceptLanguage: request.headers.get('accept-language'),
          defaultLocale: typeof (reqEnv as unknown as Record<string, unknown>).DEFAULT_LOCALE === 'string' ? String((reqEnv as unknown as Record<string, unknown>).DEFAULT_LOCALE) : null,
        })
        const adminViewAsSession = await resolveActiveViewAsSession(request, reqEnv).then(r => r.session, () => null)
        const adminViewAsBanner = adminViewAsSession ? viewAsBannerDto(adminViewAsSession) : null
        const ssrResponse = await runWithWorkerRequestContext(
          request,
          reqEnv as unknown as Record<string, unknown>,
          () => handler.fetch(request),
          { publicSiteConfig, adminLocale, viewAs: adminViewAsBanner },
        )
        const headers = new Headers(ssrResponse.headers)
        for (const [k, v] of Object.entries(ADMIN_PRIVATE_HEADERS)) {
          headers.set(k, v)
        }
        const ssrContentType = ssrResponse.headers.get('content-type') ?? ''
        if (request.method === 'GET' && ssrContentType.includes('text/html')) {
          const overrides = await resolveRuntimeThemeOverrides(reqEnv as unknown as Record<string, unknown>, {
            officialDemo: false,
          })
          let html = await ssrResponse.text()
          if (overrides.preset || overrides.mode) {
            html = injectRuntimeThemeIntoHtml(html, overrides, siteTheme, false)
          }
          html = injectPublicSiteConfigIntoHtml(html, publicSiteConfig)
          html = injectAdminLocaleIntoHtml(html, adminLocale)
          html = injectViewAsBannerIntoHtml(html, adminViewAsBanner)
          headers.delete('content-length')
          return new Response(html, {
            status: ssrResponse.status,
            statusText: ssrResponse.statusText,
            headers,
          })
        }
        return new Response(request.method === 'HEAD' ? null : ssrResponse.body, {
          status: ssrResponse.status,
          statusText: ssrResponse.statusText,
          headers,
        })
      }
      // Fallback when SSR handler is stubbed in lightweight Worker unit tests.
      const directory = !!accounts && !!reqEnv.COMMERCE_DB && reqEnv.DEMO_MODE === 'false' && reqEnv.MEDIA_OWNER_MODE !== 'true' &&
        reqEnv.TEST_PROTECTION !== 'true' && reqEnv.COMMERCE_LOCAL_PREVIEW !== 'true'
      return panel(url, 'owner', adminCss, adminClient, reqEnv.A7S_ADMIN_AUTH === 'account', false, directory)
    }
    if (url.pathname === '/api/events/track' && request.method === 'POST') {
      if (request.headers.get('origin') !== url.origin) return json({ error: 'forbidden' }, 403)
      const ipLimit = await checkRateLimit(request, 'media_api', reqEnv)
      if (!ipLimit.allowed) return rateLimitResponse(ipLimit)
      const db = (reqEnv.COMMERCE_DB ?? null) as AdminDatabase | null
      if (!db || !accounts?.resolveAccount) return json({ ok: false, skipped: true }, 202)
      try {
        const acc = await accounts.resolveAccount(request, reqEnv)
        if (acc.source !== 'session') return json({ error: 'forbidden' }, 403)
        const userLimit = await checkRateLimit(request, 'media_api', reqEnv, { scope: `events:${acc.userId}` })
        if (!userLimit.allowed) return rateLimitResponse(userLimit)
        const body = (await readJson(request)) ?? {}
        const result = await recordClientEvent(db, {
          userId: acc.userId,
          accountId: acc.accountId,
          eventName: typeof body.event === 'string' ? body.event : '',
          detail: typeof body.props === 'object' && body.props !== null ? body.props : undefined,
        })
        return json(result, result.ok ? 200 : 400)
      } catch {
        return json({ error: 'sign_in_required' }, 401)
      }
    }
    if (url.pathname === '/api/marketing/waitlist' && marketingApi?.handleWaitlist) {
      return marketingApi.handleWaitlist(request, reqEnv, url)
    }
    if (url.pathname.startsWith('/api/')) return api(request, reqEnv, url)
    if (url.pathname === '/robots.txt' && ['GET', 'HEAD'].includes(request.method)) {
      const origin = resolvePublicOrigin({
        siteUrl: reqEnv.SITE_URL || siteSeo.siteUrl,
        analyticsDomain: reqEnv.A7S_DOMAIN,
        requestOrigin: url.origin,
      })
      const body = renderRobotsTxt(origin, {
        officialDemo: officialDemo || reqEnv.OFFICIAL_DEMO === 'true',
        testProtection: reqEnv.TEST_PROTECTION === 'true',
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
        officialDemo: officialDemo || reqEnv.OFFICIAL_DEMO === 'true',
        testProtection: reqEnv.TEST_PROTECTION === 'true',
      }
      if (shouldNoIndex(flags)) {
        return new Response(null, { status: 404, headers: jsonHeaders })
      }
      const origin = resolvePublicOrigin({
        siteUrl: reqEnv.SITE_URL || siteSeo.siteUrl,
        analyticsDomain: reqEnv.A7S_DOMAIN,
        requestOrigin: url.origin,
      })
      const marketingEntries = marketingSitemap?.resolveMarketingSitemapEntries
        ? await marketingSitemap.resolveMarketingSitemapEntries(reqEnv as unknown as Record<string, unknown>)
        : (marketingSitemap?.marketingSitemapEntries?.() ?? [])
      const entries: SitemapEntry[] = [
        { path: '/', changefreq: 'weekly', priority: '1.0' },
        { path: '/studio', changefreq: 'weekly', priority: '0.9' },
        { path: '/privacy', changefreq: 'yearly', priority: '0.3' },
        { path: '/terms', changefreq: 'yearly', priority: '0.3' },
        { path: '/refund', changefreq: 'yearly', priority: '0.3' },
        ...marketingEntries,
      ]
      const expanded: SitemapEntry[] = []
      for (const entry of entries) {
        const locales = pageLocales(entry.path)
        if (locales?.length) {
          const alternates = [
            ...locales.map(code => ({ hreflang: code as string, href: publicHref(entry.path, code) })),
            { hreflang: 'x-default', href: publicHref(entry.path, 'en') },
          ]
          for (const locale of locales) {
            expanded.push({ ...entry, path: publicHref(entry.path, locale), alternates })
          }
        } else if (entry.alternates?.length) {
          expanded.push(entry)
          for (const alt of entry.alternates) {
            if (alt.hreflang !== 'x-default' && alt.href.startsWith('/')) {
              expanded.push({ ...entry, path: alt.href })
            }
          }
        } else {
          expanded.push(entry)
        }
      }
      const xml = renderSitemapXml(origin, expanded)
      return new Response(request.method === 'HEAD' ? null : xml, {
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (url.pathname === '/llms.txt' && ['GET', 'HEAD'].includes(request.method)) {
      const flags = {
        officialDemo: officialDemo || reqEnv.OFFICIAL_DEMO === 'true',
        testProtection: testProtection || reqEnv.TEST_PROTECTION === 'true',
      }
      if (shouldNoIndex(flags)) {
        return new Response(null, { status: 404, headers: jsonHeaders })
      }
      const origin = resolvePublicOrigin({
        siteUrl: reqEnv.SITE_URL || siteSeo.siteUrl,
        analyticsDomain: reqEnv.A7S_DOMAIN,
        requestOrigin: url.origin,
      })
      const brandName = reqEnv.BRAND_NAME?.trim() || reqEnv.SITE_TITLE?.trim() || siteSeo.siteName || siteSeo.title || starter.name
      const pages: Array<{ title: string; path: string; description?: string }> = [
        { title: 'Home', path: '/', description: siteSeo.description },
        { title: 'Studio', path: '/studio', description: 'Launch creative studio' },
      ]
      if (installed('marketing')) {
        pages.push(
          { title: 'Overview', path: '/landing' },
          { title: 'Pricing', path: '/pricing' },
          { title: 'Blog', path: '/blog' },
          { title: 'Changelog', path: '/changelog' },
        )
      }
      let posts: Array<{ slug: string; title: string; summary?: string; lang?: string }> = []
      if (marketingContent?.loadMergedBlogPosts) {
        try {
          const merged = await marketingContent.loadMergedBlogPosts(reqEnv as unknown as Record<string, unknown>)
          posts = merged
            .filter(post => post.status === undefined || post.status === 'published')
            .map(post => ({ slug: post.slug, title: post.title || post.slug, summary: post.summary, lang: post.lang }))
        } catch {
          // Blog index failure must never take down the site directory.
        }
      }
      const body = renderLlmsTxt({ origin, brandName, description: siteSeo.description, pages, posts })
      return new Response(request.method === 'HEAD' ? null : body, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (url.pathname === '/starter-owner') {
      if (!installed('a7s') || !import.meta.env.DEV || !loopback(url)) return new Response(null, { status: 404 })
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
      return ownerPage(reqEnv, url.searchParams.get('lang') === 'zh' ? 'zh' : 'en')
    }
    if (url.pathname === '/mcp') return mcp(request, reqEnv, url)
    if (url.pathname === '/agent.md' && ['GET', 'HEAD'].includes(request.method)) {
      if (!publicGuide(reqEnv)) return new Response(null, { status: 404, headers: jsonHeaders })
      const accept = request.headers.get('Accept') ?? ''
      const type = accept.includes('text/html') && !accept.includes('text/markdown') ? 'text/plain' : 'text/markdown'
      return new Response(request.method === 'HEAD' ? null : agentGuide, {
        headers: { ...jsonHeaders, 'Content-Type': type + '; charset=utf-8', Vary: 'Accept' },
      })
    }

    if (reqEnv.TEST_PROTECTION === 'true' && ['GET', 'HEAD'].includes(request.method)) {
      // Worker-first routing gates sample files. The app shell's hashed files
      // are safe to serve before sign-in.
      if (/^\/assets\/[a-z0-9_.-]+\.[a-z0-9]+$/i.test(url.pathname)) {
        const assetResponse = await reqEnv.ASSETS.fetch(request)
        if (assetResponse.status === 404) {
          return new Response(null, {
            status: 404,
            headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
          })
        }
        return assetResponse
      }
      if (url.pathname.startsWith('/sample/')) {
        if (!await signedIn(request, reqEnv)) return json({ error: 'sign_in_required' }, 401)
        if (!previewFiles.has(url.pathname.slice('/sample/'.length))) return json({ error: 'asset_missing' }, 404)
        const media = await reqEnv.ASSETS.fetch(request)
        const headers = new Headers(media.headers)
        headers.set('Cache-Control', 'private, no-store')
        return new Response(media.body, { status: media.status, headers })
      }
    }
    // Missing /assets/* requests that fall through Static Assets must never render SSR,
    // emit Set-Cookie, or receive an immutable cache header.
    if (url.pathname.startsWith('/assets/') && ['GET', 'HEAD'].includes(request.method)) {
      return new Response(null, {
        status: 404,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      })
    }
    const isDemoLocked = officialDemo || reqEnv.OFFICIAL_DEMO === 'true'
    const publicSiteConfig = ['GET', 'HEAD'].includes(request.method)
      ? await resolveRequestPublicSiteConfig(reqEnv, isDemoLocked)
      : undefined
    const viewAsSession = await resolveActiveViewAsSession(request, reqEnv).then(r => r.session, () => null)
    const viewAsBanner = viewAsSession ? viewAsBannerDto(viewAsSession) : null
    const response = await runWithWorkerRequestContext(
      request,
      reqEnv as unknown as Record<string, unknown>,
      () => handler.fetch(request),
      { publicSiteConfig, viewAs: viewAsBanner },
    )
    let servedDraftPreview = false
    const blogMatch = /^\/blog\/([^/]+)\/?$/.exec(url.pathname)
    if (blogMatch && ['GET', 'HEAD'].includes(request.method)) {
      let slug = blogMatch[1]!
      try { slug = decodeURIComponent(slug) } catch { /* Keep raw segment. */ }
      const isDraftPreview = url.searchParams.get('preview') === '1'
      let allowDraftPreview = false
      if (isDraftPreview) {
        const principal = await resolveAdminPrincipal(request, reqEnv, accounts)
        allowDraftPreview = Boolean(
          principal &&
          principal.kind !== 'admin_agent' &&
          ((principal.kind === 'human_owner' && principal.isEnvOwner) ||
            matchPermission('admin.blog.read', principal.capabilities)),
        )
      }
      let exists = Boolean(marketingContent?.findBlogPost?.(slug))
      if (marketingContent?.resolveBlogPageSelection) {
        const selection = await marketingContent.resolveBlogPageSelection(
          slug,
          reqEnv as unknown as Record<string, unknown>,
          {
            locale: url.searchParams.get('lang') ?? undefined,
            allowDraftPreview,
            request,
          },
        )
        exists = isDraftPreview && allowDraftPreview ? selection.post !== null : selection.existsPublicly
      }
      servedDraftPreview = isDraftPreview
      if (!exists) {
        const headers = new Headers(response.headers)
        headers.set('X-Robots-Tag', 'noindex, nofollow')
        headers.set('Cache-Control', 'no-store')
        if (servedDraftPreview) headers.set('Vary', 'Cookie')
        return new Response(request.method === 'HEAD' ? null : response.body, { status: 404, headers })
      }
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (request.method === 'GET' && contentType.includes('text/html')) {
      const [overrides, resolvedPublicSiteConfig] = await Promise.all([
        isDemoLocked
          ? Promise.resolve<Awaited<ReturnType<typeof resolveRuntimeThemeOverrides>>>({})
          : resolveRuntimeThemeOverrides(reqEnv as unknown as Record<string, unknown>, { officialDemo: false }),
        publicSiteConfig ? Promise.resolve(publicSiteConfig) : resolveRequestPublicSiteConfig(reqEnv, isDemoLocked),
      ])
      let html = await response.text()
      if (!isDemoLocked && (overrides.preset || overrides.mode)) {
        html = injectRuntimeThemeIntoHtml(html, overrides, siteTheme, false)
      }
      html = injectPublicSiteConfigIntoHtml(html, resolvedPublicSiteConfig)
      html = injectViewAsBannerIntoHtml(html, viewAsBanner)
      const headers = new Headers(response.headers)
      headers.delete('content-length')
      if (servedDraftPreview || viewAsBanner) {
        headers.set('Cache-Control', 'private, no-store')
        headers.set('Vary', 'Cookie')
        headers.set('X-Robots-Tag', 'noindex, nofollow')
      }
      return new Response(html, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    if (servedDraftPreview) {
      const headers = new Headers(response.headers)
      headers.set('Cache-Control', 'private, no-store')
      headers.set('Vary', 'Cookie')
      headers.set('X-Robots-Tag', 'noindex, nofollow')
      return new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    return response
  },
}

const pipeline = composeWorkerPipeline<Env>(baseWorker, getStarterModules())

function sanitizeAssetResponse(pathname: string, response: Response): Response {
  if (!pathname.startsWith('/assets/')) return response
  if (!response.headers.has('set-cookie') && response.status !== 404) return response
  const headers = new Headers(response.headers)
  headers.delete('set-cookie')
  if (response.status === 404) {
    headers.set('Cache-Control', 'no-store')
    headers.set('X-Content-Type-Options', 'nosniff')
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

export default {
  async fetch(request: Request, env: Env, ctx?: unknown) {
    const pathname = new URL(request.url).pathname
    const waitUntil =
      ctx && typeof ctx === 'object' && 'waitUntil' in ctx && typeof (ctx as { waitUntil?: unknown }).waitUntil === 'function'
        ? (promise: Promise<unknown>) => (ctx as { waitUntil: (p: Promise<unknown>) => void }).waitUntil(promise)
        : undefined
    const response = await withViewAsGuard(request, env, () => pipeline.fetch(request, env, ctx), waitUntil)
    return withBaselineSecurityHeaders(sanitizeAssetResponse(pathname, response))
  },
  ...(pipeline.queue ? { queue: (batch: unknown, env: Env, ctx?: unknown) => pipeline.queue!(batch, env, ctx) } : {}),
  ...(pipeline.scheduled
    ? { scheduled: (controller: unknown, env: Env, ctx?: unknown) => pipeline.scheduled!(controller, env, ctx) }
    : {}),
}
