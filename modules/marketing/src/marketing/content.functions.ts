import { createServerFn } from '@tanstack/react-start'
import { resolveAdminPrincipal, type AdminEnv } from '../admin/auth'
import { matchPermission } from '../admin/control-plane/ceiling'
import { getWorkerEnv, getWorkerRequest } from '../kernel/request-env'
import { parseBlogLocale } from './blog-merge'
import { loadChangelog, loadMergedBlogPosts, resolveBlogPageSelection } from './content'

const accountsMod = Object.values(import.meta.glob('../commerce/accounts.ts', { eager: true }))[0] as
  | { resolveAccount?: (request: Request, env: unknown) => Promise<{ userId: string; accountId: string; source: string }> }
  | undefined

async function canPreviewDrafts(env: Record<string, unknown>): Promise<boolean> {
  const request = getWorkerRequest()
  if (!request) return false
  try {
    const principal = await resolveAdminPrincipal(request, env as unknown as AdminEnv, accountsMod)
    return Boolean(
      principal &&
        principal.kind !== 'admin_agent' &&
        ((principal.kind === 'human_owner' && principal.isEnvOwner) ||
          matchPermission('admin.blog.read', principal.capabilities)),
    )
  } catch {
    return false
  }
}

// Route modules are part of the client graph. Keep Markdown & D1 queries behind the
// server boundary and send only the fields rendered by the requesting page.
export const getBlogIndex = createServerFn({ method: 'GET' })
  .validator((input?: { lang?: string } | null) => ({
    lang: input && typeof input === 'object' ? parseBlogLocale(input.lang) : undefined,
  }))
  .handler(async ({ data }) => {
    const { initialLocale } = await import('../studio/locale')
    const posts = await loadMergedBlogPosts(getWorkerEnv(), { locale: data.lang ?? initialLocale() })
    return posts.map(({ slug, title, date, lang, summary, readingTime, readingMinutes, tags, coverImage, author }) => ({
      slug,
      title,
      date,
      lang,
      summary,
      readingTime,
      readingMinutes,
      tags,
      coverImage: coverImage ?? null,
      author: author ?? null,
    }))
  })

export const getBlogPost = createServerFn({ method: 'GET' })
  .validator((input: string | { slug: string; lang?: string; preview?: boolean }) => {
    if (typeof input === 'string') return { slug: input, lang: undefined, preview: false }
    if (input && typeof input === 'object' && typeof input.slug === 'string') {
      return {
        slug: input.slug,
        lang: parseBlogLocale(input.lang),
        preview: Boolean(input.preview),
      }
    }
    throw new Error('Expected a blog slug')
  })
  .handler(async ({ data }) => {
    const env = getWorkerEnv()
    const { initialLocale } = await import('../studio/locale')
    const allowDraftPreview = data.preview ? await canPreviewDrafts(env) : false
    const selection = await resolveBlogPageSelection(data.slug, env, {
      locale: data.lang ?? initialLocale(),
      allowDraftPreview,
      request: getWorkerRequest(),
    })
    if (!selection.post) return null
    // Never ship raw Markdown source alongside rendered HTML to the browser.
    const { markdown: _markdown, ...publicPost } = selection.post
    void _markdown
    return {
      post: publicPost,
      publicLocales: selection.publicLocales,
      requestedLocale: selection.requestedLocale,
      isPreview: allowDraftPreview && publicPost.status !== 'published',
    }
  })

export const getChangelog = createServerFn({ method: 'GET' }).handler(async () => loadChangelog())
