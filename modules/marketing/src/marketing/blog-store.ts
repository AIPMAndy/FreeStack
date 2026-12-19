import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from '../admin/control-plane/contracts.ts'
import { likeSearchPattern } from '../lib/sql-like.ts'
import type { BlogPost } from './content.ts'

async function readStaticBlogPosts(): Promise<readonly BlogPost[]> {
  try {
    const mod = await import('./content.ts')
    return mod.loadBlogPosts()
  } catch {
    return []
  }
}

export interface BlogCategoryRecord {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly sortOrder: number
  readonly postCount: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BlogPostListItem {
  readonly id: string
  readonly slug: string
  readonly locale: string
  readonly title: string
  readonly summary: string
  readonly categoryId: string | null
  readonly categoryName: string | null
  readonly tags: readonly string[]
  readonly status: 'draft' | 'published' | 'archived'
  readonly source: 'dynamic' | 'static'
  readonly authorId: string | null
  readonly publishedAt: number | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BlogPostDetail extends BlogPostListItem {
  readonly bodyMarkdown: string
  readonly coverUrl: string | null
  readonly readOnlyStatic?: boolean
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,118}[a-z0-9]$/
const LOCALE_RE = /^(en|zh|ja|ko|de|fr|es|pt)$/

function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table:\s*(?:main\.)?starter_blog_/i.test(error.message)
}

export const isMissingBlogTable = isMissingTable

export function toBlogCmsError(error: unknown): unknown {
  if (isMissingTable(error)) {
    return new AdminOperationError(
      'blog_cms_unavailable',
      'Dynamic blog tables are not installed. Apply migration 0009 on COMMERCE_DB or use static Markdown files.',
      503,
    )
  }
  return error
}

function normalizeSlug(raw: string): string {
  const slug = raw.trim().toLowerCase()
  if (!SLUG_RE.test(slug)) {
    throw new AdminOperationError('invalid_slug', 'Slug must be 3..120 lowercase letters, digits, or hyphens', 400)
  }
  return slug
}

function normalizeLocale(raw?: string): string {
  const loc = (raw ?? 'en').trim().toLowerCase()
  if (!LOCALE_RE.test(loc)) {
    throw new AdminOperationError('invalid_locale', 'Locale must be one of en, zh, ja, ko, de, fr, es, pt', 400)
  }
  return loc
}

function cleanCoverUrl(raw?: string | null): string | null {
  if (!raw?.trim()) return null
  const val = raw.trim()
  if (val.startsWith('/') && !val.startsWith('//')) return val.slice(0, 512)
  try {
    const parsed = new URL(val)
    if (parsed.protocol === 'https:') return parsed.href.slice(0, 512)
  } catch {
    // fall through
  }
  throw new AdminOperationError('invalid_cover_url', 'Cover URL must be an https:// URL or relative path', 400)
}

export async function listBlogCategories(db: AdminDatabase | null): Promise<BlogCategoryRecord[]> {
  return (await listBlogCategoriesWithStatus(db)).categories
}

export async function listBlogCategoriesWithStatus(
  db: AdminDatabase | null,
): Promise<{ categories: BlogCategoryRecord[]; cmsWritable: boolean }> {
  if (!db) return { categories: [], cmsWritable: false }
  try {
    const { results } = await db
      .prepare(
        `SELECT c.id, c.slug, c.name, c.description, c.sort_order AS sortOrder,
                c.created_at AS createdAt, c.updated_at AS updatedAt,
                COUNT(p.id) AS postCount
           FROM starter_blog_categories c
           LEFT JOIN starter_blog_posts p ON p.category_id = c.id
          GROUP BY c.id
          ORDER BY c.sort_order ASC, c.name ASC`,
      )
      .bind()
      .all<BlogCategoryRecord>()
    return {
      categories: results.map(r => ({ ...r, postCount: Number(r.postCount ?? 0) })),
      cmsWritable: true,
    }
  } catch (error) {
    if (isMissingTable(error)) return { categories: [], cmsWritable: false }
    throw error
  }
}

export async function createBlogCategory(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { slug: string; name: string; description?: string; sortOrder?: number },
): Promise<BlogCategoryRecord> {
  const slug = normalizeSlug(input.slug)
  const name = input.name.trim()
  if (name.length < 1 || name.length > 80) {
    throw new AdminOperationError('invalid_name', 'Category name must be 1..80 characters', 400)
  }
  const description = (input.description ?? '').trim().slice(0, 240)
  const sortOrder = Number.isSafeInteger(input.sortOrder) ? Number(input.sortOrder) : 0
  const id = crypto.randomUUID()
  const ts = Math.floor(Date.now() / 1000)

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO starter_blog_categories(id, slug, name, description, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, slug, name, description, sortOrder, ts, ts),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'blog_category_create', 'blog_category', ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), principal.actorId, id, JSON.stringify({ slug, name }), ts),
    ])
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) {
      throw new AdminOperationError('category_slug_exists', `Category slug '${slug}' already exists`, 409)
    }
    throw error
  }
  return { id, slug, name, description, sortOrder, postCount: 0, createdAt: ts, updatedAt: ts }
}

