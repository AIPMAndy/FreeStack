import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Check, LayoutGrid, List, Minus, Pencil, Plus, Search, ShieldAlert, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { matchPermission } from '../../admin/control-plane/ceiling'
import { adminFetch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { permResourceLabel, permTitle } from '../../admin/ui/perm-zh'
import { useConfirm } from '../../components/patterns/ConfirmDialog'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card'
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
import { Skeleton } from '../../components/ui/skeleton'
import { cn } from '../../lib/cn'

export const Route = createFileRoute('/admin/permissions')({
  component: AdminPermissionsPage,
})

interface PermissionItem {
  readonly id: string
  readonly code: string
  readonly resource: string
  readonly action: string
  readonly title: string
  readonly description: string
  readonly isSensitive?: boolean
  readonly isBuiltin: boolean
}

interface RoleMatrixItem {
  readonly id: string
  readonly code: string
  readonly name: string
  readonly status: string
  readonly permissions: string[]
  readonly memberCount: number
}

function AdminPermissionsPage() {
  const queryClient = useQueryClient()
  const { session } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const { confirm, confirmDialog } = useConfirm()
  const canWrite = hasAdminCapability(session, 'admin.rbac.write')

  const [viewMode, setViewMode] = useState<'matrix' | 'list'>('matrix')
  const [resourceFilter, setResourceFilter] = useState('__ALL__')
  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [code, setCode] = useState('')
  const [resource, setResource] = useState('')
  const [action, setAction] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [isSensitive, setIsSensitive] = useState(false)

  const [editTarget, setEditTarget] = useState<PermissionItem | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editSensitive, setEditSensitive] = useState(false)

  const permsQuery = useQuery({
    queryKey: ['admin-rbac-permissions'],
    queryFn: () => adminFetch<{ permissions: PermissionItem[] }>('/api/admin/rbac/permissions'),
  })

  const rolesQuery = useQuery({
    queryKey: ['admin-rbac-roles'],
    enabled: viewMode === 'matrix',
    queryFn: () => adminFetch<{ roles: RoleMatrixItem[] }>('/api/admin/rbac/roles'),
  })

  const resources = useMemo(() => {
    const set = new Set((permsQuery.data?.permissions ?? []).map(p => p.resource))
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [permsQuery.data?.permissions])

  const filteredPermissions = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (permsQuery.data?.permissions ?? []).filter(p => {
      if (resourceFilter !== '__ALL__' && p.resource !== resourceFilter) return false
      if (!q) return true
      return (
        p.code.toLowerCase().includes(q) ||
        p.title.toLowerCase().includes(q) ||
        permTitle(p.title, p.code, locale).toLowerCase().includes(q) ||
        p.resource.toLowerCase().includes(q)
      )
    })
  }, [permsQuery.data?.permissions, query, resourceFilter, locale])

  const grouped = useMemo(() => {
    const map = new Map<string, PermissionItem[]>()
    for (const item of filteredPermissions) {
      const bucket = map.get(item.resource) ?? []
      bucket.push(item)
      map.set(item.resource, bucket)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [filteredPermissions])

  const matrixPermissions = useMemo(() => {
    // Keep matrix horizontally scannable: cap columns per resource group or first 40 with prompt to filter.
    return filteredPermissions.slice(0, 40)
  }, [filteredPermissions])

  const createMutation = useMutation({
    mutationFn: () =>
      adminFetch('/api/admin/rbac/permissions', {
        method: 'POST',
        body: {
          code: code.trim(),
          resource: resource.trim(),
          action: action.trim(),
          title: title.trim(),
          description: description.trim(),
          isSensitive,
        },
      }),
    onSuccess: async () => {
      toast.success(zh ? '权限编码已注册' : 'Permission created')
      setCreateOpen(false)
      setCode('')
      setResource('')
      setAction('')
      setTitle('')
      setDescription('')
      setIsSensitive(false)
      await queryClient.invalidateQueries({ queryKey: ['admin-rbac-permissions'] })
    },
    onError: err => toast.error(err.message),
  })

  const updateMutation = useMutation({
    mutationFn: () =>
      adminFetch(`/api/admin/rbac/permissions/${encodeURIComponent(editTarget!.id)}`, {
        method: 'PATCH',
        body: { title: editTitle.trim(), description: editDesc.trim(), isSensitive: editSensitive },
      }),
    onSuccess: async () => {
      toast.success(zh ? '权限说明已更新' : 'Permission updated')
      setEditTarget(null)
      await queryClient.invalidateQueries({ queryKey: ['admin-rbac-permissions'] })
    },
    onError: err => toast.error(err.message),
  })

  const deleteMutation = useMutation({
    mutationFn: (permId: string) =>
      adminFetch(`/api/admin/rbac/permissions/${encodeURIComponent(permId)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success(zh ? '自定义权限已删除' : 'Permission deleted')
      await queryClient.invalidateQueries({ queryKey: ['admin-rbac-permissions'] })
    },
    onError: err => toast.error(err.message),
  })

  async function handleDelete(perm: PermissionItem) {
    const res = await confirm({
      title: zh ? `删除权限「${permTitle(perm.title, perm.code, locale)}」？` : `Delete permission "${perm.code}"?`,
      description: zh
        ? `权限编码 ${perm.code} 将从所有引用它的角色中解除绑定。内置权限不可删除。`
        : 'Removing a custom permission unbinds it from any roles referencing it.',
      confirmLabel: zh ? '确认删除权限' : 'Delete Permission',
      destructive: true,
      requireReason: false,
    })
    if (res.confirmed) {
      deleteMutation.mutate(perm.id)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {zh ? '权限编码与角色矩阵' : 'Permissions Registry & Matrix'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {zh
              ? '细粒度权限编码在 Admin Web 界面与 MCP / REST 控制面同时强制执行；矩阵列头展示真实权限编码。'
              : 'Fine-grained capability codes enforced across both Admin Web UI and MCP/REST control planes.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[var(--radius-button)] bg-muted p-0.5 ring-1 ring-foreground/8">
            <button
              type="button"
              aria-pressed={viewMode === 'matrix'}
              onClick={() => setViewMode('matrix')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-[calc(var(--radius-button)-2px)] px-2.5 py-1.5 text-xs font-medium',
                viewMode === 'matrix' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground',
              )}
            >
              <LayoutGrid className="size-3.5" aria-hidden="true" />
              {zh ? '角色矩阵' : 'Matrix'}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-[calc(var(--radius-button)-2px)] px-2.5 py-1.5 text-xs font-medium',
                viewMode === 'list' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground',
              )}
            >
              <List className="size-3.5" aria-hidden="true" />
              {zh ? '编码列表' : 'Registry'}
            </button>
          </div>
          {canWrite ? (
            <Button type="button" size="sm" className="h-9 gap-1.5" onClick={() => setCreateOpen(true)}>
              <Plus className="size-4" aria-hidden="true" />
              {zh ? '注册权限编码' : 'New Permission'}
            </Button>
          ) : null}
        </div>
      </div>

      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="text-sm">
            {viewMode === 'matrix'
              ? (zh ? '角色 × 真实权限编码矩阵' : 'Role × Permission Code Matrix')
              : (zh ? '权限编码分组列表' : 'Grouped Capability Codes')}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              aria-label={zh ? '按资源筛选' : 'Filter by resource'}
              wrapperClassName="w-40"
              value={resourceFilter}
              onChange={e => setResourceFilter(e.target.value)}
            >
              <option value="__ALL__">{zh ? '全部资源域' : 'All resources'}</option>
              {resources.map(res => (
                <option key={res} value={res}>
                  {permResourceLabel(res, locale)} ({res})
                </option>
              ))}
            </NativeSelect>
            <div className="relative w-56">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={zh ? '搜索权限编码或名称…' : 'Filter permission code…'}
                aria-label={zh ? '搜索权限编码' : 'Filter permission code'}
                className="h-9 pl-8 text-xs"
              />
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {permsQuery.isLoading || (viewMode === 'matrix' && rolesQuery.isLoading) ? (
            <Skeleton className="h-64 rounded-[var(--radius-card)]" />
          ) : viewMode === 'matrix' ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1">
                    <Check className="size-3.5 text-success-ink" /> {zh ? '显式授予' : 'Explicit grant'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Minus className="size-3.5 text-info-ink" /> {zh ? '通配符覆盖（如 admin.* 或 *）' : 'Covered via wildcard'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <ShieldAlert className="size-3 text-warning-ink" /> {zh ? '敏感权限（不可通配展开）' : 'Sensitive'}
                  </span>
                </div>
                <span>
                  {filteredPermissions.length > 40 && resourceFilter === '__ALL__'
                    ? (zh ? `共 ${filteredPermissions.length} 列，当前展示前 40 列；可筛选资源域查看其余编码` : `Showing 40 of ${filteredPermissions.length} codes — filter a resource group to narrow columns`)
                    : (zh ? `当前显示 ${matrixPermissions.length} 个权限编码列` : `${matrixPermissions.length} permission columns`)}
                </span>
              </div>

              <div className="max-h-[68vh] overflow-auto rounded-[var(--radius-card)] ring-1 ring-foreground/10">
                <table className="w-max border-separate border-spacing-0 text-left text-xs">
                  <thead>
                    <tr>
                      <th className="sticky top-0 left-0 z-30 min-w-[200px] max-w-[230px] border-r border-b border-border bg-muted px-3 py-3 font-semibold text-foreground shadow-[2px_0_4px_-2px_rgba(0,0,0,0.12)]">
                        {zh ? '角色 \\ 权限编码' : 'Role \\ Code'}
                      </th>
                      {matrixPermissions.map(perm => (
                        <th
                          key={perm.code}
                          scope="col"
                          title={`${perm.code} — ${permTitle(perm.title, perm.code, locale)}`}
                          className="sticky top-0 z-20 min-w-[148px] max-w-[180px] border-b border-border bg-muted px-2.5 py-2.5 align-bottom font-normal"
                        >
                          <div className="flex items-start gap-1">
                            <code className="break-all font-mono text-[10px] leading-tight font-semibold text-foreground">
                              {perm.code}
                            </code>
                            {perm.isSensitive ? (
                              <ShieldAlert className="size-3 shrink-0 text-warning-ink" aria-label={zh ? '敏感权限' : 'Sensitive'} />
                            ) : null}
                          </div>
                          <div className="mt-1 line-clamp-2 text-[10px] leading-tight text-muted-foreground">
                            {permTitle(perm.title, perm.code, locale)}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(rolesQuery.data?.roles ?? []).map(role => {
                      const granted = new Set(role.permissions)
                      const hasStar = granted.has('*')
                      return (
                        <tr key={role.id} className="group hover:bg-accent/25">
                          <th
                            scope="row"
                            className="sticky left-0 z-10 border-r border-b border-border bg-card px-3 py-2.5 text-left font-normal shadow-[2px_0_4px_-2px_rgba(0,0,0,0.12)] group-hover:bg-accent/25"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-semibold text-foreground">{role.name}</span>
                              <Badge variant={role.status === 'active' ? 'secondary' : 'outline'} className="shrink-0 text-[9px]">
                                {role.memberCount} {zh ? '人' : 'users'}
                              </Badge>
                            </div>
                            <div className="font-mono text-[10px] text-muted-foreground">{role.code}</div>
                          </th>
                          {matrixPermissions.map(perm => {
                            const direct = granted.has(perm.code)
                            const viaWildcard = !direct && matchPermission(perm.code, granted)
                            return (
                              <td key={`${role.id}:${perm.code}`} className="border-b border-border/60 px-2.5 py-2.5 text-center">
                                {direct ? (
                                  <span
                                    title={hasStar ? `${perm.code} (${zh ? '显式 * 通配覆盖' : 'granted by *'})` : `${perm.code} (${zh ? '显式勾选' : 'explicit'})`}
                                    className="inline-flex size-6 items-center justify-center rounded-full bg-success/15 text-success-ink"
                                  >
                                    <Check className="size-3.5" aria-label={zh ? '显式授予' : 'Granted'} />
                                  </span>
                                ) : viaWildcard ? (
                                  <span
                                    title={zh ? `通过通配符隐式覆盖 ${perm.code}` : `Covered via wildcard for ${perm.code}`}
                                    className="inline-flex size-6 items-center justify-center rounded-full bg-info/15 text-info-ink"
                                  >
                                    <Minus className="size-3.5" aria-label={zh ? '通配覆盖' : 'Via wildcard'} />
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground/35" title={zh ? '未授予' : 'Not granted'}><span aria-hidden="true">·</span><span className="sr-only">{zh ? '未授予' : 'Not granted'}</span></span>
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {zh
                  ? '首列角色与顶部编码列均已冻结（sticky），横向与纵向滚动时始终对齐可读；调整角色授权请前往「角色权限」页面。'
                  : 'Both the first role column and top code header row are sticky for clean 2D scrolling. Edit grants in Roles & Permissions.'}
              </p>
            </div>
          ) : grouped.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">{zh ? '没有匹配的权限编码。' : 'No matching permissions.'}</div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {grouped.map(([resName, items]) => (
                <Card key={resName}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between text-xs text-foreground">
                      <span>
                        {permResourceLabel(resName, locale)}
                        <span className="ml-1.5 font-mono text-[10px] font-normal text-muted-foreground">{resName}</span>
                      </span>
                      <Badge variant="secondary" className="text-[10px]">
                        {items.length}
                      </Badge>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="divide-y divide-border/70">
                    {items.map(perm => (
                      <div key={perm.code} className="flex items-start justify-between gap-2 py-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                              {perm.code}
                            </code>
                            <span className="text-xs font-medium text-foreground">{permTitle(perm.title, perm.code, locale)}</span>
                            {perm.isSensitive ? (
                              <Badge variant="warning" className="gap-0.5 px-1.5 py-0 text-[10px]">
                                <ShieldAlert className="size-2.5" aria-hidden="true" />
                                {zh ? '敏感' : 'Sensitive'}
                              </Badge>
                            ) : null}
                            <Badge variant={perm.isBuiltin ? 'secondary' : 'outline'} className="text-[10px]">
                              {perm.isBuiltin ? (zh ? '内置' : 'System') : (zh ? '自定义' : 'Custom')}
                            </Badge>
                          </div>
                          {perm.description ? (
                            <p className="mt-0.5 text-[11px] text-muted-foreground">{perm.description}</p>
                          ) : null}
                        </div>
                        {canWrite && !perm.isBuiltin ? (
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              aria-label={`${zh ? '编辑权限' : 'Edit permission'} ${perm.code}`}
                              onClick={() => {
                                setEditTarget(perm)
                                setEditTitle(perm.title)
                                setEditDesc(perm.description)
                                setEditSensitive(perm.isSensitive === true)
                              }}
                            >
                              <Pencil className="size-3.5" aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              aria-label={`${zh ? '删除权限' : 'Delete permission'} ${perm.code}`}
                              onClick={() => void handleDelete(perm)}
                            >
                              <Trash2 className="size-3.5 text-destructive-ink" aria-hidden="true" />
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '注册自定义权限编码' : 'Register Custom Permission'}</DialogTitle>
            <DialogDescription>
              {zh ? '使用点分隔的小写编码（例如 reports.export），随后在角色页面勾选授权。' : 'Dot-delimited lowercase code, e.g. reports.export.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="perm-new-code" className="text-xs font-medium text-foreground">{zh ? '权限编码' : 'Code'}</label>
              <Input id="perm-new-code" value={code} onChange={e => {
                const next = e.target.value
                setCode(next)
                const parts = next.split('.').filter(Boolean)
                if (parts.length >= 2) {
                  setResource(parts[0] ?? '')
                  setAction(parts.slice(1).join('_'))
                }
              }} placeholder="reports.export" className="font-mono" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor="perm-new-res" className="text-xs font-medium text-foreground">{zh ? '资源域' : 'Resource'}</label>
                <Input id="perm-new-res" value={resource} onChange={e => setResource(e.target.value)} placeholder="reports" className="font-mono" />
              </div>
              <div className="space-y-1">
                <label htmlFor="perm-new-act" className="text-xs font-medium text-foreground">{zh ? '动作' : 'Action'}</label>
                <Input id="perm-new-act" value={action} onChange={e => setAction(e.target.value)} placeholder="export" className="font-mono" />
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor="perm-new-title" className="text-xs font-medium text-foreground">{zh ? '英文标题' : 'Title'}</label>
              <Input id="perm-new-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Export reports" />
            </div>
            <div className="space-y-1">
              <label htmlFor="perm-new-desc" className="text-xs font-medium text-foreground">{zh ? '说明（可选）' : 'Description (optional)'}</label>
              <Input id="perm-new-desc" value={description} onChange={e => setDescription(e.target.value)} placeholder={zh ? '权限用途说明' : 'Purpose of this capability'} />
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={isSensitive}
                onChange={e => setIsSensitive(e.target.checked)}
                className="size-3.5 rounded accent-primary"
              />
              {zh ? '标记为敏感权限（不被前缀通配符自动展开）' : 'Mark as sensitive (excluded from prefix wildcard expansion)'}
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button
              type="button"
              disabled={!code.trim() || !resource.trim() || !action.trim() || !title.trim() || createMutation.isPending}
              onClick={() => createMutation.mutate()}
            >
              {zh ? '注册权限' : 'Register'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editTarget)} onOpenChange={open => { if (!open) setEditTarget(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '编辑权限编码' : 'Edit Permission'}</DialogTitle>
            <DialogDescription>
              {zh ? `修改 ${editTarget?.code} 的显示标题、说明与敏感级别。` : `Update label, description, and sensitivity for ${editTarget?.code}.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="perm-edit-title" className="text-xs font-medium text-foreground">{zh ? '英文标题' : 'Title'}</label>
              <Input id="perm-edit-title" value={editTitle} onChange={e => setEditTitle(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label htmlFor="perm-edit-desc" className="text-xs font-medium text-foreground">{zh ? '说明' : 'Description'}</label>
              <Input id="perm-edit-desc" value={editDesc} onChange={e => setEditDesc(e.target.value)} />
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={editSensitive}
                onChange={e => setEditSensitive(e.target.checked)}
                className="size-3.5 rounded accent-primary"
              />
              {zh ? '敏感权限' : 'Sensitive permission'}
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditTarget(null)}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button
              type="button"
              disabled={!editTitle.trim() || updateMutation.isPending}
              onClick={() => updateMutation.mutate()}
            >
              {zh ? '保存修改' : 'Save Changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {confirmDialog}
    </div>
  )
}
