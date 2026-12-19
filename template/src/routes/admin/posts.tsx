import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Copy, Edit3, Eye, ExternalLink, Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatEpoch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { useConfirm } from '../../components/patterns/ConfirmDialog'
import { translateStatus } from '../../admin/ui/labels'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { NativeSelect } from '../../components/ui/native-select'
import { Textarea } from '../../components/ui/textarea'
import { resolveEffectiveColorScheme } from '../../theme'

export const Route = createFileRoute('/admin/posts')({
  component: AdminPostsPage,
})

interface PostListItem {
  id: string
  slug: string
  locale: string
  title: string
  summary: string
  categoryName: string | null
  status: 'draft' | 'published' | 'archived'
  source: 'dynamic' | 'static'
  updatedAt: number
}

interface PostDetail extends PostListItem {
  bodyMarkdown: string
  categoryId: string | null
  tags: string[]
  coverUrl: string | null
  readOnlyStatic?: boolean
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function renderInlineMarkdown(escapedLine: string): string {
  // Inline code first so markers inside backticks stay untouched
  const parts = escapedLine.split(/(`[^`]+`)/g)
  return parts
    .map(part => {
      if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
        return `<code>${part.slice(1, -1)}</code>`
      }
      return part
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/(?!\/)[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    })
    .join('')
}

/**
 * Lightweight zero-dependency GFM-aware Markdown preview rendered inside a script-disabled
 * `<iframe sandbox="" srcDoc={...} />`, synchronized explicitly with the active Admin color scheme.
 */
function buildMarkdownPreviewDoc(markdown: string, isDark: boolean): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const blocks: string[] = []
  let inCodeFence = false
  let fenceBuf: string[] = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      if (inCodeFence) {
        blocks.push(`<pre><code>${escapeHtml(fenceBuf.join('\n'))}</code></pre>`)
        fenceBuf = []
        inCodeFence = false
      } else {
        inCodeFence = true
      }
      continue
    }
    if (inCodeFence) {
      fenceBuf.push(rawLine)
      continue
    }
    if (!trimmed) continue
    if (/^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) blocks.push('<hr />')
    else if (trimmed.startsWith('### ')) blocks.push(`<h3>${renderInlineMarkdown(escapeHtml(trimmed.slice(4)))}</h3>`)
    else if (trimmed.startsWith('## ')) blocks.push(`<h2>${renderInlineMarkdown(escapeHtml(trimmed.slice(3)))}</h2>`)
    else if (trimmed.startsWith('# ')) blocks.push(`<h1>${renderInlineMarkdown(escapeHtml(trimmed.slice(2)))}</h1>`)
    else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      blocks.push(`<li>${renderInlineMarkdown(escapeHtml(trimmed.slice(2)))}</li>`)
    } else if (trimmed.startsWith('> ')) {
      blocks.push(`<blockquote>${renderInlineMarkdown(escapeHtml(trimmed.slice(2)))}</blockquote>`)
    } else {
      blocks.push(`<p>${renderInlineMarkdown(escapeHtml(trimmed))}</p>`)
    }
  }
  if (inCodeFence && fenceBuf.length > 0) {
    blocks.push(`<pre><code>${escapeHtml(fenceBuf.join('\n'))}</code></pre>`)
  }

  const fg = isDark ? '#f4f4f5' : '#18181b'
  const muted = isDark ? '#a1a1aa' : '#52525b'
  const border = isDark ? '#3f3f46' : '#d4d4d8'
  const codeBg = isDark ? '#27272a' : '#f4f4f5'
  const linkColor = isDark ? '#38bdf8' : '#0284c7'

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="${isDark ? 'dark' : 'light'}"><style>
    :root{color-scheme:${isDark ? 'dark' : 'light'}}
    body{font-family:-apple-system,BlinkMacSystemFont,Inter,sans-serif;font-size:14px;line-height:1.65;color:${fg};background:transparent;padding:16px;margin:0}
    h1{font-size:20px;margin:0 0 12px}h2{font-size:17px;margin:16px 0 8px}h3{font-size:15px;margin:12px 0 6px}
    blockquote{border-left:3px solid ${border};margin:8px 0;padding-left:12px;color:${muted}}
    pre{background:${codeBg};border-radius:8px;padding:10px 12px;overflow-x:auto;font-size:12px;line-height:1.5}
    code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:${codeBg};padding:1px 4px;border-radius:4px;font-size:12px}
    pre code{background:transparent;padding:0}
    a{color:${linkColor};text-decoration:underline}
    hr{border:0;border-top:1px solid ${border};margin:14px 0}
    li{margin-left:18px}
  </style></head><body>${blocks.join('')}</body></html>`
}

interface CategoryOption {
  id: string
  name: string
  slug: string
}

function AdminPostsPage() {
  const queryClient = useQueryClient()
  const { session } = useAdminSession()
  const { locale: adminLocale, t } = useAdminLocale()
  const zh = adminLocale === 'zh'
  const { confirm, confirmDialog } = useConfirm()
  const canWrite = hasAdminCapability(session, 'admin.blog.write')

  const [isDark, setIsDark] = useState(false)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [readOnlyView, setReadOnlyView] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [cloningFromStatic, setCloningFromStatic] = useState(false)
  const [slug, setSlug] = useState('')
  const [locale, setLocale] = useState<'en' | 'zh' | 'ja' | 'ko' | 'de' | 'fr' | 'es' | 'pt'>('en')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [postStatus, setPostStatus] = useState<'draft' | 'published' | 'archived'>('draft')
  const [bodyMarkdown, setBodyMarkdown] = useState('')
  const baselineRef = useRef('')

  function snapshotCurrent() {
    return JSON.stringify({ slug, locale, title, summary, categoryId, tagsText, postStatus, bodyMarkdown })
  }

  function isEditorDirtyNow() {
    if (readOnlyView || !editorOpen) return false
    return snapshotCurrent() !== baselineRef.current
  }

  function requestCloseEditor() {
    if (saveMutation.isPending) return
    if (isEditorDirtyNow()) {
      const dirtySnapshot = snapshotCurrent()
      void confirm({
        title: zh ? '放弃未保存的文章修改？' : 'Discard unsaved post edits?',
        description: zh
          ? '编辑器中有尚未保存的内容，关闭后这些修改将丢失。'
          : 'The editor contains unsaved changes that will be lost if you close now.',
        confirmLabel: zh ? '放弃修改并关闭' : 'Discard & Close',
        destructive: true,
      }).then(res => {
        if (res.confirmed) {
          baselineRef.current = dirtySnapshot
          setEditorOpen(false)
          setCloningFromStatic(false)
        }
      })
      return
    }
    setEditorOpen(false)
    setCloningFromStatic(false)
  }

  function postPublicHref(row: { slug: string; locale: string; status: string }) {
    const params = new URLSearchParams()
    if (row.locale && row.locale !== 'en') params.set('lang', row.locale)
    if (row.status !== 'published') params.set('preview', '1')
    const qs = params.toString()
    return `/blog/${encodeURIComponent(row.slug)}${qs ? `?${qs}` : ''}`
  }

  useEffect(() => {
    const sync = () => setIsDark(resolveEffectiveColorScheme() === 'dark')
    sync()
    window.addEventListener('a7s:theme-changed', sync)
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', sync)
    const observer = typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
      ? new MutationObserver(sync)
      : null
    observer?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-theme-mode'] })
    return () => {
      window.removeEventListener('a7s:theme-changed', sync)
      mq?.removeEventListener?.('change', sync)
      observer?.disconnect()
    }
  }, [])

  // Fixed contract: backend returns `{ canWrite, categories }` (matches categories.tsx)
  const categoriesQuery = useQuery({
    queryKey: ['admin-blog-categories'],
    queryFn: () => adminFetch<{ canWrite: boolean; categories: CategoryOption[] }>('/api/admin/blog/categories'),
  })

  const postsQuery = useQuery({
    queryKey: ['admin-blog-posts', page, search, status],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: PostListItem[]; total: number; canWrite: boolean; cmsWritable?: boolean }>('/api/admin/blog/posts', {
        query: { page, pageSize: 20, search: search || undefined, status: status || undefined },
      }),
  })

  const saveMutation = useMutation({
    mutationFn: async (): Promise<{ post: PostDetail; slugChangedWarning: string | null }> => {
      const tags = tagsText
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean)
      const payload = {
        slug,
        locale,
        title,
        summary,
        categoryId: categoryId || null,
        tags,
        status: postStatus,
        bodyMarkdown,
      }
      if (editingId) {
        return adminFetch<{ post: PostDetail; slugChangedWarning: string | null }>(
          `/api/admin/blog/posts/${encodeURIComponent(editingId)}`,
          {
            method: 'PATCH',
            body: payload,
          },
        )
      }
      const post = await adminFetch<PostDetail>('/api/admin/blog/posts', {
        method: 'POST',
        body: payload,
      })
      return { post, slugChangedWarning: null }
    },
    onSuccess: async res => {
      if (res.slugChangedWarning) {
        toast.warning(res.slugChangedWarning)
      } else {
        toast.success(editingId ? (zh ? '文章已保存更新' : 'Post updated') : cloningFromStatic ? (zh ? '已克隆为 D1 动态草稿（原静态文件未改动）' : 'Cloned as D1 dynamic draft') : (zh ? '文章已创建' : 'Post created'))
      }
      setEditorOpen(false)
      setCloningFromStatic(false)
      await queryClient.invalidateQueries({ queryKey: ['admin-blog-posts'] })
    },
    onError: err => toast.error(err.message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      adminFetch(`/api/admin/blog/posts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success(zh ? '文章已删除' : 'Post deleted')
      await queryClient.invalidateQueries({ queryKey: ['admin-blog-posts'] })
    },
    onError: err => toast.error(err.message),
  })

  async function openEdit(post: PostListItem) {
    try {
      const detail = await adminFetch<PostDetail>(`/api/admin/blog/posts/${encodeURIComponent(post.id)}`)
      const isStatic = post.source === 'static' || detail.readOnlyStatic === true
      setReadOnlyView(!d1Writable || !canWrite)
      setEditingId(isStatic ? null : detail.id)
      setCloningFromStatic(isStatic && d1Writable && canWrite)
      setSlug(detail.slug)
      setLocale((detail.locale as typeof locale) || 'en')
      setTitle(detail.title)
      setSummary(detail.summary)
      setCategoryId(detail.categoryId ?? '')
      setTagsText((detail.tags ?? []).join(', '))
      setPostStatus(isStatic ? 'draft' : detail.status)
      setBodyMarkdown(detail.bodyMarkdown)
      baselineRef.current = JSON.stringify({
        slug: detail.slug,
        locale: (detail.locale as typeof locale) || 'en',
        title: detail.title,
        summary: detail.summary,
        categoryId: detail.categoryId ?? '',
        tagsText: (detail.tags ?? []).join(', '),
        postStatus: isStatic ? 'draft' : detail.status,
        bodyMarkdown: detail.bodyMarkdown,
      })
      setEditorOpen(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (zh ? '加载文章详情失败' : 'Failed to load post'))
    }
  }

  function openCreate() {
    setReadOnlyView(false)
    setEditingId(null)
    setCloningFromStatic(false)
    setSlug('')
    setLocale('en')
    setTitle('')
    setSummary('')
    setCategoryId('')
    setTagsText('')
    setPostStatus('draft')
    const initialBody = zh ? '# 文章标题\n\n在此编写 Markdown 正文…' : '# Article Title\n\nWrite Markdown content here…'
    setBodyMarkdown(initialBody)
    baselineRef.current = JSON.stringify({
      slug: '',
      locale: 'en',
      title: '',
      summary: '',
      categoryId: '',
      tagsText: '',
      postStatus: 'draft',
      bodyMarkdown: initialBody,
    })
    setEditorOpen(true)
  }

  async function handleDeletePost(post: PostListItem) {
    const res = await confirm({
      title: zh ? `删除文章「${post.title}」？` : `Delete "${post.title}"?`,
      description: zh ? '此操作将从 D1 动态文章表中永久删除该文章，不可恢复。' : 'This permanently deletes the dynamic D1 blog post.',
      confirmLabel: zh ? '确认删除文章' : 'Delete Post',
      destructive: true,
    })
    if (res.confirmed) {
      deleteMutation.mutate(post.id)
    }
  }

  const previewSrcDoc = useMemo(() => buildMarkdownPreviewDoc(bodyMarkdown, isDark), [bodyMarkdown, isDark])
  const d1Writable = (postsQuery.data?.cmsWritable ?? postsQuery.data?.canWrite) === true
  const categories = categoriesQuery.data?.categories ?? []

  const columns: readonly DataTableColumn<PostListItem>[] = [
    {
      id: 'title',
      header: adminLocale === 'zh' ? '文章' : 'Article',
      cell: row => (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{row.title}</span>
            <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px] uppercase">
              {row.locale}
            </Badge>
          </div>
          <div className="font-mono text-[11px] text-muted-foreground">
            {postPublicHref(row)}
            {row.categoryName ? ` · ${row.categoryName}` : ''}
          </div>
        </div>
      ),
    },
    {
      id: 'source',
      header: adminLocale === 'zh' ? '来源' : 'Source',
      cell: row => (
        <Badge variant={row.source === 'dynamic' ? 'info' : 'outline'} className="text-[10px]">
          {row.source === 'dynamic' ? (zh ? 'D1 动态' : 'D1 Dynamic') : (zh ? '静态 Markdown' : 'Static Markdown')}
        </Badge>
      ),
    },
    {
      id: 'status',
      header: adminLocale === 'zh' ? '状态' : 'Status',
      cell: row => (
        <Badge
          variant={row.status === 'published' ? 'success' : row.status === 'draft' ? 'warning' : 'secondary'}
        >
          {translateStatus(row.status, adminLocale)}
        </Badge>
      ),
    },
    {
      id: 'updated',
      header: adminLocale === 'zh' ? '更新时间' : 'Updated',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.updatedAt, adminLocale),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row => (
        <div className="flex items-center justify-end gap-1">
          {row.source === 'static' || row.status === 'published' || row.status === 'draft' ? (
            <a
              href={postPublicHref(row)}
              target="_blank"
              rel="noreferrer"
              title={row.status !== 'published' ? (zh ? '预览草稿（带 preview=1）' : 'Preview draft') : (zh ? '打开前台文章' : 'Open public post')}
              className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          ) : null}
          {(!canWrite || !d1Writable) && row.source === 'static' ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title={zh ? '查看静态文章' : 'View static post'}
              aria-label={`${zh ? '查看' : 'View'} ${row.title}`}
              onClick={() => void openEdit(row)}
            >
              <Eye className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
          {canWrite && d1Writable ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title={row.source === 'static' ? (zh ? '克隆静态 Markdown 为 D1 草稿（不覆盖原文件）' : 'Clone static Markdown into D1 draft') : `${zh ? '编辑' : 'Edit'} ${row.title}`}
              aria-label={row.source === 'static' ? `${zh ? '克隆为草稿' : 'Clone to draft'} ${row.title}` : `${zh ? '编辑' : 'Edit'} ${row.title}`}
              onClick={() => void openEdit(row)}
            >
              {row.source === 'static' ? (
                <Copy className="size-3.5" aria-hidden="true" />
              ) : (
                <Edit3 className="size-3.5" aria-hidden="true" />
              )}
            </Button>
          ) : null}
          {canWrite && d1Writable && row.source === 'dynamic' ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`${zh ? '删除' : 'Delete'} ${row.title}`}
              onClick={() => void handleDeletePost(row)}
            >
              <Trash2 className="size-3.5 text-destructive-ink" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('posts.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('posts.subtitle')}</p>
        </div>
        {canWrite && d1Writable ? (
          <Button type="button" size="sm" className="gap-1.5" onClick={openCreate}>
            <Plus className="size-4" aria-hidden="true" />
            {zh ? '新建文章' : 'New Post'}
          </Button>
        ) : null}
      </div>

      {!d1Writable && !postsQuery.isLoading ? (
        <div className="space-y-1.5 rounded-[var(--radius-card)] bg-muted/60 px-4 py-3 text-xs leading-relaxed text-muted-foreground ring-1 ring-foreground/8">
          <p className="font-medium text-foreground">
            {adminLocale === 'zh' ? '当前为仓库静态 Markdown 模式（在线博客数据表未就绪）' : 'Static Markdown mode is active (dynamic blog tables are not available)'}
          </p>
          <p>
            {adminLocale === 'zh'
              ? '公开博客前台会正常展示 src/marketing/content/blog/ 目录下的文章。如需修改或发布文章，可直接编辑该目录中的 .md 文件并重新部署。'
              : 'Your public blog continues to serve articles from src/marketing/content/blog/. Edit or add .md files in that directory and redeploy to publish.'}
          </p>
          <p>
            {adminLocale === 'zh'
              ? '如需在后台在线创建与管理文章、分类，请在绑定的 COMMERCE_DB 数据库上应用 commerce/migrations/0009_admin_platform.sql 迁移（或安装 commerce 模块后按部署流程执行迁移）。'
              : 'To enable online drafting and categories in this admin console, apply commerce/migrations/0009_admin_platform.sql on your COMMERCE_DB database (or install the commerce module and run its migrations).'}
          </p>
        </div>
      ) : null}

      <DataTable
        columns={columns}
        rows={postsQuery.data?.items ?? []}
        getRowId={r => r.id}
        total={postsQuery.data?.total ?? 0}
        page={page}
        pageSize={20}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '搜索文章标题或 Slug…' : 'Search title or slug…'}
        isLoading={postsQuery.isLoading}
        isFetching={postsQuery.isFetching}
        error={postsQuery.error}
        onRetry={() => void postsQuery.refetch()}
        toolbarExtra={
          <NativeSelect
            size="sm"
            aria-label={zh ? '按状态筛选' : 'Filter status'}
            wrapperClassName="w-32"
            value={status}
            onChange={e => {
              setStatus(e.target.value)
              setPage(1)
            }}
          >
            <option value="">{zh ? '全部状态' : 'All Statuses'}</option>
            <option value="published">{zh ? '已发布' : 'Published'}</option>
            <option value="draft">{zh ? '草稿' : 'Draft'}</option>
            <option value="archived">{zh ? '已归档' : 'Archived'}</option>
          </NativeSelect>
        }
      />

      <Dialog
        open={editorOpen}
        onOpenChange={open => {
          if (!open) requestCloseEditor()
        }}
      >
        <DialogContent className="flex max-h-[90dvh] w-[min(64rem,calc(100%-2rem))] flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle>
              {readOnlyView
                ? (zh ? '文章只读预览' : 'Read-only article preview')
                : editingId
                  ? (zh ? '编辑动态文章' : 'Edit Dynamic Post')
                  : cloningFromStatic
                    ? (zh ? '克隆静态文章为 D1 草稿' : 'Clone Static Article to D1 Draft')
                    : (zh ? '新建动态文章' : 'Create Dynamic Post')}
            </DialogTitle>
            <DialogDescription>
              {readOnlyView
                ? (zh ? '静态仓库文件为只读内容，可直接预览正文与排版效果。' : 'Repository Markdown files are read-only. Preview the rendered content below.')
                : cloningFromStatic
                  ? (zh ? '原静态仓库文件保持不变；保存会创建该语言的 D1 草稿覆盖项，正式发布前线上静态文章继续展示。' : 'Static repository files remain untouched. Saving creates a draft override for this language without unpublishing the live static article until published.')
                  : (zh ? 'Markdown 编辑器 + 沙箱隔离实时预览；自动同步后台深浅色主题。' : 'Split Markdown editor with sandboxed live preview.')}
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-1 pr-1">
            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-12 space-y-1 sm:col-span-5">
                <label htmlFor="post-field-title" className="block text-[11px] font-medium text-muted-foreground">{zh ? '文章标题' : 'Title'}</label>
                <Input id="post-field-title" value={title} readOnly={readOnlyView} onChange={e => setTitle(e.target.value)} placeholder={zh ? '输入文章标题' : 'Post title'} />
              </div>
              <div className="col-span-12 space-y-1 sm:col-span-3">
                <label htmlFor="post-field-slug" className="block text-[11px] font-medium text-muted-foreground">{zh ? 'URL Slug' : 'Slug'}</label>
                <Input id="post-field-slug" value={slug} readOnly={readOnlyView} onChange={e => setSlug(e.target.value)} placeholder="url-slug" className="font-mono" />
              </div>
              <div className="col-span-6 space-y-1 sm:col-span-2">
                <label htmlFor="post-field-locale" className="block text-[11px] font-medium text-muted-foreground">{zh ? '语言' : 'Locale'}</label>
                <NativeSelect
                  id="post-field-locale"
                  size="sm"
                  aria-label={zh ? '文章语言' : 'Locale'}
                  disabled={readOnlyView}
                  value={locale}
                  onChange={e => setLocale(e.target.value as typeof locale)}
                  className="w-full"
                >
                  {['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt'].map(l => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="col-span-6 space-y-1 sm:col-span-2">
                <label htmlFor="post-field-status" className="block text-[11px] font-medium text-muted-foreground">{zh ? '状态' : 'Status'}</label>
                <NativeSelect
                  id="post-field-status"
                  size="sm"
                  aria-label={zh ? '文章状态' : 'Status'}
                  disabled={readOnlyView}
                  value={postStatus}
                  onChange={e => setPostStatus(e.target.value as typeof postStatus)}
                  className="w-full"
                >
                  <option value="draft">{zh ? '草稿' : 'Draft'}</option>
                  <option value="published">{zh ? '已发布' : 'Published'}</option>
                  <option value="archived">{zh ? '已归档' : 'Archived'}</option>
                </NativeSelect>
              </div>
            </div>

            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-12 space-y-1 sm:col-span-6">
                <label htmlFor="post-field-summary" className="block text-[11px] font-medium text-muted-foreground">{zh ? 'SEO 摘要' : 'Summary'}</label>
                <Input id="post-field-summary" value={summary} readOnly={readOnlyView} onChange={e => setSummary(e.target.value)} placeholder={zh ? '简短 SEO 描述摘要' : 'Short SEO summary'} />
              </div>
              <div className="col-span-12 space-y-1 sm:col-span-3">
                <label htmlFor="post-field-category" className="block text-[11px] font-medium text-muted-foreground">{zh ? '分类' : 'Category'}</label>
                <NativeSelect
                  id="post-field-category"
                  aria-label={zh ? '文章分类' : 'Category'}
                  disabled={readOnlyView}
                  value={categoryId}
                  onChange={e => setCategoryId(e.target.value)}
                >
                  <option value="">{zh ? '未分类' : 'Uncategorized'}</option>
                  {categories.map(cat => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="col-span-12 space-y-1 sm:col-span-3">
                <label htmlFor="post-field-tags" className="block text-[11px] font-medium text-muted-foreground">{zh ? '标签（逗号分隔）' : 'Tags'}</label>
                <Input
                  id="post-field-tags"
                  value={tagsText}
                  readOnly={readOnlyView}
                  onChange={e => setTagsText(e.target.value)}
                  placeholder={zh ? '标签（如 launch, guides）' : 'Tags (comma-separated)'}
                />
              </div>
            </div>

            <div className="grid grid-cols-12 gap-3">
              <div className="col-span-12 space-y-1 lg:col-span-6">
                <label htmlFor="post-field-body" className="block text-[11px] font-medium text-muted-foreground">
                  {zh ? 'Markdown 正文' : 'Markdown'} · <span className="font-mono">{bodyMarkdown.length}</span> {zh ? '字符' : 'chars'}
                </label>
                <Textarea
                  id="post-field-body"
                  value={bodyMarkdown}
                  readOnly={readOnlyView}
                  onChange={e => setBodyMarkdown(e.target.value)}
                  rows={14}
                  className="min-h-[300px] font-mono text-xs leading-relaxed"
                  placeholder={zh ? '编写 Markdown 正文…' : 'Write Markdown…'}
                />
              </div>
              <div className="col-span-12 space-y-1 lg:col-span-6">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-muted-foreground">{zh ? '实时预览' : 'Live Preview'}</span>
                  <span className="text-[10px] text-muted-foreground">{isDark ? (zh ? '深色预览' : 'Dark') : (zh ? '浅色预览' : 'Light')}</span>
                </div>
                <iframe
                  title={zh ? 'Markdown 文章预览' : 'Markdown preview'}
                  sandbox=""
                  srcDoc={previewSrcDoc}
                  className="h-[300px] w-full rounded-[var(--radius-card)] border border-border bg-background"
                />
              </div>
            </div>
          </div>

          <DialogFooter className="shrink-0 border-t border-border/80 pt-3">
            <div className="mr-auto hidden text-xs text-muted-foreground sm:block">
              {!readOnlyView && isEditorDirtyNow() ? (zh ? '● 有未保存更改' : '● Unsaved changes') : null}
            </div>
            <Button type="button" variant="outline" onClick={requestCloseEditor}>
              {readOnlyView ? (zh ? '关闭' : 'Close') : (zh ? '取消' : 'Cancel')}
            </Button>
            {!readOnlyView ? (
              <Button
                type="button"
                disabled={!title.trim() || !slug.trim() || !bodyMarkdown.trim() || saveMutation.isPending}
                onClick={() => saveMutation.mutate()}
              >
                {saveMutation.isPending ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存文章' : 'Save Post')}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {confirmDialog}
    </div>
  )
}
