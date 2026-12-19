import { getWorkerRequest } from '../kernel/request-env'
import { parseMarkdownDocument, type MarkdownHeading } from './markdown'
import changelogSource from './content/changelog.md?raw'
import {
  buildSlugLocaleCandidates,
  formatReadingTime,
  normalizeBlogLocale,
  resolveBestLocaleVariant,
  type BlogVariantStatus,
} from './blog-merge'

export { formatReadingTime } from './blog-merge'

export interface BlogPost {
  slug: string
  title: string
  date: string
  updatedAt?: string
  lang: string
  summary: string
  readingTime: string
  readingMinutes: number
  tags: string[]
  coverImage?: string | null
  author?: string | null
  toc: MarkdownHeading[]
  source?: 'd1' | 'static'
  status?: BlogVariantStatus
  markdown?: string
  html: string
}

export interface ChangelogDocument {
  title: string
  subtitle: string
  html: string
}

export interface BlogPageSelection {
  post: BlogPost | null
  publicLocales: string[]
  requestedLocale: string
  isFallbackLocale: boolean
  existsPublicly: boolean
}

interface D1BlogRow {
  slug: string
  locale: string
  title: string
  summary: string
  body_markdown: string
  cover_url: string | null
  tags_json: string | null
  status: BlogVariantStatus
  author_id: string | null
  author_display_name?: string | null
  published_at: number | null
  created_at: number
  updated_at?: number
}

interface D1SitemapRow {
  slug: string
  locale: string
  status: BlogVariantStatus
  published_at: number | null
  created_at: number
  updated_at?: number
}

interface D1Like {
  prepare(sql: string): {
    bind(...params: unknown[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>
      all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
    }
  }
}

const rawBlogFiles = import.meta.glob('./content/blog/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

function safeCoverUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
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

function parseD1Tags(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim())
    }
  } catch {
    // Ignore malformed tags JSON.
  }
  return []
}

function formatBlogAuthor(displayName?: string | null, authorId?: string | null): string | null {
  const friendly = typeof displayName === 'string' ? displayName.trim() : ''
  if (friendly) return friendly
  const raw = typeof authorId === 'string' ? authorId.trim() : ''
  if (!raw) return null
  if (
    raw.includes(':') ||
    /^(?:usr|user|acct|owner|rbac|adm|agent)[_-]/i.test(raw) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
  ) {
    return null
  }
  return raw
}

function epochDate(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().slice(0, 10)
}

function mapD1RowToBlogPost(row: D1BlogRow): BlogPost {
  const parsed = parseMarkdownDocument(row.body_markdown, { headingIds: true })
  const epoch = Number(row.published_at ?? row.created_at ?? Math.floor(Date.now() / 1000))
  const lang = (row.locale || 'en').toLowerCase()
  return {
    slug: row.slug,
    title: row.title || row.slug,
    date: epochDate(epoch),
    ...(row.updated_at ? { updatedAt: epochDate(Number(row.updated_at)) } : {}),
    lang,
    summary: row.summary || '',
    readingMinutes: parsed.readingMinutes,
    readingTime: formatReadingTime(parsed.readingMinutes, lang),
    tags: parseD1Tags(row.tags_json),
    coverImage: safeCoverUrl(row.cover_url),
    author: formatBlogAuthor(row.author_display_name, row.author_id),
    toc: parsed.toc,
    source: 'd1',
    status: row.status,
    markdown: parsed.body,
    html: parsed.html,
  }
}

export function loadBlogPosts(): BlogPost[] {
  const posts: BlogPost[] = []
  for (const [path, raw] of Object.entries(rawBlogFiles)) {
    const parsed = parseMarkdownDocument(raw, { headingIds: true })
    const fallbackSlug = path.split('/').at(-1)?.replace(/\.md$/i, '') ?? 'post'
    const slug = parsed.frontmatter.slug || fallbackSlug
    const lang = (parsed.frontmatter.lang || 'en').toLowerCase()
    posts.push({
      slug,
      title: parsed.frontmatter.title || slug,
      date: parsed.frontmatter.date || '2026-01-01',
      lang,
      summary: parsed.frontmatter.summary || '',
      readingMinutes: parsed.readingMinutes,
      readingTime: parsed.frontmatter.readingTime || formatReadingTime(parsed.readingMinutes, lang),
      tags: (parsed.frontmatter.tags || '')
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean),
      coverImage: safeCoverUrl(parsed.frontmatter.cover || parsed.frontmatter.coverImage),
      author: parsed.frontmatter.author?.trim() || null,
      toc: parsed.toc,
      source: 'static',
      status: 'published',
      markdown: parsed.body,
      html: parsed.html,
    })
  }
  return posts.sort((a, b) => b.date.localeCompare(a.date))
}

