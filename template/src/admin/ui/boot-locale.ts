/**
 * Pure, dependency-free Admin locale resolution shared by server SSR and client hydration.
 * Priority: explicit `?lang` -> `freestack_admin_locale` cookie -> site defaultLocale -> document/Accept-Language -> 'en'.
 */
export type AdminBootLocale = 'en' | 'zh'

export const ADMIN_LOCALE_COOKIE = 'freestack_admin_locale'
export const ADMIN_LOCALE_STORAGE_KEY = 'freestack.admin.locale'

export function normalizeBootAdminLocale(raw: unknown): AdminBootLocale | null {
  if (typeof raw !== 'string') return null
  const lower = raw.trim().toLowerCase()
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh'
  if (lower === 'en' || lower.startsWith('en-')) return 'en'
  return null
}

export function readCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null
  const prefix = `${name}=`
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length))
      } catch {
        return null
      }
    }
  }
  return null
}

function localeFromAcceptLanguage(header: string | null | undefined): AdminBootLocale | null {
  if (!header) return null
  for (const part of header.split(',')) {
    const tag = part.split(';')[0]?.trim().toLowerCase() ?? ''
    if (tag === 'zh' || tag.startsWith('zh-')) return 'zh'
    if (tag === 'en' || tag.startsWith('en-')) return 'en'
  }
  return null
}

export function resolveAdminBootLocale(options: {
  readonly pathname?: string
  readonly search?: string | null
  readonly cookieHeader?: string | null
  readonly acceptLanguage?: string | null
  readonly documentLang?: string | null
  readonly defaultLocale?: string | null
}): AdminBootLocale {
  const rawSearch = options.search ?? ''
  const params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch)
  const queryLocale = normalizeBootAdminLocale(params.get('lang'))
  if (queryLocale) return queryLocale

  const cookieLocale = normalizeBootAdminLocale(readCookieValue(options.cookieHeader, ADMIN_LOCALE_COOKIE))
  if (cookieLocale) return cookieLocale

  const siteDefault = normalizeBootAdminLocale(options.defaultLocale)
  if (siteDefault) return siteDefault

  const docLocale = normalizeBootAdminLocale(options.documentLang)
  if (docLocale) return docLocale

  const headerLocale = localeFromAcceptLanguage(options.acceptLanguage)
  if (headerLocale) return headerLocale

  return 'en'
}

let serverAdminLocaleReader: (() => AdminBootLocale | null | undefined) | null = null

/**
 * Registers the server-only AsyncLocalStorage reader (called by server.ts) without importing
 * node:async_hooks into browser bundles, keeping SSR and first client render identical.
 */
export function setServerAdminLocaleReader(
  reader: (() => AdminBootLocale | null | undefined) | null,
): void {
  serverAdminLocaleReader = reader
}

export function readHydratedAdminLocale(fallback: AdminBootLocale = 'en'): AdminBootLocale {
  if (typeof document === 'undefined') {
    return normalizeBootAdminLocale(serverAdminLocaleReader?.()) ?? fallback
  }
  return normalizeBootAdminLocale(document.documentElement.dataset.adminLocale) ?? fallback
}

export function injectAdminLocaleIntoHtml(html: string, locale: AdminBootLocale): string {
  const htmlLang = locale === 'zh' ? 'zh-CN' : 'en'
  const match = /<html\b([^>]*)>/i.exec(html)
  if (!match) return html
  let attrs = match[1] ?? ''
  if (/\blang="[^"]*"/i.test(attrs)) attrs = attrs.replace(/\blang="[^"]*"/i, `lang="${htmlLang}"`)
  else attrs += ` lang="${htmlLang}"`
  if (/\bdata-admin-locale="[^"]*"/i.test(attrs)) {
    attrs = attrs.replace(/\bdata-admin-locale="[^"]*"/i, `data-admin-locale="${locale}"`)
  } else {
    attrs += ` data-admin-locale="${locale}"`
  }
  return html.slice(0, match.index) + `<html${attrs}>` + html.slice(match.index + match[0].length)
}
