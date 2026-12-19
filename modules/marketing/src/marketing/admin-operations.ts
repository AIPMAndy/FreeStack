import { matchPermission } from '../admin/control-plane/ceiling.ts'
import {
  AdminOperationError,
  defineAdminOperation,
  type AdminDatabase,
  type ErasedAdminOperationSpec,
} from '../admin/control-plane/contracts.ts'
import {
  arr,
  bool,
  enumOf,
  int,
  nullable,
  optional,
  str,
  strictObject,
} from '../admin/control-plane/schema.ts'
import {
  createBlogCategory,
  createBlogPostAdmin,
  deleteBlogCategory,
  deleteBlogPostAdmin,
  getBlogPostAdmin,
  isMissingBlogTable,
  listBlogCategoriesWithStatus,
  listBlogPostsAdmin,
  toBlogCmsError,
  updateBlogCategory,
  updateBlogPostAdmin,
} from './blog-store.ts'
import {
  D1WaitlistStore,
  defaultMemoryWaitlistStore,
  formatWaitlistCsv,
  type WaitlistD1,
  type WaitlistEntry,
} from './waitlist-store.ts'

function requireDb(db: AdminDatabase | null): AdminDatabase {
  if (!db) {
    throw new AdminOperationError(
      'blog_cms_unavailable',
      'Dynamic blog CMS storage is unavailable. Apply migration 0009 on COMMERCE_DB or use static Markdown files.',
      503,
    )
  }
  return db
}

async function runBlogWrite<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (isMissingBlogTable(error)) throw toBlogCmsError(error)
    throw error
  }
}

function resolveWaitlistStore(db: AdminDatabase | null | undefined) {
  return db ? new D1WaitlistStore(db as unknown as WaitlistD1) : defaultMemoryWaitlistStore
}