export function findBlogPost(slug: string): BlogPost | undefined {
  return loadBlogPosts().find(post => post.slug === slug)
}

function groupStaticBySlug(posts: readonly BlogPost[]): Map<string, BlogPost[]> {
  const map = new Map<string, BlogPost[]>()
  for (const post of posts) {
    const list = map.get(post.slug) ?? []
    list.push(post)
    map.set(post.slug, list)
  }
  return map
}

function groupD1BySlug(rows: readonly D1BlogRow[]): Map<string, D1BlogRow[]> {
  const map = new Map<string, D1BlogRow[]>()
  for (const row of rows) {
    const list = map.get(row.slug) ?? []
    list.push(row)
    map.set(row.slug, list)
  }
  return map
}

function selectPostFromRows(
  staticPosts: readonly BlogPost[],
  d1Rows: readonly D1BlogRow[],
  options: { locale: string; defaultLocale: string; allowDraftPreview?: boolean },
): BlogPageSelection {
  const staticItems = staticPosts.map(post => ({ ...post, lang: normalizeBlogLocale(post.lang) }))
  const d1Items = d1Rows.map(row => {
    const post = mapD1RowToBlogPost(row)
    return { ...post, lang: normalizeBlogLocale(post.lang) }
  })
  const { publicCandidates, previewCandidates, publicLocales } = buildSlugLocaleCandidates(staticItems, d1Items, {
    allowDraftPreview: options.allowDraftPreview,
  })
  const pool = options.allowDraftPreview ? previewCandidates : publicCandidates
  const selected = resolveBestLocaleVariant(pool, options.locale, options.defaultLocale) ?? null
  return {
    post: selected ? { ...selected } : null,
    publicLocales,
    requestedLocale: options.locale,
    isFallbackLocale: Boolean(selected && normalizeBlogLocale(selected.lang) !== options.locale),
    existsPublicly: publicCandidates.length > 0,
  }
}

async function fetchAllD1RowsForList(env?: Record<string, unknown>): Promise<D1BlogRow[] | null> {
  const db = (env?.COMMERCE_DB ?? null) as D1Like | null
  if (!db || typeof db.prepare !== 'function') return null
  try {
    try {
      const res = await db
        .prepare(
          `SELECT b.slug, b.locale, b.title, b.summary, b.body_markdown, b.cover_url, b.tags_json, b.status,
                  b.author_id, p.display_name AS author_display_name, b.published_at, b.created_at, b.updated_at
             FROM starter_blog_posts b
             LEFT JOIN starter_preferences p
               ON p.user_id = CASE
                 WHEN instr(b.author_id, ':') > 0 THEN substr(b.author_id, instr(b.author_id, ':') + 1)
                 ELSE b.author_id
               END
            ORDER BY COALESCE(b.published_at, b.created_at) DESC, b.slug ASC, b.locale ASC
            LIMIT 2000`,
        )
        .bind()
        .all<D1BlogRow>()
      return res.results
    } catch {
      const res = await db
        .prepare(
          `SELECT slug, locale, title, summary, body_markdown, cover_url, tags_json, status, author_id,
                  published_at, created_at, updated_at
             FROM starter_blog_posts
            ORDER BY COALESCE(published_at, created_at) DESC, slug ASC, locale ASC
            LIMIT 2000`,
        )
        .bind()
        .all<D1BlogRow>()
      return res.results
    }
  } catch {
    return null
  }
}

const slugRowsCache = new WeakMap<Request, Map<string, Promise<D1BlogRow[] | null>>>()

