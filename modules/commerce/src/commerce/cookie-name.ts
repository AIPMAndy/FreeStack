export interface CookiePrefixEnv {
  COMMERCE_COOKIE_PREFIX?: string
}

const DEFAULT_STARTER_NAME = 'freestack'
const LEGACY_STARTER_NAMES = new Set(['a7s-builder', 'a7s-starter'])
const SAFE_PREFIX_RE = /^[a-z][a-z0-9_-]{0,23}$/

let configuredProjectName = ''

export function setDefaultCookieProjectName(name: string): void {
  configuredProjectName = typeof name === 'string' ? name.trim() : ''
}

function activeProjectName(): string {
  if (configuredProjectName) return configuredProjectName
  const globalName = (globalThis as { __FREESTACK_STARTER_NAME__?: unknown }).__FREESTACK_STARTER_NAME__
  return typeof globalName === 'string' && globalName.trim() ? globalName.trim() : DEFAULT_STARTER_NAME
}

function sanitizeCookiePrefix(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/g, '')
    .slice(0, 24)
  return SAFE_PREFIX_RE.test(cleaned) ? cleaned : ''
}

function isLocalLoopback(url?: URL | null): boolean {
  if (!url) return false
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

/**
 * Resolves the cookie namespace prefix:
 * 1) Explicit `COMMERCE_COOKIE_PREFIX` always takes precedence (synced with `admin/auth.ts`).
 * 2) In local dev on localhost/127.0.0.1, derives a short project-specific prefix from
 *    `starter.name` when customized so multiple local starters do not clobber each other's sessions.
 * 3) Falls back to `starter` for production compatibility (`starter_account`).
 */
export function resolveCookiePrefix(env?: CookiePrefixEnv, url?: URL | null, projectName: string = activeProjectName()): string {
  const explicit = sanitizeCookiePrefix(env?.COMMERCE_COOKIE_PREFIX)
  if (explicit) return explicit
  if (isLocalLoopback(url)) {
    const normalizedName = projectName.trim().toLowerCase()
    if (normalizedName && normalizedName !== DEFAULT_STARTER_NAME && !LEGACY_STARTER_NAMES.has(normalizedName)) {
      const derived = sanitizeCookiePrefix(normalizedName.replace(/-/g, '_'))
      if (derived && derived !== 'starter') return derived
    }
  }
  return 'starter'
}

export function sessionCookieName(env?: CookiePrefixEnv, url?: URL | null, projectName?: string): string {
  return `${resolveCookiePrefix(env, url, projectName)}_account`
}

export function candidateSessionCookieNames(env?: CookiePrefixEnv, url?: URL | null, projectName?: string): string[] {
  const primary = sessionCookieName(env, url, projectName)
  return primary === 'starter_account' ? ['starter_account'] : [primary, 'starter_account']
}

export function oauthBindingCookieName(env?: CookiePrefixEnv): string {
  const explicit = sanitizeCookiePrefix(env?.COMMERCE_COOKIE_PREFIX)
  return explicit ? `__Host-${explicit}_signin` : '__Host-starter_signin'
}

export function oneTapBindingCookieName(env?: CookiePrefixEnv): string {
  const explicit = sanitizeCookiePrefix(env?.COMMERCE_COOKIE_PREFIX)
  return explicit ? `__Host-${explicit}_one_tap` : '__Host-starter_one_tap'
}
