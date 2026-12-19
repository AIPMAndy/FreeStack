export interface SiteSeoConfig {
  siteName?: string
  title?: string
  description?: string
  siteUrl?: string
  localePaths?: Record<string, string[]>
  ogImage?: string
  twitterCard?: 'summary' | 'summary_large_image'
}

export interface RobotsFlags {
  officialDemo?: boolean
  testProtection?: boolean
}

export interface PageMetaInput {
  title: string
  description?: string
  siteName?: string
  siteUrl?: string
  requestOrigin?: string
  canonicalPath?: string
  ogImage?: string
  ogType?: 'website' | 'article'
  twitterCard?: 'summary' | 'summary_large_image'
  robots?: RobotsFlags
  noindex?: boolean
}

export interface SitemapAlternate {
  hreflang: string
  href: string
}

export interface SitemapEntry {
  path: string
  lastmod?: string
  changefreq?: 'daily' | 'weekly' | 'monthly' | 'yearly'
  priority?: string
  alternates?: readonly SitemapAlternate[]
  hreflang?: string
}

type RequestOriginReader = () => string | undefined
let serverRequestOriginReader: RequestOriginReader | null = null

/**
 * Composition-root hook registered by the Worker server so head builders can
 * fall back to the current safe request origin without importing node:async_hooks
 * into browser route bundles.
 */
export function setServerRequestOriginProvider(reader: RequestOriginReader | null): void {
  serverRequestOriginReader = reader
}

export function resolveHeadOrigin(siteUrl?: string | null, requestOrigin?: string | null): string | null {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return normalizeOrigin(siteUrl) ?? normalizeOrigin(requestOrigin) ?? normalizeOrigin(window.location.origin)
  }
  return normalizeOrigin(siteUrl) ?? normalizeOrigin(requestOrigin) ?? normalizeOrigin(serverRequestOriginReader?.())
}

export function shouldNoIndex(flags?: RobotsFlags): boolean {
  return flags?.officialDemo === true || flags?.testProtection === true
}

export function robotsDirective(flags?: RobotsFlags, forceNoIndex = false): 'noindex, nofollow' | 'index, follow' {
  return forceNoIndex || shouldNoIndex(flags) ? 'noindex, nofollow' : 'index, follow'
}

export function normalizeOrigin(raw?: string | null): string | null {
  if (!raw?.trim()) return null
  const value = raw.trim().replace(/\/+$/, '')
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) return null
    return url.origin
  } catch {
    return null
  }
}

export function resolvePublicOrigin(options: {
  siteUrl?: string
  analyticsDomain?: string
  requestOrigin: string
}): string {
  return (
    normalizeOrigin(options.siteUrl) ??
    normalizeOrigin(options.analyticsDomain) ??
    options.requestOrigin.replace(/\/+$/, '')
  )
}