async function fetchD1RowsForSlug(
  slug: string,
  env?: Record<string, unknown>,
  request?: Request,
): Promise<D1BlogRow[] | null> {
  let cacheScope = request
  if (!cacheScope) {
    try {
      cacheScope = getWorkerRequest()
    } catch {
      cacheScope = undefined
    }
  }
  let bucket: Map<string, Promise<D1BlogRow[] | null>> | undefined
  if (cacheScope) {
    bucket = slugRowsCache.get(cacheScope)
    if (!bucket) {
      bucket = new Map()
      slugRowsCache.set(cacheScope, bucket)
    }
    const cached = bucket.get(slug)
    if (cached) return cached
  }

  const work = (async () => {
    const db = (env?.COMMERCE_DB ?? null) as D1Like | null
    if (!db || typeof db.prepare !== 'function') return null
    try {
      try {
        const res = await db
          .prepare(
            `SELECT b.slug, b.locale, b.title, b.summary, b.body_markdown, b.cover_url, b.tags_json, b.status,
                    b.author_id, p.display_name AS author_display_name, b.published_at, b.created_at, b.updated_at
               FROM starter_blog_posts b
               LEFT JOIN starter_preferences p
                 ON p.user_id = CASE
                   WHEN instr(b.author_id, ':') > 0 THEN substr(b.author_id, instr(b.author_id, ':') + 1)
                   ELSE b.author_id
                 END
              WHERE b.slug = ?
              ORDER BY b.locale ASC
              LIMIT 32`,
          )
          .bind(slug)
          .all<D1BlogRow>()
        return res.results
      } catch {
        const res = await db
          .prepare(
            `SELECT slug, locale, title, summary, body_markdown, cover_url, tags_json, status, author_id,
                    published_at, created_at, updated_at
               FROM starter_blog_posts
              WHERE slug = ?
              ORDER BY locale ASC
              LIMIT 32`,
          )
          .bind(slug)
          .all<D1BlogRow>()
        return res.results
      }
    } catch {
      return null
    }
  })()

  if (bucket) bucket.set(slug, work)
  return work
}

/**
 * Loads public dual-source posts: one best-matching public variant per slug.
 * Uses deterministic locale fallback and never lets drafts unpublish static files.
 */
export async function loadMergedBlogPosts(
  env?: Record<string, unknown>,
  options?: { locale?: string; defaultLocale?: string },
): Promise<BlogPost[]> {
  const defaultLocale = options?.defaultLocale ?? 'en'
  const activeLocale = options?.locale ? normalizeBlogLocale(options.locale) : defaultLocale
  const staticBySlug = groupStaticBySlug(loadBlogPosts())
  const d1Rows = await fetchAllD1RowsForList(env)
  if (d1Rows === null) {
    return Array.from(staticBySlug.values())
      .map(list => list[0]!)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 200)
  }
  const d1BySlug = groupD1BySlug(d1Rows)

  const slugs = new Set<string>([...staticBySlug.keys(), ...d1BySlug.keys()])
  const posts: BlogPost[] = []
  for (const slug of slugs) {
    const { publicCandidates } = buildSlugLocaleCandidates(
      (staticBySlug.get(slug) ?? []).map(p => ({ ...p, lang: normalizeBlogLocale(p.lang) })),
      (d1BySlug.get(slug) ?? []).map(row => ({ ...mapD1RowToBlogPost(row), lang: normalizeBlogLocale(row.locale) })),
    )
    const selected = resolveBestLocaleVariant(publicCandidates, activeLocale, defaultLocale)
    if (selected) posts.push(selected)
  }
  return posts.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 200)
}

export async function resolveBlogPageSelection(
  slug: string,
  env?: Record<string, unknown>,
  options?: {
    locale?: string
    defaultLocale?: string
    allowDraftPreview?: boolean
    request?: Request
  },
): Promise<BlogPageSelection> {
  const defaultLocale = options?.defaultLocale ?? 'en'
  const explicitLocale = options?.locale ? normalizeBlogLocale(options.locale) : undefined
  const staticAll = loadBlogPosts().filter(post => post.slug === slug)
  const d1Rows = (await fetchD1RowsForSlug(slug, env, options?.request)) ?? []

  let activeLocale = explicitLocale ?? defaultLocale
  if (options?.allowDraftPreview && !explicitLocale) {
    const draftRow = d1Rows.find(row => row.status !== 'published')
    if (draftRow) activeLocale = normalizeBlogLocale(draftRow.locale)
  }

  return selectPostFromRows(staticAll, d1Rows, {
    locale: activeLocale,
    defaultLocale,
    allowDraftPreview: options?.allowDraftPreview,
  })
}