export async function updateBlogCategory(
  db: AdminDatabase,
  principal: AdminPrincipal,
  id: string,
  input: { slug?: string; name?: string; description?: string; sortOrder?: number },
): Promise<BlogCategoryRecord> {
  const existing = await db
    .prepare('SELECT id, slug, name, description, sort_order AS sortOrder, created_at AS createdAt FROM starter_blog_categories WHERE id = ?')
    .bind(id)
    .first<{ id: string; slug: string; name: string; description: string; sortOrder: number; createdAt: number }>()
  if (!existing) throw new AdminOperationError('category_not_found', 'Blog category not found', 404)

  const slug = input.slug !== undefined ? normalizeSlug(input.slug) : existing.slug
  const name = input.name !== undefined ? input.name.trim() : existing.name
  if (name.length < 1 || name.length > 80) {
    throw new AdminOperationError('invalid_name', 'Category name must be 1..80 characters', 400)
  }
  const description = input.description !== undefined ? input.description.trim().slice(0, 240) : existing.description
  const sortOrder = input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder
  const ts = Math.floor(Date.now() / 1000)

  try {
    await db.batch([
      db
        .prepare('UPDATE starter_blog_categories SET slug = ?, name = ?, description = ?, sort_order = ?, updated_at = ? WHERE id = ?')
        .bind(slug, name, description, sortOrder, ts, id),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'blog_category_update', 'blog_category', ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), principal.actorId, id, JSON.stringify({ slug, name }), ts),
    ])
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) {
      throw new AdminOperationError('slug_conflict', `Category slug '${slug}' already exists`, 409)
    }
    throw error
  }

  const countRow = await db
    .prepare('SELECT COUNT(*) AS cnt FROM starter_blog_posts WHERE category_id = ?')
    .bind(id)
    .first<{ cnt: number }>()

  return {
    id,
    slug,
    name,
    description,
    sortOrder,
    postCount: Number(countRow?.cnt ?? 0),
    createdAt: existing.createdAt,
    updatedAt: ts,
  }
}

export async function deleteBlogCategory(db: AdminDatabase, principal: AdminPrincipal, id: string): Promise<void> {
  const existing = await db.prepare('SELECT id, slug FROM starter_blog_categories WHERE id = ?').bind(id).first<{ id: string; slug: string }>()
  if (!existing) throw new AdminOperationError('category_not_found', 'Blog category not found', 404)
  const ts = Math.floor(Date.now() / 1000)
  await db.batch([
    db.prepare('DELETE FROM starter_blog_categories WHERE id = ?').bind(id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'blog_category_delete', 'blog_category', ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), principal.actorId, id, JSON.stringify({ slug: existing.slug }), ts),
  ])
}

/**
 * Lists dynamic D1 blog posts (excluding `body_markdown` to keep list payloads lean)
 * merged with static Markdown posts for seamless hybrid management.
 */
