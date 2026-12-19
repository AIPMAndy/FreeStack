export const sections = ['profile', 'sessions', 'credits', 'orders', 'teams', 'files', 'keys', 'access', 'delete-account', 'support'] as const
export const accountSubpaths = [
  '/account',
  '/account/profile',
  '/account/security',
  '/account/billing',
  '/account/credits',
  '/account/team',
  '/account/files',
  '/account/apikeys',
  '/account/redeem',
  '/account/support',
] as const

const LEGACY_ACCOUNT_SECTIONS: Readonly<Record<string, string>> = {
  profile: '/account/profile',
  sessions: '/account/security',
  orders: '/account/billing',
  credits: '/account/credits',
  teams: '/account/team',
  files: '/account/files',
  keys: '/account/apikeys',
  redeem: '/account/redeem',
  support: '/account/support',
  tickets: '/account/support',
  access: '/account',
  'delete-account': '/account/security',
}

const RETURN_LOCALES = new Set(['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt'])
const DEFAULT_RETURN_PATH = '/account'
const DUMMY_ORIGIN = 'https://return-target.invalid'
const DROP_QUERY_KEYS = new Set(['token', 'login', 'reset', 'verify-email', 'password', 'turnstiletoken', 'auth', 'returnto'])
const DROP_HASH_KEYS = new Set(['login', 'reset', 'verify-email'])

function cleanFragment(rawHash: string): string {
  const hash = rawHash.replace(/^#/, '')
  if (!hash) return ''
  if (hash.includes('=')) {
    const params = new URLSearchParams(hash)
    for (const key of Array.from(params.keys())) {
      if (DROP_HASH_KEYS.has(key.toLowerCase())) params.delete(key)
    }
    const value = params.toString()
    return value ? `#${value}` : ''
  }
  return /^[A-Za-z0-9_-]+$/.test(hash) ? `#${hash}` : ''
}

/**
 * Validates an internal relative return target and preserves safe query parameters
 * and fragments (such as SKU, redeem code, or invitation code). Strips embedded
 * one-time tokens and rejects cross-origin, protocol-relative, or backslash paths.
 */
export function destination(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_RETURN_PATH
  const raw = value.trim()
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\x00-\x1f\x7f]/.test(raw)) {
    return DEFAULT_RETURN_PATH
  }
  const rawPath = raw.split(/[?#]/, 1)[0] ?? ''
  if (/%2f|%5c/i.test(rawPath)) return DEFAULT_RETURN_PATH

  try {
    const url = new URL(raw, DUMMY_ORIGIN)
    if (url.origin !== DUMMY_ORIGIN) return DEFAULT_RETURN_PATH
    const pathname = url.pathname
    if (!pathname.startsWith('/') || pathname.startsWith('//') || pathname.includes('\\')) return DEFAULT_RETURN_PATH
    if (pathname === '/api' || pathname.startsWith('/api/') || pathname === '/sign-in') return DEFAULT_RETURN_PATH

    const query = new URLSearchParams()
    for (const [key, entry] of url.searchParams.entries()) {
      const lower = key.toLowerCase()
      if (DROP_QUERY_KEYS.has(lower)) continue
      if (lower === 'lang' && !RETURN_LOCALES.has(entry)) continue
      query.set(key, entry)
    }
    const search = query.toString()
    const hash = cleanFragment(url.hash)
    const result = `${pathname}${search ? `?${search}` : ''}${hash}`
    return result || DEFAULT_RETURN_PATH
  } catch {
    return DEFAULT_RETURN_PATH
  }
}

/**
 * Maps a validated return destination to a clean client URL with an explicit locale,
 * converting legacy `/account#section` anchors to their multi-page account routes.
 */
export function destinationWithLocale(value: unknown, lang: string): string {
  const safe = destination(value)
  const url = new URL(safe, DUMMY_ORIGIN)
  let pathname = url.pathname
  let hash = url.hash

  if (pathname === '/account' && hash.startsWith('#')) {
    const hashBody = hash.slice(1)
    const mapped = LEGACY_ACCOUNT_SECTIONS[hashBody]
    if (mapped) {
      pathname = mapped
      hash = ''
    } else if (hashBody.includes('=')) {
      const hashParams = new URLSearchParams(hashBody)
      const invite = hashParams.get('invite')
      if (invite) {
        pathname = '/account/team'
        hash = ''
        if (!url.searchParams.has('invite')) url.searchParams.set('invite', invite)
      }
    }
  }

  if (RETURN_LOCALES.has(lang)) url.searchParams.set('lang', lang)
  const search = url.searchParams.toString()
  return `${pathname}${search ? `?${search}` : ''}${hash}`
}

export function legacyAccountSectionPath(section: string): string | undefined {
  return LEGACY_ACCOUNT_SECTIONS[section]
}