export async function findMergedBlogPost(
  slug: string,
  env?: Record<string, unknown>,
  options?: { allowDraftPreview?: boolean; locale?: string; defaultLocale?: string },
): Promise<BlogPost | undefined> {
  const selection = await resolveBlogPageSelection(slug, env, options)
  return selection.post ?? undefined
}

export async function hasPublishedBlogPost(slug: string, env?: Record<string, unknown>): Promise<boolean> {
  const selection = await resolveBlogPageSelection(slug, env, { allowDraftPreview: false })
  return selection.existsPublicly
}

interface SitemapCandidateItem {
  slug: string
  lang: string
  status: BlogVariantStatus
  date: string
}

export async function loadPublicBlogSitemapEntries(
  env?: Record<string, unknown>,
): Promise<{
  path: string
  lastmod?: string
  changefreq: 'monthly'
  priority: string
  alternates?: Array<{ hreflang: string; href: string }>
}[]> {
  const staticItems: SitemapCandidateItem[] = loadBlogPosts().map(post => ({
    slug: post.slug,
    lang: normalizeBlogLocale(post.lang),
    status: 'published',
    date: post.date,
  }))
  const staticBySlug = new Map<string, SitemapCandidateItem[]>()
  for (const item of staticItems) {
    const list = staticBySlug.get(item.slug) ?? []
    list.push(item)
    staticBySlug.set(item.slug, list)
  }
  const d1BySlug = new Map<string, SitemapCandidateItem[]>()

  const db = (env?.COMMERCE_DB ?? null) as D1Like | null
  if (db && typeof db.prepare === 'function') {
    try {
      const res = await db
        .prepare(
          `SELECT slug, locale, status, published_at, created_at, updated_at
             FROM starter_blog_posts
            ORDER BY COALESCE(updated_at, published_at, created_at) DESC, slug ASC, locale ASC
            LIMIT 2000`,
        )
        .bind()
        .all<D1SitemapRow>()
      for (const row of res.results) {
        const epoch = Number(row.published_at ?? row.created_at ?? 0)
        const updated = row.updated_at ? Number(row.updated_at) : epoch
        const entry: SitemapCandidateItem = {
          slug: row.slug,
          lang: normalizeBlogLocale(row.locale),
          status: row.status,
          date: epochDate(Math.max(epoch, updated || 0)),
        }
        const list = d1BySlug.get(row.slug) ?? []
        list.push(entry)
        d1BySlug.set(row.slug, list)
      }
    } catch {
      // Pre-0009 or unreachable D1: static posts remain public.
    }
  }

  const slugs = new Set<string>([...staticBySlug.keys(), ...d1BySlug.keys()])
  const entries: {
    path: string
    lastmod?: string
    changefreq: 'monthly'
    priority: string
    alternates?: Array<{ hreflang: string; href: string }>
  }[] = []
  for (const slug of slugs) {
    const { publicCandidates } = buildSlugLocaleCandidates(
      staticBySlug.get(slug) ?? [],
      d1BySlug.get(slug) ?? [],
    )
    if (!publicCandidates.length) continue
    const best = resolveBestLocaleVariant(publicCandidates, 'en', 'en') ?? publicCandidates[0]!
    const publicLocales = [...new Set(publicCandidates.map(item => normalizeBlogLocale(item.lang)))]
    const alternates = publicLocales.length > 1
      ? [
          ...publicLocales.map(code => ({
            hreflang: code,
            href: code === 'en' ? `/blog/${slug}` : `/blog/${slug}?lang=${encodeURIComponent(code)}`,
          })),
          { hreflang: 'x-default', href: `/blog/${slug}` },
        ]
      : undefined
    entries.push({
      path: `/blog/${slug}`,
      ...(best.date ? { lastmod: best.date } : {}),
      changefreq: 'monthly',
      priority: '0.6',
      ...(alternates ? { alternates } : {}),
    })
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path))
}

export function loadChangelog(): ChangelogDocument {
  const parsed = parseMarkdownDocument(changelogSource)
  return {
    title: parsed.frontmatter.title || 'Changelog',
    subtitle: parsed.frontmatter.subtitle || '',
    html: parsed.html,
  }
}