export async function listBlogPostsAdmin(
  db: AdminDatabase | null,
  input: {
    search?: string
    locale?: string
    status?: 'draft' | 'published' | 'archived'
    categoryId?: string
    includeStatic?: boolean
    page?: number
    pageSize?: number
  },
): Promise<{
  items: BlogPostListItem[]
  total: number
  page: number
  pageSize: number
  canWrite: boolean
  cmsWritable: boolean
}> {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20))
  const dynamicItems: BlogPostListItem[] = []
  let canWrite = false

  if (db) {
    try {
      const conditions: string[] = []
      const params: (string | number | null)[] = []
      if (input.locale) {
        conditions.push('p.locale = ?')
        params.push(input.locale)
      }
      if (input.status) {
        conditions.push('p.status = ?')
        params.push(input.status)
      }
      if (input.categoryId) {
        conditions.push('p.category_id = ?')
        params.push(input.categoryId)
      }
      if (input.search?.trim()) {
        const like = likeSearchPattern(input.search)
        conditions.push("(p.title LIKE ? ESCAPE '\\' OR p.slug LIKE ? ESCAPE '\\' OR p.summary LIKE ? ESCAPE '\\')")
        params.push(like, like, like)
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
      const rowsRes = await db
        .prepare(
          `SELECT p.id, p.slug, p.locale, p.title, p.summary, p.category_id AS categoryId,
                  c.name AS categoryName, p.tags_json AS tagsJson, p.status,
                  p.author_id AS authorId, p.published_at AS publishedAt,
                  p.created_at AS createdAt, p.updated_at AS updatedAt
             FROM starter_blog_posts p
             LEFT JOIN starter_blog_categories c ON c.id = p.category_id
             ${where}
            ORDER BY p.updated_at DESC, p.id DESC
            LIMIT 5000`,
        )
        .bind(...params)
        .all<{
          id: string
          slug: string
          locale: string
          title: string
          summary: string
          categoryId: string | null
          categoryName: string | null
          tagsJson: string
          status: 'draft' | 'published' | 'archived'
          authorId: string | null
          publishedAt: number | null
          createdAt: number
          updatedAt: number
        }>()
      canWrite = true
      for (const r of rowsRes.results) {
        let tags: string[] = []
        try {
          const parsed = JSON.parse(r.tagsJson)
          if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string')
        } catch {
          tags = []
        }
        dynamicItems.push({
          id: r.id,
          slug: r.slug,
          locale: r.locale,
          title: r.title,
          summary: r.summary,
          categoryId: r.categoryId,
          categoryName: r.categoryName,
          tags,
          status: r.status,
          source: 'dynamic',
          authorId: r.authorId,
          publishedAt: r.publishedAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        })
      }
    } catch (error) {
      if (!isMissingTable(error)) throw error
      canWrite = false
    }
  }

  const combined = [...dynamicItems]
  if (input.includeStatic !== false) {
    const q = input.search?.trim().toLowerCase() ?? ''
    // Draft rows do not unpublish same-locale static posts; only published overrides or archived tombstones do.
    const existingKeys = new Set(
      canWrite
        ? dynamicItems.filter(p => p.status !== 'draft').map(p => `${p.locale}:${p.slug}`)
        : [],
    )
    for (const staticPost of await readStaticBlogPosts()) {
      const key = `${staticPost.lang}:${staticPost.slug}`
      if (existingKeys.has(key)) continue
      if (input.locale && staticPost.lang !== input.locale) continue
      if (input.status && input.status !== 'published') continue
      if (input.categoryId) continue
      if (
        q &&
        !staticPost.title.toLowerCase().includes(q) &&
        !staticPost.slug.toLowerCase().includes(q) &&
        !staticPost.summary.toLowerCase().includes(q)
      ) {
        continue
      }
      const parsedDate = Math.floor(Date.parse(staticPost.date) / 1000) || 0
      combined.push({
        id: `static:${staticPost.lang}:${staticPost.slug}`,
        slug: staticPost.slug,
        locale: staticPost.lang,
        title: staticPost.title,
        summary: staticPost.summary,
        categoryId: null,
        categoryName: null,
        tags: staticPost.tags,
        status: 'published',
        source: 'static',
        authorId: null,
        publishedAt: parsedDate,
        createdAt: parsedDate,
        updatedAt: parsedDate,
      })
    }
  }

  combined.sort((a, b) => b.updatedAt - a.updatedAt || a.slug.localeCompare(b.slug))
  const total = combined.length
  const items = combined.slice((page - 1) * pageSize, page * pageSize)
  return { items, total, page, pageSize, canWrite, cmsWritable: canWrite }
}

