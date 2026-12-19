import { safeEmbedSetting } from './embed-ids.ts'
import type { D1DatabaseLike } from './runtime-config.ts'

export type SupportChatProvider = 'none' | 'crisp' | 'tawk'

/**
 * Strictly public-safe runtime site configuration hydrated from SSR and `/api/config`.
 * Never includes private secrets, API keys, or internal infrastructure identifiers.
 */
export interface PublicSiteConfig {
  readonly brandName: string
  readonly brandLogoUrl: string | null
  readonly siteTitle: string
  readonly siteSubtitle: string
  readonly supportEmail: string | null
  readonly supportChatProvider: SupportChatProvider
  readonly crispWebsiteId: string | null
  readonly tawkPropertyId: string | null
  readonly tawkWidgetId: string | null
  readonly redeemEnabled: boolean
  readonly defaultLocale: string
}

export const PUBLIC_CONFIG_SCRIPT_ID = '__a7s_public_config__'

export const DEFAULT_PUBLIC_SITE_CONFIG: PublicSiteConfig = {
  brandName: 'Launch Studio',
  brandLogoUrl: null,
  siteTitle: 'Launch Studio',
  siteSubtitle: 'One sentence in. A poster, narrated 15-second film, and launch kit out.',
  supportEmail: null,
  supportChatProvider: 'none',
  crispWebsiteId: null,
  tawkPropertyId: null,
  tawkWidgetId: null,
  redeemEnabled: false,
  defaultLocale: 'en',
}

const PUBLIC_DB_KEYS = [
  'BRAND_NAME',
  'BRAND_LOGO_URL',
  'SITE_TITLE',
  'SITE_SUBTITLE',
  'SUPPORT_EMAIL',
  'SUPPORT_CHAT_PROVIDER',
  'CRISP_WEBSITE_ID',
  'TAWK_PROPERTY_ID',
  'TAWK_WIDGET_ID',
  'COMMERCE_REDEEM_ENABLED',
  'DEFAULT_LOCALE',
] as const

interface CachedPublicConfig {
  expiresAt: number
  values?: Record<string, string>
  inflight?: Promise<Record<string, string>>
}

const dbConfigCache = new WeakMap<object, CachedPublicConfig>()
const NEGATIVE_TABLE_CACHE_TTL_MS = 20_000

function isMissingRuntimeConfigTable(error: unknown): boolean {
  return error instanceof Error && /no such table:\s*(?:main\.)?starter_runtime_config/i.test(error.message)
}

export function invalidatePublicSiteConfigCache(db?: D1DatabaseLike | null): void {
  if (!db) return
  dbConfigCache.delete(db)
}

function sanitizeSafeLogoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return null
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    return parsed.href
  } catch {
    return null
  }
}

function sanitizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().slice(0, 254)
  return /^[^@\s<>"']+@[^@\s<>"']+\.[^@\s<>"']+$/.test(trimmed) ? trimmed : null
}

function sanitizeText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen)
  return cleaned || null
}

async function readDbPublicSnapshot(
  db: D1DatabaseLike,
  ttlMs: number,
  nowMs: () => number,
): Promise<Record<string, string>> {
  const now = nowMs()
  const cached = dbConfigCache.get(db)
  if (cached) {
    if (cached.values && cached.expiresAt > now) return cached.values
    if (cached.inflight) return cached.inflight
  }

  let inflight: Promise<Record<string, string>> | undefined
  inflight = (async () => {
    try {
      const placeholders = PUBLIC_DB_KEYS.map(() => '?').join(', ')
      const res = await db
        .prepare(`SELECT key, value FROM starter_runtime_config WHERE key IN (${placeholders}) AND encrypted = 0`)
        .bind(...PUBLIC_DB_KEYS)
        .all<{ key: string; value: string }>()
      const values: Record<string, string> = {}
      for (const row of res.results) {
        if (typeof row.value === 'string' && row.value.trim()) {
          values[row.key] = row.value.trim()
        }
      }
      dbConfigCache.set(db, { expiresAt: nowMs() + ttlMs, values })
      return values
    } catch (error) {
      if (isMissingRuntimeConfigTable(error)) {
        const empty: Record<string, string> = {}
        dbConfigCache.set(db, { expiresAt: nowMs() + NEGATIVE_TABLE_CACHE_TTL_MS, values: empty })
        return empty
      }
      const current = dbConfigCache.get(db)
      if (current?.inflight === inflight) dbConfigCache.delete(db)
      return {}
    }
  })()

  dbConfigCache.set(db, { expiresAt: Number.POSITIVE_INFINITY, inflight })
  return inflight
}