function absoluteUrl(origin: string | null, pathOrUrl?: string): string | undefined {
  if (!pathOrUrl) return undefined
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl
  if (!origin) return undefined
  const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`
  return origin + path
}

export function buildHeadMeta(input: PageMetaInput) {
  const origin = resolveHeadOrigin(input.siteUrl, input.requestOrigin)
  const canonicalUrl = input.noindex || !input.canonicalPath
    ? undefined
    : absoluteUrl(origin, input.canonicalPath)
  const imageUrl = absoluteUrl(origin, input.ogImage) ?? input.ogImage
  const description = input.description?.trim()
  const siteName = input.siteName?.trim() || input.title
  const card = input.twitterCard ?? 'summary_large_image'
  const ogType = input.ogType ?? 'website'

  const meta: Array<Record<string, string>> = [
    { name: 'robots', content: robotsDirective(input.robots, input.noindex === true) },
    { title: input.title },
    ...(description ? [{ name: 'description', content: description }] : []),
    { property: 'og:type', content: ogType },
    { property: 'og:site_name', content: siteName },
    { property: 'og:title', content: input.title },
    ...(description ? [{ property: 'og:description', content: description }] : []),
    ...(canonicalUrl ? [{ property: 'og:url', content: canonicalUrl }] : []),
    ...(imageUrl ? [{ property: 'og:image', content: imageUrl }] : []),
    { name: 'twitter:card', content: card },
    { name: 'twitter:title', content: input.title },
    ...(description ? [{ name: 'twitter:description', content: description }] : []),
    ...(imageUrl ? [{ name: 'twitter:image', content: imageUrl }] : []),
  ]

  const links: Array<Record<string, string>> = canonicalUrl
    ? [{ rel: 'canonical', href: canonicalUrl }]
    : []

  return { meta, links }
}

export function renderRobotsTxt(origin: string, flags?: RobotsFlags): string {
  if (shouldNoIndex(flags)) {
    return 'User-agent: *\nDisallow: /\n'
  }
  const cleanOrigin = origin.replace(/\/+$/, '')
  const nonDefaultLocales = ['zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt']
  const localePrivateDisallows = nonDefaultLocales.flatMap(code => [
    `Disallow: /${code}/admin`,
    `Disallow: /${code}/account`,
    `Disallow: /${code}/starter-owner`,
    `Disallow: /${code}/owner/directory`,
    `Disallow: /${code}/api/`,
  ])
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /admin',
    'Disallow: /account',
    'Disallow: /starter-owner',
    'Disallow: /owner/directory',
    ...localePrivateDisallows,
    '',
    `Sitemap: ${cleanOrigin}/sitemap.xml`,
    '',
  ].join('\n')
}

function cleanMarkdownLine(value: string, maxLength = 220): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').replace(/\]/g, ')').trim().slice(0, maxLength)
}

/**
 * Renders an llms.txt directory for agents describing the site's public
 * pages and published blog index using absolute URLs on the resolved origin.
 */
export function renderLlmsTxt(input: {
  origin: string
  brandName: string
  description?: string
  pages: ReadonlyArray<{ title: string; path: string; description?: string }>
  posts?: ReadonlyArray<{ slug: string; title: string; summary?: string; lang?: string }>
}): string {
  const origin = input.origin.replace(/\/+$/, '')
  const lines = [`# ${cleanMarkdownLine(input.brandName, 100) || 'Site'}`, '']
  if (input.description?.trim()) {
    lines.push(`> ${cleanMarkdownLine(input.description, 300)}`, '')
  }
  lines.push('## Core pages', '')
  const seenPaths = new Set<string>()
  for (const page of input.pages) {
    if (!page.path.startsWith('/') || seenPaths.has(page.path)) continue
    seenPaths.add(page.path)
    const desc = page.description?.trim() ? `: ${cleanMarkdownLine(page.description)}` : ''
    lines.push(`- [${cleanMarkdownLine(page.title, 100)}](${origin}${page.path})${desc}`)
  }
  if (input.posts && input.posts.length > 0) {
    lines.push('', '## Blog', '')
    for (const post of input.posts.slice(0, 200)) {
      if (!post.slug) continue
      const suffix = post.lang && post.lang !== 'en' ? `?lang=${encodeURIComponent(post.lang)}` : ''
      const url = `${origin}/blog/${encodeURIComponent(post.slug)}${suffix}`
      const desc = post.summary?.trim() ? `: ${cleanMarkdownLine(post.summary)}` : ''
      lines.push(`- [${cleanMarkdownLine(post.title || post.slug, 140)}](${url})${desc}`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

export function renderSitemapXml(origin: string, entries: SitemapEntry[]): string {
  const cleanOrigin = origin.replace(/\/+$/, '')
  const seen = new Set<string>()
  const rows: string[] = []
  const absolutize = (href: string) => (href.startsWith('http://') || href.startsWith('https://') ? href : cleanOrigin + (href.startsWith('/') ? href : '/' + href))
  for (const entry of entries) {
    const normalizedPath = entry.path.startsWith('/') ? entry.path : `/${entry.path}`
    if (seen.has(normalizedPath)) continue
    seen.add(normalizedPath)
    const absoluteLoc = cleanOrigin + normalizedPath
    const loc = escapeXml(absoluteLoc)
    const parts = [`    <loc>${loc}</loc>`]
    if (entry.lastmod) parts.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`)
    if (entry.changefreq) parts.push(`    <changefreq>${escapeXml(entry.changefreq)}</changefreq>`)
    if (entry.priority) parts.push(`    <priority>${escapeXml(entry.priority)}</priority>`)

    const links: Array<{ hreflang: string; href: string }> = []
    if (entry.alternates && entry.alternates.length > 0) {
      const used = new Set<string>()
      for (const alt of entry.alternates) {
        if (!alt.hreflang || !alt.href || used.has(alt.hreflang)) continue
        used.add(alt.hreflang)
        links.push({ hreflang: alt.hreflang, href: absolutize(alt.href) })
      }
      if (!used.has('x-default')) {
        links.push({ hreflang: 'x-default', href: absoluteLoc })
      }
    } else {
      links.push({ hreflang: entry.hreflang || 'en', href: absoluteLoc })
      links.push({ hreflang: 'x-default', href: absoluteLoc })
    }
    for (const link of links) {
      parts.push(`    <xhtml:link rel="alternate" hreflang="${escapeXml(link.hreflang)}" href="${escapeXml(link.href)}" />`)
    }
    rows.push(`  <url>\n${parts.join('\n')}\n  </url>`)
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...rows,
    '</urlset>',
    '',
  ].join('\n')
}