const emptySchema = strictObject({})
const idSchema = strictObject({ id: str({ min: 1, max: 160 }) })
const createCategorySchema = strictObject({
  slug: str({ min: 3, max: 120 }),
  name: str({ min: 1, max: 80 }),
  description: optional(str({ max: 240 })),
  sortOrder: optional(int({ min: -1000, max: 1000 })),
})
const updateCategorySchema = strictObject({
  id: str({ min: 1, max: 128 }),
  slug: optional(str({ min: 3, max: 120 })),
  name: optional(str({ min: 1, max: 80 })),
  description: optional(str({ max: 240 })),
  sortOrder: optional(int({ min: -1000, max: 1000 })),
})
const listPostsSchema = strictObject({
  search: optional(str({ max: 120 })),
  locale: optional(enumOf(['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt'] as const)),
  status: optional(enumOf(['draft', 'published', 'archived'] as const)),
  categoryId: optional(str({ max: 128 })),
  includeStatic: optional(bool()),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const createPostSchema = strictObject({
  slug: str({ min: 3, max: 120 }),
  locale: optional(enumOf(['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt'] as const)),
  title: str({ min: 1, max: 180 }),
  summary: optional(str({ max: 500 })),
  bodyMarkdown: str({ min: 1, max: 200000 }),
  coverUrl: optional(nullable(str({ max: 512 }))),
  categoryId: optional(nullable(str({ max: 128 }))),
  tags: optional(arr(str({ min: 1, max: 40 }), { max: 20 })),
  status: optional(enumOf(['draft', 'published', 'archived'] as const)),
})
const updatePostSchema = strictObject({
  id: str({ min: 1, max: 160 }),
  slug: optional(str({ min: 3, max: 120 })),
  locale: optional(enumOf(['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt'] as const)),
  title: optional(str({ min: 1, max: 180 })),
  summary: optional(str({ max: 500 })),
  bodyMarkdown: optional(str({ min: 1, max: 200000 })),
  coverUrl: optional(nullable(str({ max: 512 }))),
  categoryId: optional(nullable(str({ max: 128 }))),
  tags: optional(arr(str({ min: 1, max: 40 }), { max: 20 })),
  status: optional(enumOf(['draft', 'published', 'archived'] as const)),
})
const waitlistListSchema = strictObject({
  search: optional(str({ max: 120 })),
  source: optional(str({ max: 64 })),
  locale: optional(str({ max: 16 })),
  revealEmail: optional(bool()),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const waitlistExportSchema = strictObject({
  search: optional(str({ max: 120 })),
  source: optional(str({ max: 64 })),
  locale: optional(str({ max: 16 })),
  maskEmail: optional(bool()),
})

export const marketingAdminOperations: readonly ErasedAdminOperationSpec[] = [
  // ── Blog Categories ──────────────────────────────────────────────────────
  defineAdminOperation({
    id: 'blog.categories.list',
    group: 'blog',
    mode: 'read',
    risk: 'low',
    capability: 'admin.blog.read',
    summary: 'List blog categories',
    description: 'List dynamic blog categories with post counts.',
    http: { method: 'GET', path: '/api/admin/blog/categories' },
    inputSchema: emptySchema.jsonSchema,
    parseInput: emptySchema.parse,
    async execute(_input, ctx) {
      const { categories, cmsWritable } = await listBlogCategoriesWithStatus(ctx.db)
      return { canWrite: cmsWritable, cmsWritable, categories }
    },
  }),

  defineAdminOperation({
    id: 'blog.categories.create',
    group: 'blog',
    mode: 'write',
    risk: 'low',
    capability: 'admin.blog.write',
    summary: 'Create blog category',
    description: 'Create a new dynamic blog category in D1.',
    http: { method: 'POST', path: '/api/admin/blog/categories' },
    inputSchema: createCategorySchema.jsonSchema,
    parseInput: createCategorySchema.parse,
    async execute(input, ctx) {
      return runBlogWrite(() => createBlogCategory(requireDb(ctx.db), ctx.principal, input))
    },
  }),

  defineAdminOperation({
    id: 'blog.categories.update',
    group: 'blog',
    mode: 'write',
    risk: 'low',
    capability: 'admin.blog.write',
    summary: 'Update blog category',
    description: 'Update name, slug, description, or sort order of a blog category.',
    http: { method: 'PATCH', path: '/api/admin/blog/categories/:id' },
    inputSchema: updateCategorySchema.jsonSchema,
    parseInput: updateCategorySchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      return runBlogWrite(() => updateBlogCategory(requireDb(ctx.db), ctx.principal, input.id, input))
    },
  }),

  defineAdminOperation({
    id: 'blog.categories.delete',
    group: 'blog',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.blog.write',
    summary: 'Delete blog category',
    description: 'Delete a dynamic blog category (posts referencing it become uncategorized).',
    http: { method: 'DELETE', path: '/api/admin/blog/categories/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      await runBlogWrite(() => deleteBlogCategory(requireDb(ctx.db), ctx.principal, input.id))
      return { ok: true, id: input.id }
    },
  }),

  // ── Blog Posts (Hybrid Static + D1 Dynamic) ──────────────────────────────
  defineAdminOperation({
    id: 'blog.posts.list',
    group: 'blog',
    mode: 'read',
    risk: 'low',
    capability: 'admin.blog.read',
    summary: 'List blog posts',
    description: 'List dynamic D1 and static Markdown posts without loading full body Markdown.',
    http: { method: 'GET', path: '/api/admin/blog/posts' },
    inputSchema: listPostsSchema.jsonSchema,
    parseInput: listPostsSchema.parse,
    async execute(input, ctx) {
      return listBlogPostsAdmin(ctx.db, input)
    },
  }),

  defineAdminOperation({
    id: 'blog.posts.get',
    group: 'blog',
    mode: 'read',
    risk: 'low',
    capability: 'admin.blog.read',
    summary: 'Get blog post detail',
    description: 'Load full Markdown content and metadata for a single blog post.',
    http: { method: 'GET', path: '/api/admin/blog/posts/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    async execute(input, ctx) {
      return getBlogPostAdmin(ctx.db, input.id)
    },
  }),

  defineAdminOperation({
    id: 'blog.posts.create',
    group: 'blog',
    mode: 'write',
    risk: 'low',
    capability: 'admin.blog.write',
    summary: 'Create dynamic blog post',
    description: 'Create a new Markdown blog post draft or published article in D1.',
    http: { method: 'POST', path: '/api/admin/blog/posts' },
    inputSchema: createPostSchema.jsonSchema,
    parseInput: createPostSchema.parse,
    async execute(input, ctx) {
      return runBlogWrite(() => createBlogPostAdmin(requireDb(ctx.db), ctx.principal, input))
    },
  }),

  defineAdminOperation({
    id: 'blog.posts.update',
    group: 'blog',
    mode: 'write',
    risk: 'low',
    capability: 'admin.blog.write',
    summary: 'Update dynamic blog post',
    description: 'Edit Markdown, status, category, or slug of a dynamic blog post.',
    http: { method: 'PATCH', path: '/api/admin/blog/posts/:id' },
    inputSchema: updatePostSchema.jsonSchema,
    parseInput: updatePostSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      return runBlogWrite(() => updateBlogPostAdmin(requireDb(ctx.db), ctx.principal, input.id, input))
    },
  }),

  defineAdminOperation({
    id: 'blog.posts.delete',
    group: 'blog',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.blog.write',
    summary: 'Delete dynamic blog post',
    description: 'Permanently delete a dynamic D1 blog post.',
    http: { method: 'DELETE', path: '/api/admin/blog/posts/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      await runBlogWrite(() => deleteBlogPostAdmin(requireDb(ctx.db), ctx.principal, input.id))
      return { ok: true, id: input.id }
    },
  }),

  // ── Waitlist Leads & Safe CSV Export ─────────────────────────────────────
  defineAdminOperation({
    id: 'waitlist.list',
    group: 'waitlist',
    mode: 'read',
    risk: 'low',
    capability: 'admin.waitlist.read',
    summary: 'List waitlist subscribers',
    description: 'Filter and paginate waitlist leads with masked emails by default.',
    http: { method: 'GET', path: '/api/admin/waitlist' },
    inputSchema: waitlistListSchema.jsonSchema,
    parseInput: waitlistListSchema.parse,
    async execute(input, ctx) {
      const store = resolveWaitlistStore(ctx.waitlistDb ?? ctx.db)
      const wantsReveal = input.revealEmail === true
      const canExport = matchPermission('admin.waitlist.export', ctx.principal.capabilities)
      const maskEmail = !(wantsReveal && canExport)
      if (!maskEmail && ctx.db) {
        await ctx.db
          .prepare(
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             VALUES (?, ?, 'waitlist_reveal_email', 'waitlist', 'list', ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            ctx.principal.actorId,
            JSON.stringify({ page: input.page ?? 1, pageSize: input.pageSize ?? 25, search: Boolean(input.search) }),
            ctx.nowEpoch,
          )
          .run()
          .catch(() => {})
      }
      try {
        return await store.list({
          search: input.search,
          source: input.source,
          locale: input.locale,
          page: input.page,
          pageSize: input.pageSize,
          maskEmail,
        })
      } catch {
        return { items: [], total: 0, page: input.page ?? 1, pageSize: input.pageSize ?? 25 }
      }
    },
  }),

  defineAdminOperation({
    id: 'waitlist.sources.list',
    group: 'waitlist',
    mode: 'read',
    risk: 'low',
    capability: 'admin.waitlist.read',
    summary: 'List waitlist source statistics',
    description: 'Aggregate waitlist lead counts grouped by acquisition source.',
    http: { method: 'GET', path: '/api/admin/waitlist/sources' },
    inputSchema: emptySchema.jsonSchema,
    parseInput: emptySchema.parse,
    async execute(_input, ctx) {
      const store = resolveWaitlistStore(ctx.waitlistDb ?? ctx.db)
      try {
        return { sources: await store.sourceStats() }
      } catch {
        return { sources: [] }
      }
    },
  }),

  defineAdminOperation({
    id: 'waitlist.export',
    group: 'waitlist',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.waitlist.export',
    summary: 'Export waitlist as CSV',
    description: 'Export up to 5,000 waitlist leads as RFC 4180 CSV with formula-injection neutralization and audit logging.',
    http: { method: 'POST', path: '/api/admin/waitlist/export' },
    inputSchema: waitlistExportSchema.jsonSchema,
    parseInput: waitlistExportSchema.parse,
    extractTargetId: input => input.source ?? 'all',
    async execute(input, ctx) {
      const store = resolveWaitlistStore(ctx.waitlistDb ?? ctx.db)
      const maxRows = 5000
      const rows: WaitlistEntry[] = []
      let total = 0
      let page = 1
      while (rows.length < maxRows) {
        const pageRes = await store
          .list({
            search: input.search,
            source: input.source,
            locale: input.locale,
            page,
            pageSize: 200,
            maskEmail: false,
          })
          .catch(() => ({ items: [] as typeof rows, total: 0 }))
        total = Number(pageRes.total ?? rows.length)
        if (!pageRes.items || pageRes.items.length === 0) break
        rows.push(...pageRes.items)
        if (rows.length >= total) break
        page += 1
      }
      const exportedRows = rows.slice(0, maxRows)
      const truncated = total > exportedRows.length
      const csv = formatWaitlistCsv(exportedRows, { maskEmail: input.maskEmail === true })

      const auditId = crypto.randomUUID()
      const auditDb = ctx.db ?? ctx.waitlistDb ?? null
      if (auditDb) {
        await auditDb
          .prepare(
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             VALUES (?, ?, 'waitlist_export', 'waitlist', ?, ?, ?)`,
          )
          .bind(
            auditId,
            ctx.principal.actorId,
            input.source ?? 'all',
            JSON.stringify({
              count: exportedRows.length,
              total,
              truncated,
              masked: input.maskEmail === true,
              source: input.source ?? null,
              locale: input.locale ?? null,
              hasSearch: Boolean(input.search),
            }),
            ctx.nowEpoch,
          )
          .run()
          .catch(() => {})
      }

      return {
        filename: 'waitlist-export.csv',
        csv,
        count: exportedRows.length,
        total,
        truncated,
        auditId,
      }
    },
  }),
]