export async function resolvePublicSiteConfig(
  env: Record<string, unknown>,
  options: {
    officialDemo?: boolean
    fallbackTitle?: string
    fallbackSubtitle?: string
    ttlMs?: number
    nowMs?: () => number
  } = {},
): Promise<PublicSiteConfig> {
  const fallbackTitle = sanitizeText(options.fallbackTitle, 120) ?? DEFAULT_PUBLIC_SITE_CONFIG.siteTitle
  const fallbackSubtitle = sanitizeText(options.fallbackSubtitle, 240) ?? DEFAULT_PUBLIC_SITE_CONFIG.siteSubtitle

  if (options.officialDemo || env.OFFICIAL_DEMO === 'true') {
    return {
      ...DEFAULT_PUBLIC_SITE_CONFIG,
      brandName: 'FreeStack',
      siteTitle: 'FreeStack',
      siteSubtitle: fallbackSubtitle,
    }
  }

  const ttlMs = Math.max(1_000, Math.min(options.ttlMs ?? 20_000, 60_000))
  const nowMs = options.nowMs ?? (() => Date.now())
  const db = (env.COMMERCE_DB ?? null) as D1DatabaseLike | null
  const dbValues = db && typeof db.prepare === 'function' ? await readDbPublicSnapshot(db, ttlMs, nowMs) : {}

  const pick = (key: string): string | undefined => {
    if (dbValues[key]) return dbValues[key]
    const raw = env[key]
    return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
  }

  const brandName = sanitizeText(pick('BRAND_NAME'), 80) ?? fallbackTitle
  const siteTitle = sanitizeText(pick('SITE_TITLE'), 120) ?? brandName
  const siteSubtitle = sanitizeText(pick('SITE_SUBTITLE'), 240) ?? fallbackSubtitle
  const brandLogoUrl = sanitizeSafeLogoUrl(pick('BRAND_LOGO_URL'))
  const supportEmail = sanitizeEmail(pick('SUPPORT_EMAIL'))
  const rawProvider = (pick('SUPPORT_CHAT_PROVIDER') ?? 'none').toLowerCase()
  const crispWebsiteId = safeEmbedSetting('crisp', pick('CRISP_WEBSITE_ID'))
  const rawTawkCombined = pick('TAWK_PROPERTY_ID')
  const rawTawkWidget = pick('TAWK_WIDGET_ID')
  const tawkPropertyId = safeEmbedSetting(
    'tawk',
    rawTawkCombined?.includes('/')
      ? rawTawkCombined
      : rawTawkCombined && rawTawkWidget
        ? `${rawTawkCombined}/${rawTawkWidget}`
        : rawTawkCombined,
  )

  let supportChatProvider: SupportChatProvider = 'none'
  if (rawProvider === 'crisp' && crispWebsiteId) {
    supportChatProvider = 'crisp'
  } else if (rawProvider === 'tawk' && tawkPropertyId) {
    supportChatProvider = 'tawk'
  } else if (rawProvider === 'none') {
    supportChatProvider = 'none'
  } else if (crispWebsiteId) {
    supportChatProvider = 'crisp'
  } else if (tawkPropertyId) {
    supportChatProvider = 'tawk'
  }

  const defaultLocale = sanitizeText(pick('DEFAULT_LOCALE'), 8)?.toLowerCase() ?? 'en'
  const redeemEnabled = pick('COMMERCE_REDEEM_ENABLED') === 'true'

  return {
    brandName,
    brandLogoUrl,
    siteTitle,
    siteSubtitle,
    supportEmail,
    supportChatProvider,
    crispWebsiteId,
    tawkPropertyId,
    tawkWidgetId: null,
    redeemEnabled,
    defaultLocale,
  }
}

function safeJsonForScriptTag(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
}

/**
 * Injects the serialized `PublicSiteConfig` JSON safely into `<head>` during SSR
 * so client hydration immediately renders the site owner's brand name/logo with zero flicker.
 */
export function injectPublicSiteConfigIntoHtml(html: string, config: PublicSiteConfig): string {
  const scriptTag = `<script id="${PUBLIC_CONFIG_SCRIPT_ID}" type="application/json">${safeJsonForScriptTag(config)}</script>`
  const existingRe = new RegExp(`<script\\s+id="${PUBLIC_CONFIG_SCRIPT_ID}"[^>]*>[\\s\\S]*?<\\/script>`, 'i')
  if (existingRe.test(html)) {
    return html.replace(existingRe, scriptTag)
  }
  const headCloseIdx = html.search(/<\/head>/i)
  if (headCloseIdx < 0) return html
  return `${html.slice(0, headCloseIdx)}${scriptTag}${html.slice(headCloseIdx)}`
}

let serverPublicConfigReader: (() => PublicSiteConfig | undefined) | null = null

/**
 * Registers a server-side per-request reader (backed by AsyncLocalStorage in `server.ts`)
 * without coupling browser bundles to `node:async_hooks`, ensuring SSR and first-frame
 * client hydration render identical brand metadata with zero React hydration mismatch.
 */
export function setServerPublicConfigReader(reader: (() => PublicSiteConfig | undefined) | null): void {
  serverPublicConfigReader = reader
}

export function readHydratedPublicSiteConfig(fallback: PublicSiteConfig = DEFAULT_PUBLIC_SITE_CONFIG): PublicSiteConfig {
  if (typeof document === 'undefined') {
    return serverPublicConfigReader?.() ?? fallback
  }
  try {
    const el = document.getElementById(PUBLIC_CONFIG_SCRIPT_ID)
    if (!el?.textContent) return fallback
    const parsed = JSON.parse(el.textContent) as Partial<PublicSiteConfig>
    if (!parsed || typeof parsed !== 'object') return fallback
    return {
      ...fallback,
      ...parsed,
      brandName: sanitizeText(parsed.brandName, 80) ?? fallback.brandName,
      siteTitle: sanitizeText(parsed.siteTitle, 120) ?? fallback.siteTitle,
      siteSubtitle: sanitizeText(parsed.siteSubtitle, 240) ?? fallback.siteSubtitle,
      brandLogoUrl: sanitizeSafeLogoUrl(parsed.brandLogoUrl),
      supportEmail: sanitizeEmail(parsed.supportEmail),
      crispWebsiteId: safeEmbedSetting('crisp', parsed.crispWebsiteId),
      tawkPropertyId: safeEmbedSetting('tawk', parsed.tawkPropertyId),
      tawkWidgetId: null,
      redeemEnabled: Boolean(parsed.redeemEnabled),
    }
  } catch {
    return fallback
  }
}
