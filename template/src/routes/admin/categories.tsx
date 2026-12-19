import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { FolderTree, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { useConfirm } from '../../components/patterns/ConfirmDialog'
import { EmptyState } from '../../components/patterns/EmptyState'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent } from '../../components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Skeleton } from '../../components/ui/skeleton'

export const Route = createFileRoute('/admin/categories')({
  component: AdminCategoriesPage,
})

interface CategoryItem {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly postCount: number
}

function slugifyCategory(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/[\s-]+/g, '-')
    .replace(/^-|-$/g, '')
}

function AdminCategoriesPage() {
  const queryClient = useQueryClient()
  const { session } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const { confirm, confirmDialog } = useConfirm()
  const canWrite = hasAdminCapability(session, 'admin.blog.write')

  const [open, setOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [slug, setSlug] = useState('')
  const [slugTouched, setSlugTouched] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')

  const categoriesQuery = useQuery({
    queryKey: ['admin-blog-categories'],
    queryFn: () => adminFetch<{ canWrite: boolean; categories: CategoryItem[] }>('/api/admin/blog/categories'),
  })

  const saveMutation = useMutation({
    mutationFn: () => {
      const body = { slug: slug.trim(), name: name.trim(), description: description.trim() }
      if (editingId) {
        return adminFetch(`/api/admin/blog/categories/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body,
        })
      }
      return adminFetch('/api/admin/blog/categories', { method: 'POST', body })
    },
    onSuccess: async () => {
      toast.success(editingId ? (zh ? '分类已更新' : 'Category updated') : (zh ? '分类已创建' : 'Category created'))
      setOpen(false)
      setEditingId(null)
      setSlug('')
      setSlugTouched(false)
      setName('')
      setDescription('')
      await queryClient.invalidateQueries({ queryKey: ['admin-blog-categories'] })
    },
    onError: err => toast.error(err.message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      adminFetch(`/api/admin/blog/categories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success(zh ? '分类已删除，关联文章已保留' : 'Category deleted')
      await queryClient.invalidateQueries({ queryKey: ['admin-blog-categories'] })
    },
    onError: err => toast.error(err.message),
  })

  async function handleDelete(cat: CategoryItem) {
    const res = await confirm({
      title: zh ? `删除分类「${cat.name}」？` : `Delete category "${cat.name}"?`,
      description: zh
        ? `该分类下现有 ${cat.postCount} 篇文章不会被删除，只会变为「未分类」状态。`
        : 'Existing posts in this category will become uncategorized (never deleted).',
      confirmLabel: zh ? '确认删除分类' : 'Delete Category',
      destructive: true,
    })
    if (res.confirmed) {
      deleteMutation.mutate(cat.id)
    }
  }

  function openCreate() {
    setEditingId(null)
    setName('')
    setSlug('')
    setSlugTouched(false)
    setDescription('')
    setOpen(true)
  }

  function openEdit(cat: CategoryItem) {
    setEditingId(cat.id)
    setName(cat.name)
    setSlug(cat.slug)
    setSlugTouched(true)
    setDescription(cat.description)
    setOpen(true)
  }

  const categories = categoriesQuery.data?.categories ?? []
  const d1Writable = categoriesQuery.data?.canWrite === true

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {zh ? '博客分类管理' : 'Blog Categories'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {zh ? '按主题组织 D1 动态博客内容；静态 Markdown 文章由文件系统目录管理。' : 'Organize dynamic blog content by topic.'}
          </p>
        </div>
        {canWrite && d1Writable ? (
          <Button type="button" size="sm" className="gap-1.5" onClick={openCreate}>
            <Plus className="size-4" aria-hidden="true" />
            {zh ? '新建分类' : 'New Category'}
          </Button>
        ) : null}
      </div>

      {canWrite && !d1Writable && !categoriesQuery.isLoading ? (
        <div className="rounded-[var(--radius-card)] bg-muted/40 px-4 py-3 text-xs text-muted-foreground ring-1 ring-foreground/8">
          {zh
            ? '当前环境未绑定可写的 D1 数据库，仅可查看已有分类；绑定数据库后即可新建或修改动态分类。'
            : 'D1 database is not writable in this environment. Bind D1 to create or edit dynamic categories.'}
        </div>
      ) : null}

      {categoriesQuery.isLoading ? (
        <Skeleton className="h-48 rounded-[var(--radius-card)]" />
      ) : categories.length === 0 ? (
        <EmptyState
          title={zh ? '暂无动态博客分类' : 'No dynamic blog categories yet'}
          description={
            d1Writable
              ? (zh ? '创建第一个分类来组织你的动态文章。' : 'Create your first category to classify dynamic articles.')
              : (zh ? '绑定 D1 数据库后即可创建动态分类。' : 'Bind D1 database to create dynamic categories.')
          }
          action={
            canWrite && d1Writable ? (
              <Button type="button" size="sm" onClick={openCreate}>
                <Plus className="mr-1 size-3.5" aria-hidden="true" />
                {zh ? '新建分类' : 'New Category'}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card>
          <CardContent className="divide-y divide-border/70 p-0">
            {categories.map(cat => (
              <div key={cat.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <FolderTree className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="text-sm font-medium text-foreground">{cat.name}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {cat.slug}
                    </code>
                    <Badge variant="secondary" className="text-[10px]">
                      {zh ? `${cat.postCount} 篇文章` : `${cat.postCount} posts`}
                    </Badge>
                  </div>
                  {cat.description ? <p className="text-xs text-muted-foreground">{cat.description}</p> : null}
                </div>
                {canWrite && d1Writable ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${zh ? '编辑分类' : 'Edit category'} ${cat.name}`}
                      onClick={() => openEdit(cat)}
                    >
                      <Pencil className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${zh ? '删除分类' : 'Delete category'} ${cat.name}`}
                      onClick={() => void handleDelete(cat)}
                    >
                      <Trash2 className="size-4 text-destructive-ink" aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? (zh ? '编辑博客分类' : 'Edit Blog Category') : (zh ? '新建博客分类' : 'Create Blog Category')}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={e => {
              e.preventDefault()
              if (!name.trim() || !slug.trim() || saveMutation.isPending) return
              saveMutation.mutate()
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="cat-name" className="text-xs font-medium text-foreground">{zh ? '分类名称' : 'Name'}</label>
              <Input
                id="cat-name"
                value={name}
                onChange={e => {
                  setName(e.target.value)
                  if (!slugTouched && !editingId) setSlug(slugifyCategory(e.target.value))
                }}
                placeholder={zh ? '例如：产品发布' : 'e.g. Engineering'}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="cat-slug" className="text-xs font-medium text-foreground">{zh ? 'URL Slug（小写字母、数字与连字符）' : 'Slug'}</label>
              <Input
                id="cat-slug"
                value={slug}
                onChange={e => {
                  setSlugTouched(true)
                  setSlug(e.target.value)
                }}
                placeholder="engineering"
                className="font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="cat-desc" className="text-xs font-medium text-foreground">{zh ? '分类说明（可选）' : 'Description (optional)'}</label>
              <Input id="cat-desc" value={description} onChange={e => setDescription(e.target.value)} placeholder={zh ? '一句话说明该分类覆盖的主题' : 'Short summary of this topic'} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button type="submit" disabled={!name.trim() || !slug.trim() || saveMutation.isPending}>
                {editingId ? (zh ? '保存修改' : 'Save Changes') : (zh ? '创建分类' : 'Create')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {confirmDialog}
    </div>
  )
}
