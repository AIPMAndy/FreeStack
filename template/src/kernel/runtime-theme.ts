import {
  buildThemeBootstrapScript,
  resolveInitialTheme,
  type RuntimeThemeOverrides,
  type SiteThemeConfig,
} from '../theme.ts'
import type { D1DatabaseLike } from './runtime-config.ts'

interface CachedDbTheme {
  expiresAt: number
  value?: { preset?: string; mode?: string }
  inflight?: Promise<{ preset?: string; mode?: string }>
}

const dbThemeCache = new WeakMap<object, CachedDbTheme>()
const NEGATIVE_TABLE_CACHE_TTL_MS = 20_000

const HEAD_BOOTSTRAP_SCRIPT_RE =
  /(<script\b[^>]*>)\s*\/\*a7s-theme\*\/(?:(?!<\/script>)[\s\S])*?\/\*a7s-theme\*\/\s*(<\/script>)/i

/**
 * Invalidate the short-TTL isolate cache immediately after Admin `/admin/settings`
 * updates `THEME_PRESET` or `THEME_MODE`.
 */
export function invalidateRuntimeThemeCache(db?: D1DatabaseLike | null): void {
  if (!db) return
  dbThemeCache.delete(db)
}

async function readDbThemeSnapshot(
  db: D1DatabaseLike,
  ttlMs: number,
  nowMs: () => number,
): Promise<{ preset?: string; mode?: string }> {
  const now = nowMs()
  const cached = dbThemeCache.get(db)
  if (cached) {
    if (cached.value && cached.expiresAt > now) return cached.value
    if (cached.inflight) return cached.inflight
  }

  let inflight: Promise<{ preset?: string; mode?: string }> | undefined
  inflight = (async () => {
    try {
      const res = await db
        .prepare(
          "SELECT key, value FROM starter_runtime_config WHERE key IN ('THEME_PRESET', 'THEME_MODE') AND encrypted = 0",
        )
        .bind()
        .all<{ key: string; value: string }>()
      let preset: string | undefined
      let mode: string | undefined
      for (const row of res.results) {
        const val = typeof row.value === 'string' ? row.value.trim() : ''
        if (!val) continue
        if (row.key === 'THEME_PRESET') preset = val
        else if (row.key === 'THEME_MODE') mode = val
      }
      const value = { preset, mode }
      dbThemeCache.set(db, { expiresAt: nowMs() + ttlMs, value })
      return value
    } catch (error) {
      if (error instanceof Error && /no such table:\s*(?:main\.)?starter_runtime_config/i.test(error.message)) {
        const empty: { preset?: string; mode?: string } = {}
        dbThemeCache.set(db, { expiresAt: nowMs() + NEGATIVE_TABLE_CACHE_TTL_MS, value: empty })
        return empty
      }
      const current = dbThemeCache.get(db)
      if (current?.inflight === inflight) dbThemeCache.delete(db)
      // Never block SSR rendering if D1 is temporarily unreachable.
      return {}
    }
  })()

  dbThemeCache.set(db, { expiresAt: Number.POSITIVE_INFINITY, inflight })
  return inflight
}

/**
 * Resolve persisted runtime theme overrides (`THEME_PRESET` / `THEME_MODE`) from D1
 * `starter_runtime_config` (short 20s TTL, env-decoupled snapshot) with live per-request
 * Worker env fallback for non-officialDemo sites.
 * Gracefully degrades to `{}` when no D1 database or table exists (zero 500s on base sites).
 */
export async function resolveRuntimeThemeOverrides(
  env: Record<string, unknown>,
  options: { officialDemo?: boolean; ttlMs?: number; nowMs?: () => number } = {},
): Promise<RuntimeThemeOverrides> {
  if (options.officialDemo || env.OFFICIAL_DEMO === 'true') {
    return {}
  }

  const ttlMs = Math.max(1_000, Math.min(options.ttlMs ?? 20_000, 60_000))
  const nowMs = options.nowMs ?? (() => Date.now())

  let dbSnapshot: { preset?: string; mode?: string } = {}
  const db = (env.COMMERCE_DB ?? null) as D1DatabaseLike | null
  if (db && typeof db.prepare === 'function') {
    dbSnapshot = await readDbThemeSnapshot(db, ttlMs, nowMs)
  }

  const envPreset = typeof env.THEME_PRESET === 'string' ? env.THEME_PRESET.trim() : ''
  const envMode = typeof env.THEME_MODE === 'string' ? env.THEME_MODE.trim() : ''

  const overrides: RuntimeThemeOverrides = {}
  if (dbSnapshot.preset) overrides.preset = dbSnapshot.preset
  else if (envPreset) overrides.preset = envPreset

  if (dbSnapshot.mode) overrides.mode = dbSnapshot.mode
  else if (envMode) overrides.mode = envMode

  return overrides
}

/**
 * Zero-FOUC SSR HTML theme injection: updates `<html data-preset=... data-theme=...>`
 * and the marked inline `<script>` strictly inside `<head>` when D1/env runtime overrides
 * are active. Never touches meta tags, attributes, or body content, and leaves `officialDemo: true`
 * untouched (`editorial-paper`).
 */
export function injectRuntimeThemeIntoHtml(
  html: string,
  overrides: RuntimeThemeOverrides | undefined,
  baseConfig: SiteThemeConfig | undefined,
  officialDemo: boolean,
): string {
  if (officialDemo || (!overrides?.preset && !overrides?.mode)) {
    return html
  }

  const resolved = resolveInitialTheme(baseConfig, false, overrides)
  const nextScript = buildThemeBootstrapScript(resolved.preset, resolved.mode, false)

  const headCloseIdx = html.search(/<\/head>/i)
  const headPart = headCloseIdx >= 0 ? html.slice(0, headCloseIdx) : html
  const tailPart = headCloseIdx >= 0 ? html.slice(headCloseIdx) : ''

  let updatedHead = headPart.replace(/<html\b([^>]*)>/i, (_full, rawAttrs: string) => {
    let attrs = rawAttrs
    if (/\bdata-preset="[^"]*"/i.test(attrs)) {
      attrs = attrs.replace(/\bdata-preset="[^"]*"/i, `data-preset="${resolved.preset}"`)
    } else {
      attrs += ` data-preset="${resolved.preset}"`
    }

    const htmlScheme = resolved.htmlTheme ?? resolved.defaultPolarity
    if (/\bdata-theme="[^"]*"/i.test(attrs)) {
      attrs = attrs.replace(/\bdata-theme="[^"]*"/i, `data-theme="${htmlScheme}"`)
    } else {
      attrs += ` data-theme="${htmlScheme}"`
    }
    if (/\bdata-theme-mode="[^"]*"/i.test(attrs)) {
      attrs = attrs.replace(/\bdata-theme-mode="[^"]*"/i, `data-theme-mode="${resolved.mode}"`)
    } else {
      attrs += ` data-theme-mode="${resolved.mode}"`
    }
    return `<html${attrs}>`
  })

  updatedHead = updatedHead.replace(
    HEAD_BOOTSTRAP_SCRIPT_RE,
    (_match, openTag: string, closeTag: string) => `${openTag}${nextScript}${closeTag}`,
  )

  return updatedHead + tailPart
}