export async function getBlogPostAdmin(db: AdminDatabase | null, id: string): Promise<BlogPostDetail> {
  if (id.startsWith('static:')) {
    const [, lang, ...slugParts] = id.split(':')
    const slug = slugParts.join(':')
    const post = (await readStaticBlogPosts()).find(p => p.lang === lang && p.slug === slug)
    if (!post) throw new AdminOperationError('post_not_found', 'Static blog post not found', 404)
    const ts = Math.floor(Date.parse(post.date) / 1000) || 0
    return {
      id,
      slug: post.slug,
      locale: post.lang,
      title: post.title,
      summary: post.summary,
      categoryId: null,
      categoryName: null,
      tags: post.tags,
      status: 'published',
      source: 'static',
      authorId: null,
      publishedAt: ts,
      createdAt: ts,
      updatedAt: ts,
      bodyMarkdown: post.markdown?.trim() ? post.markdown : post.summary,
      coverUrl: post.coverImage ?? null,
      readOnlyStatic: true,
    }
  }
  if (!db) throw new AdminOperationError('database_unavailable', 'D1 database is required for dynamic posts', 503)
  const row = await db
    .prepare(
      `SELECT p.id, p.slug, p.locale, p.title, p.summary, p.body_markdown AS bodyMarkdown,
              p.cover_url AS coverUrl, p.category_id AS categoryId, c.name AS categoryName,
              p.tags_json AS tagsJson, p.status, p.author_id AS authorId,
              p.published_at AS publishedAt, p.created_at AS createdAt, p.updated_at AS updatedAt
         FROM starter_blog_posts p
         LEFT JOIN starter_blog_categories c ON c.id = p.category_id
        WHERE p.id = ?`,
    )
    .bind(id)
    .first<{
      id: string
      slug: string
      locale: string
      title: string
      summary: string
      bodyMarkdown: string
      coverUrl: string | null
      categoryId: string | null
      categoryName: string | null
      tagsJson: string
      status: 'draft' | 'published' | 'archived'
      authorId: string | null
      publishedAt: number | null
      createdAt: number
      updatedAt: number
    }>()
  if (!row) throw new AdminOperationError('post_not_found', 'Blog post not found', 404)
  let tags: string[] = []
  try {
    const parsed = JSON.parse(row.tagsJson)
    if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string')
  } catch {
    tags = []
  }
  return {
    id: row.id,
    slug: row.slug,
    locale: row.locale,
    title: row.title,
    summary: row.summary,
    bodyMarkdown: row.bodyMarkdown,
    coverUrl: row.coverUrl,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    tags,
    status: row.status,
    source: 'dynamic',
    authorId: row.authorId,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function createBlogPostAdmin(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: {
    slug: string
    locale?: string
    title: string
    summary?: string
    bodyMarkdown: string
    coverUrl?: string | null
    categoryId?: string | null
    tags?: readonly string[]
    status?: 'draft' | 'published' | 'archived'
  },
): Promise<BlogPostDetail> {
  const slug = normalizeSlug(input.slug)
  const loc = normalizeLocale(input.locale)
  const title = input.title.trim()
  if (title.length < 1 || title.length > 180) {
    throw new AdminOperationError('invalid_title', 'Title must be 1..180 characters', 400)
  }
  const summary = (input.summary ?? '').trim().slice(0, 500)
  const bodyMarkdown = input.bodyMarkdown
  if (bodyMarkdown.length > 200_000) {
    throw new AdminOperationError('body_too_large', 'Markdown body exceeds 200 KB limit', 413)
  }
  const coverUrl = cleanCoverUrl(input.coverUrl)
  const tags = (input.tags ?? [])
    .map(t => t.trim())
    .filter(Boolean)
    .slice(0, 20)
  const status = input.status ?? 'draft'
  const ts = Math.floor(Date.now() / 1000)
  const publishedAt = status === 'published' ? ts : null
  const id = crypto.randomUUID()

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO starter_blog_posts(
             id, slug, locale, title, summary, body_markdown, cover_url,
             category_id, tags_json, status, author_id, published_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          slug,
          loc,
          title,
          summary,
          bodyMarkdown,
          coverUrl,
          input.categoryId ?? null,
          JSON.stringify(tags),
          status,
          principal.actorId,
          publishedAt,
          ts,
          ts,
        ),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'blog_post_create', 'blog_post', ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), principal.actorId, id, JSON.stringify({ slug, locale: loc, status }), ts),
    ])
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) {
      throw new AdminOperationError('post_slug_exists', `A post with slug '${slug}' already exists for locale '${loc}'`, 409)
    }
    if (error instanceof Error && /FOREIGN KEY/i.test(error.message)) {
      throw new AdminOperationError('invalid_category', 'Referenced blog category does not exist', 400)
    }
    throw error
  }

  return getBlogPostAdmin(db, id)
}

