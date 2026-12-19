import { languageNames, type Locale } from './i18n'
import { siteSeo } from './studio/site'

// Only static public pages with localized copy can opt in. A translated header
// does not imply a translation of an article, changelog, or private workspace.
const pages = new Set(['/', '/landing', '/pricing', '/waitlist', '/privacy', '/terms', '/refund'])
const locales = Object.keys(languageNames) as Locale[]
// Additive installs can retain a site.ts typed against an older SiteSeoConfig.
const configured = 'localePaths' in siteSeo ? siteSeo.localePaths as Record<string, string[]> | undefined : undefined
const byPath = new Map<string, Locale[]>()
for (const path of pages) {
  const list = configured?.[path]
  if (!Array.isArray(list)) continue
  const others = locales.filter(code => code !== 'en' && list.includes(code))
  if (others.length) byPath.set(path, ['en', ...others])
}

export function pageLocales(path: string) {
  return byPath.get(path)
}

export function publicHref(path: string, locale: Locale) {
  if (!pageLocales(path)?.includes(locale)) return path + '?lang=' + locale
  if (locale === 'en') return path
  return '/' + locale + (path === '/' ? '' : path)
}

function page(url: URL) {
  const path = url.pathname.replace(/\/$/, '') || '/'
  if (byPath.has(path)) return { path, prefix: undefined }
  const match = /^\/([a-z]{2})(\/.*)?$/.exec(path)
  if (!match) return
  const prefix = match[1] as Locale
  const base = match[2] || '/'
  if (pageLocales(base)?.includes(prefix)) return { path: base, prefix }
}

function queryLocale(url: URL) {
  const code = url.searchParams.get('lang')?.trim().toLowerCase().split('-')[0]
  return code && Object.hasOwn(languageNames, code) ? code as Locale : undefined
}

// Explicit paths (including the English default) win over Accept-Language and storage.
export function publicLocale(url: URL) {
  const route = page(url)
  if (route) return route.prefix ?? queryLocale(url) ?? 'en'
}

// Editing URL.searchParams also normalizes unrelated values (e.g. %20 to +).
// Only remove the language field, preserving raw keys, order and encoding.
function writeQueryLocale(url: URL, locale?: Locale) {
  const fields = url.search ? url.search.slice(1).split('&') : []
  const kept = fields.filter(field => !new URLSearchParams('?' + field).has('lang'))
  if (locale) kept.push('lang=' + locale)
  url.search = kept.length ? '?' + kept.join('&') : ''
}

function setLocale(url: URL, path: string, locale: Locale) {
  if (pageLocales(path)?.includes(locale)) {
    url.pathname = publicHref(path, locale)
    if (url.searchParams.has('lang')) writeQueryLocale(url)
  } else {
    // Keep existing query-only language options out of the advertised set.
    url.pathname = path
    writeQueryLocale(url, locale)
  }
  return url
}

export function switchPublicLocale(locale: Locale) {
  const url = new URL(window.location.href)
  const route = page(url)
  if (!route) return false
  try { window.localStorage.setItem('starter.language', locale) } catch { /* Optional preference. */ }
  window.location.assign(setLocale(url, route.path, locale))
  return true
}

// Keep the generated file routes locale-free. Router output and HTTP redirects
// use exactly the same mapping, preserving other search parameters and fragments.
function output({ url }: { url: URL }) {
  const route = page(url)
  if (!route) return url
  const locale = route.prefix ?? queryLocale(url) ?? 'en'
  if (!pageLocales(route.path)?.includes(locale)) return url
  return setLocale(url, route.path, locale)
}

export const localeRewrite = byPath.size ? {
  input({ url }: { url: URL }) {
    const route = page(url)
    if (route?.prefix) {
      url.pathname = route.path
      writeQueryLocale(url, route.prefix)
    }
    return url
  },
  output,
} : undefined

export function localeRedirect(url: URL) {
  if (!localeRewrite || !page(url)) return
  const target = output({ url: new URL(url) })
  if (url.href !== target.href) return target.pathname + target.search
}