export async function updateBlogPostAdmin(
  db: AdminDatabase,
  principal: AdminPrincipal,
  id: string,
  input: {
    slug?: string
    locale?: string
    title?: string
    summary?: string
    bodyMarkdown?: string
    coverUrl?: string | null
    categoryId?: string | null
    tags?: readonly string[]
    status?: 'draft' | 'published' | 'archived'
  },
): Promise<{ post: BlogPostDetail; slugChangedWarning: string | null }> {
  const existing = await getBlogPostAdmin(db, id)
  if (existing.source === 'static') {
    throw new AdminOperationError(
      'static_post_readonly',
      'Static Markdown posts are read-only; create a dynamic override with the same slug and locale to edit in admin.',
      409,
    )
  }

  const nextSlug = input.slug !== undefined ? normalizeSlug(input.slug) : existing.slug
  const nextLocale = input.locale !== undefined ? normalizeLocale(input.locale) : existing.locale
  const nextTitle = input.title !== undefined ? input.title.trim() : existing.title
  if (nextTitle.length < 1 || nextTitle.length > 180) {
    throw new AdminOperationError('invalid_title', 'Title must be 1..180 characters', 400)
  }
  const nextSummary = input.summary !== undefined ? input.summary.trim().slice(0, 500) : existing.summary
  const nextBody = input.bodyMarkdown !== undefined ? input.bodyMarkdown : existing.bodyMarkdown
  if (nextBody.length > 200_000) {
    throw new AdminOperationError('body_too_large', 'Markdown body exceeds 200 KB limit', 413)
  }
  const nextCover = input.coverUrl !== undefined ? cleanCoverUrl(input.coverUrl) : existing.coverUrl
  const nextCategoryId = input.categoryId !== undefined ? input.categoryId : existing.categoryId
  const nextTags =
    input.tags !== undefined
      ? input.tags.map(t => t.trim()).filter(Boolean).slice(0, 20)
      : [...existing.tags]
  const nextStatus = input.status ?? existing.status
  const ts = Math.floor(Date.now() / 1000)
  const nextPublishedAt =
    nextStatus === 'published' ? (existing.publishedAt ?? ts) : existing.publishedAt

  const slugChangedWarning =
    existing.status === 'published' && existing.slug !== nextSlug
      ? `Published post slug changed from '${existing.slug}' to '${nextSlug}'. Add a 301 redirect if external links reference the old URL.`
      : null

  try {
    await db.batch([
      db
        .prepare(
          `UPDATE starter_blog_posts
              SET slug = ?, locale = ?, title = ?, summary = ?, body_markdown = ?, cover_url = ?,
                  category_id = ?, tags_json = ?, status = ?, published_at = ?, updated_at = ?
            WHERE id = ?`,
        )
        .bind(
          nextSlug,
          nextLocale,
          nextTitle,
          nextSummary,
          nextBody,
          nextCover,
          nextCategoryId,
          JSON.stringify(nextTags),
          nextStatus,
          nextPublishedAt,
          ts,
          id,
        ),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'blog_post_update', 'blog_post', ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          principal.actorId,
          id,
          JSON.stringify({ slug: nextSlug, locale: nextLocale, status: nextStatus, slugChanged: Boolean(slugChangedWarning) }),
          ts,
        ),
    ])
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) {
      throw new AdminOperationError('slug_conflict', `A post with slug '${nextSlug}' (${nextLocale}) already exists`, 409)
    }
    if (error instanceof Error && /FOREIGN KEY/i.test(error.message)) {
      throw new AdminOperationError('invalid_category', 'Referenced blog category does not exist', 400)
    }
    throw error
  }

  const post = await getBlogPostAdmin(db, id)
  return { post, slugChangedWarning }
}

export async function deleteBlogPostAdmin(db: AdminDatabase, principal: AdminPrincipal, id: string): Promise<void> {
  const existing = await db
    .prepare('SELECT id, slug, locale FROM starter_blog_posts WHERE id = ?')
    .bind(id)
    .first<{ id: string; slug: string; locale: string }>()
  if (!existing) throw new AdminOperationError('post_not_found', 'Dynamic blog post not found', 404)
  const ts = Math.floor(Date.now() / 1000)
  await db.batch([
    db.prepare('DELETE FROM starter_blog_posts WHERE id = ?').bind(id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'blog_post_delete', 'blog_post', ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), principal.actorId, id, JSON.stringify({ slug: existing.slug, locale: existing.locale }), ts),
  ])
}
