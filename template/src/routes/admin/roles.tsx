import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Pencil, Plus, Power, Save, Shield, ShieldAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { matchPermission, SENSITIVE_PERMISSIONS } from '../../admin/control-plane/ceiling'
import { adminFetch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { DirtyRouteGuard } from '../../admin/ui/dirty-guard'
import { useAdminLocale } from '../../admin/ui/i18n'
import { permResourceLabel, permTitle } from '../../admin/ui/perm-zh'
import { useConfirm } from '../../components/patterns/ConfirmDialog'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Skeleton } from '../../components/ui/skeleton'
import { cn } from '../../lib/cn'

export const Route = createFileRoute('/admin/roles')({
  component: AdminRolesPage,
})

interface RoleItem {
  readonly id: string
  readonly code: string
  readonly name: string
  readonly description: string
  readonly isSystem: boolean
  readonly status: 'active' | 'inactive'
  readonly permissions: string[]
  readonly memberCount: number
}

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

function samePermSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    const setB = new Set(b)
    const setA = new Set(a)
    if (setA.size !== setB.size) return false
    for (const item of setA) if (!setB.has(item)) return false
    return true
  }
  const setB = new Set(b)
  for (const item of new Set(a)) if (!setB.has(item)) return false
  return true
}

function isSensitivePerm(perm: Pick<PermissionItem, 'code' | 'isSensitive'>): boolean {
  return perm.isSensitive === true || SENSITIVE_PERMISSIONS.has(perm.code)
}

function AdminRolesPage() {
  const queryClient = useQueryClient()
  const { session } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const { confirm, confirmDialog } = useConfirm()
  const canWrite = hasAdminCapability(session, 'admin.rbac.write')
  const callerCaps = useMemo(() => new Set(session.principal.capabilities), [session.principal.capabilities])

  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null)
  const [draftPerms, setDraftPerms] = useState<string[] | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [newCode, setNewCode] = useState('')
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [editOpen, setEditOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')

  const rolesQuery = useQuery({
    queryKey: ['admin-rbac-roles'],
    queryFn: () => adminFetch<{ roles: RoleItem[] }>('/api/admin/rbac/roles'),
  })

  const permsQuery = useQuery({
    queryKey: ['admin-rbac-permissions'],
    queryFn: () => adminFetch<{ permissions: PermissionItem[] }>('/api/admin/rbac/permissions'),
  })

  const roles = rolesQuery.data?.roles ?? []
  const permissions = permsQuery.data?.permissions ?? []
  const selectedRole = roles.find(r => r.id === selectedRoleId) ?? roles[0] ?? null
  const activePerms = draftPerms ?? selectedRole?.permissions ?? []

  // Real set comparison: adding then removing a permission back to baseline is clean.
  const basePerms = selectedRole?.permissions ?? []
  const isDirty = draftPerms !== null && !samePermSet(draftPerms, basePerms)

  const commitPerms = (next: string[]) => {
    if (!selectedRole) return
    setDraftPerms(samePermSet(next, selectedRole.permissions) ? null : next)
  }

  const permDiff = useMemo(() => {
    if (!isDirty || !draftPerms || !selectedRole) return { added: 0, removed: 0 }
    const baseSet = new Set(selectedRole.permissions)
    const draftSet = new Set(draftPerms)
    let added = 0
    let removed = 0
    for (const c of draftSet) if (!baseSet.has(c)) added += 1
    for (const c of baseSet) if (!draftSet.has(c)) removed += 1
    return { added, removed }
  }, [isDirty, draftPerms, selectedRole])

  const activePermsSet = useMemo(() => new Set(activePerms), [activePerms])
  const hasRootWildcard = activePerms.includes('*')
  const hasSensitiveGrant = activePerms.some(code => SENSITIVE_PERMISSIONS.has(code) || code === '*')

  const groupedPermissions = useMemo(() => {
    const map = new Map<string, PermissionItem[]>()
    for (const perm of permissions) {
      const list = map.get(perm.resource) ?? []
      list.push(perm)
      map.set(perm.resource, list)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [permissions])

  const createMutation = useMutation({
    mutationFn: () =>
      adminFetch('/api/admin/rbac/roles', {
        method: 'POST',
        body: { code: newCode.trim(), name: newName.trim(), description: newDesc.trim() },
      }),
    onSuccess: async () => {
      toast.success(zh ? '角色已创建' : 'Role created')
      setCreateOpen(false)
      setNewCode('')
      setNewName('')
      setNewDesc('')
      await queryClient.invalidateQueries({ queryKey: ['admin-rbac-roles'] })
    },
    onError: err => toast.error(err.message),
  })

  const updateRoleMutation = useMutation({
    mutationFn: (payload: { roleId: string; name?: string; description?: string; status?: 'active' | 'inactive' }) =>
      adminFetch(`/api/admin/rbac/roles/${encodeURIComponent(payload.roleId)}`, {
        method: 'PATCH',
        body: {
          ...(payload.name !== undefined ? { name: payload.name } : {}),
          ...(payload.description !== undefined ? { description: payload.description } : {}),
          ...(payload.status !== undefined ? { status: payload.status } : {}),
        },
      }),
    onSuccess: async () => {
      toast.success(zh ? '角色信息已更新' : 'Role updated')
      setEditOpen(false)
      await queryClient.invalidateQueries({ queryKey: ['admin-rbac-roles'] })
    },
    onError: err => toast.error(err.message),
  })

  const savePermsMutation = useMutation({
    mutationFn: (payload: { roleId: string; permissions: string[] }) =>
      adminFetch(`/api/admin/rbac/roles/${encodeURIComponent(payload.roleId)}/permissions`, {
        method: 'PUT',
        body: { permissions: payload.permissions },
      }),
    onSuccess: async () => {
      toast.success(zh ? '角色权限矩阵已保存并立即生效' : 'Role permissions saved')
      setDraftPerms(null)
      await queryClient.invalidateQueries({ queryKey: ['admin-rbac-roles'] })
    },
    onError: err => toast.error(err.message),
  })

  const deactivateMutation = useMutation({
    mutationFn: (roleId: string) =>
      adminFetch(`/api/admin/rbac/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success(zh ? '角色已停用（审计记录已保留）' : 'Role deactivated')
      setDraftPerms(null)
      await queryClient.invalidateQueries({ queryKey: ['admin-rbac-roles'] })
    },
    onError: err => toast.error(err.message),
  })

  function togglePerm(code: string) {
    if (!selectedRole || !canWrite) return
    const next = activePerms.includes(code)
      ? activePerms.filter(c => c !== code)
      : [...activePerms, code]
    commitPerms(next)
  }

  function toggleResourceGroup(list: readonly PermissionItem[]) {
    if (!selectedRole || !canWrite) return
    const editable = list.filter(
      perm => matchPermission(perm.code, callerCaps) && !(selectedRole.code === 'super_admin' && perm.code === '*'),
    )
    if (editable.length === 0) return
    const allChecked = editable.every(p => activePerms.includes(p.code))
    if (allChecked) {
      const removeSet = new Set(editable.map(p => p.code))
      commitPerms(activePerms.filter(c => !removeSet.has(c)))
    } else {
      commitPerms([...new Set([...activePerms, ...editable.map(p => p.code)])])
    }
  }

  async function handleSelectRole(role: RoleItem) {
    if (role.id === selectedRole?.id) return
    if (isDirty) {
      const res = await confirm({
        title: zh ? '放弃未保存的权限修改？' : 'Discard unsaved permission changes?',
        description: zh
          ? `当前角色「${selectedRole?.name}」有未保存的权限调整，切换角色将放弃这些更改。`
          : `Switching away from "${selectedRole?.name}" will discard unsaved permission edits.`,
        confirmLabel: zh ? '放弃并切换' : 'Discard & Switch',
        destructive: true,
      })
      if (!res.confirmed) return
    }
    setSelectedRoleId(role.id)
    setDraftPerms(null)
  }

  async function handleDeactivateRole(role: RoleItem) {
    const res = await confirm({
      title: zh ? `停用角色「${role.name}」？` : `Deactivate role "${role.name}"?`,
      description: zh
        ? '停用为软操作：历史审计记录完整保留，已分配该角色的成员将立即失去该角色权限。'
        : 'Deactivating sets the role status to inactive and immediately suspends its permissions for assigned members while preserving audit history.',
      confirmLabel: zh ? '确认停用角色' : t('roles.deactivate'),
      destructive: true,
    })
    if (res.confirmed) {
      deactivateMutation.mutate(role.id)
    }
  }

  return (
    <div className="space-y-6 pb-20">
      <DirtyRouteGuard dirty={isDirty} locale={locale} />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('roles.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('roles.subtitle')}</p>
        </div>
        {canWrite ? (
          <Button type="button" size="sm" className="gap-1.5" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" aria-hidden="true" />
            {t('roles.newRole')}
          </Button>
        ) : null}
      </div>

      {rolesQuery.isLoading ? (
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[270px_minmax(0,1fr)] lg:items-start">
          {/* Sticky left role rail with bounded height */}
          <div className="space-y-2 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:pr-1">
            {roles.map(role => {
              const active = selectedRole?.id === role.id
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => void handleSelectRole(role)}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-[var(--radius-card)] p-3.5 text-left transition-colors',
                    active
                      ? 'bg-card shadow-xs ring-2 ring-ring'
                      : 'bg-card/70 ring-1 ring-foreground/8 hover:bg-card',
                    role.status === 'inactive' && 'opacity-70',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          role.status === 'active' ? 'bg-success' : 'bg-warning',
                        )}
                      />
                      <Shield className="size-3.5 shrink-0 text-primary-ink" aria-hidden="true" />
                      <span className="truncate">{role.name}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {role.status === 'inactive' ? (
                        <Badge variant="warning" className="text-[11px]">
                          {zh ? '已停用' : 'Inactive'}
                        </Badge>
                      ) : null}
                      <Badge variant={role.isSystem ? 'secondary' : 'outline'} className="text-[11px]">
                        {role.isSystem ? (zh ? '系统' : 'System') : (zh ? '自定义' : 'Custom')}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <code className="font-mono">{role.code}</code>
                    <span className="tabular-nums">
                      {role.memberCount} {zh ? '人' : 'members'} · {role.permissions.length} {zh ? '项权限' : 'perms'}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>

          {selectedRole ? (
            <Card className="min-w-0">
              <CardHeader className="flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="text-base">{selectedRole.name}</CardTitle>
                    <Badge variant={selectedRole.status === 'active' ? 'success' : 'warning'} className="text-[10px]">
                      {selectedRole.status === 'active' ? (zh ? '生效中' : 'Active') : (zh ? '已停用' : 'Inactive')}
                    </Badge>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {zh
                        ? `已显式授予 ${activePerms.length}/${permissions.length} 项`
                        : `${activePerms.length}/${permissions.length} explicit`}
                    </span>
                  </div>
                  <CardDescription>
                    {selectedRole.description || `${zh ? '角色编码' : 'Role code'}: ${selectedRole.code}`}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canWrite ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 gap-1 text-xs"
                      onClick={() => {
                        setEditName(selectedRole.name)
                        setEditDesc(selectedRole.description)
                        setEditOpen(true)
                      }}
                    >
                      <Pencil className="size-3" aria-hidden="true" />
                      {zh ? '编辑资料' : 'Edit'}
                    </Button>
                  ) : null}
                  {canWrite && !selectedRole.isSystem && selectedRole.status === 'active' ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 gap-1 text-xs text-destructive-ink hover:text-destructive-ink"
                      onClick={() => void handleDeactivateRole(selectedRole)}
                    >
                      <Power className="size-3.5" aria-hidden="true" />
                      {t('roles.deactivate')}
                    </Button>
                  ) : null}
                  {canWrite && !selectedRole.isSystem && selectedRole.status === 'inactive' ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 gap-1 text-xs"
                      onClick={() => updateRoleMutation.mutate({ roleId: selectedRole.id, status: 'active' })}
                    >
                      {zh ? '重新启用' : 'Reactivate'}
                    </Button>
                  ) : null}
                </div>
              </CardHeader>

              {/* Legend + Wildcard / Sensitive explainer */}
              <div className="space-y-2.5 border-b border-border/60 bg-muted/20 px-6 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full bg-primary" /> {zh ? '显式勾选授权' : 'Explicit grant'}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldAlert className="size-3.5 text-warning-ink" aria-hidden="true" />
                    {zh ? '敏感权限（不被 admin.* 等前缀通配符展开，需单独精确勾选）' : 'Sensitive (requires exact grant; excluded from prefix wildcards)'}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full bg-foreground/25" /> {zh ? '权限天花板锁定（超出你自身能力）' : 'Above your capability ceiling'}
                  </span>
                </div>

                {hasRootWildcard ? (
                  <div className="rounded-lg bg-info/10 px-3 py-2 text-[11px] leading-relaxed text-foreground ring-1 ring-info/25">
                    <strong className="text-info-ink">{zh ? '超级通配符 * 已生效：' : 'Root wildcard * active: '}</strong>
                    {zh
                      ? '该角色包含 "*" 根通配符，自动覆盖全部权限（含所有敏感权限）。* 仅限人类超级管理员角色持有，严禁授予 Admin Agent 密钥。其他非勾选行仍会被 "*" 隐式放行。'
                      : 'This role holds the root "*" wildcard, which matches every permission including sensitive codes. Root "*" is reserved for human super admins and forbidden on Agent keys.'}
                  </div>
                ) : (
                  <div className="text-[11px] leading-relaxed text-muted-foreground">
                    {zh
                      ? '通配规则：admin.* 或 admin.orders.* 可匹配对应前缀下的普通权限，但不会自动包含带 ⚠ 的敏感权限（如退款、积分调整、封禁、改密、设置写入）；敏感权限必须单独勾选。'
                      : 'Wildcard rule: admin.* or admin.orders.* expands only to non-sensitive codes. Codes marked ⚠ always require an explicit exact grant.'}
                    {hasSensitiveGrant ? (
                      <span className="ml-1 text-foreground">{zh ? '当前角色已包含敏感权限。' : 'This role already holds sensitive grants.'}</span>
                    ) : null}
                  </div>
                )}
              </div>

              <CardContent className="pt-4">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {groupedPermissions.map(([resource, list]) => {
                    const checkedCount = list.filter(p => activePerms.includes(p.code)).length
                    const allChecked = checkedCount === list.length && list.length > 0
                    return (
                      <div
                        key={resource}
                        className="flex flex-col gap-2 rounded-[var(--radius-card)] bg-muted/25 p-3 ring-1 ring-foreground/6"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-foreground" title={resource}>
                            {permResourceLabel(resource, locale)}
                            <span className="ml-1 font-mono text-[10px] font-normal text-muted-foreground">{resource}</span>
                          </span>
                          {canWrite ? (
                            <button
                              type="button"
                              onClick={() => toggleResourceGroup(list)}
                              className="shrink-0 text-[10px] font-medium text-primary-ink transition-colors hover:underline"
                            >
                              {allChecked
                                ? (zh ? '清空' : 'Clear')
                                : (zh ? `全选 (${checkedCount}/${list.length})` : `Select (${checkedCount}/${list.length})`)}
                            </button>
                          ) : (
                            <span className="text-[10px] text-muted-foreground tabular-nums">
                              {checkedCount}/{list.length}
                            </span>
                          )}
                        </div>
                        <div className="space-y-1.5">
                          {list.map(perm => {
                            const checked = activePerms.includes(perm.code)
                            const coveredImplicitly = !checked && !hasRootWildcard && matchPermission(perm.code, activePermsSet)
                            const beyondCeiling = !matchPermission(perm.code, callerCaps)
                            const sensitive = isSensitivePerm(perm)
                            const disabled =
                              !canWrite ||
                              beyondCeiling ||
                              (selectedRole.code === 'super_admin' && perm.code === '*')
                            return (
                              <label
                                key={perm.code}
                                title={
                                  beyondCeiling
                                    ? (zh ? '权限天花板限制：超出你自身持有的权限，无法授予' : 'Locked by permission ceiling (exceeds your own capabilities)')
                                    : sensitive
                                      ? (zh ? '敏感权限：admin.* 前缀通配符不会自动包含它，需精确勾选' : 'Sensitive capability: excluded from admin.* wildcard expansion')
                                      : permTitle(perm.description || perm.title, perm.code, locale)
                                }
                                className={cn(
                                  'flex items-start gap-2 rounded-lg bg-card px-2.5 py-2 text-xs ring-1 transition-colors',
                                  checked ? 'ring-primary-ink/40 bg-accent/15' : 'ring-foreground/8',
                                  disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-accent/35',
                                )}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={disabled}
                                  onChange={() => togglePerm(perm.code)}
                                  className="mt-0.5 size-3.5 shrink-0 rounded border-input accent-primary"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <span className="text-xs font-medium text-foreground">
                                      {permTitle(perm.title, perm.code, locale)}
                                    </span>
                                    {sensitive ? (
                                      <ShieldAlert
                                        className="size-3 shrink-0 text-warning-ink"
                                        aria-label={zh ? '敏感权限' : 'Sensitive permission'}
                                      />
                                    ) : null}
                                    {coveredImplicitly ? (
                                      <span className="rounded bg-muted px-1 text-[9px] text-muted-foreground">
                                        {zh ? '通配覆盖' : 'via wildcard'}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="truncate font-mono text-[10px] text-muted-foreground">{perm.code}</div>
                                </div>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}

      {/* Floating Frosted Save Bar when Matrix Has Real Set Diffs */}
      {canWrite && selectedRole && isDirty && draftPerms ? (
        <div className="fixed inset-x-0 bottom-4 z-40 mx-auto flex w-[min(36rem,calc(100%-2rem))] items-center justify-between gap-3 rounded-2xl bg-popover/95 px-4 py-2.5 shadow-xl ring-1 ring-foreground/12 backdrop-blur-xl">
          <div className="text-xs font-medium text-foreground">
            <span>{zh ? `「${selectedRole.name}」权限有未保存更改` : `Unsaved changes for "${selectedRole.name}"`}</span>
            <span className="ml-2 font-mono text-[11px] text-muted-foreground tabular-nums">
              +{permDiff.added} / −{permDiff.removed}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setDraftPerms(null)}>
              {t('common.discard')}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={savePermsMutation.isPending}
              onClick={() => savePermsMutation.mutate({ roleId: selectedRole.id, permissions: [...new Set(draftPerms)] })}
            >
              <Save className="size-3.5" aria-hidden="true" />
              {t('roles.saveMatrix')}
            </Button>
          </div>
        </div>
      ) : null}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '新建自定义角色' : 'Create Custom Role'}</DialogTitle>
            <DialogDescription>
              {zh ? '角色编码使用小写 snake_case（例如 billing_auditor），创建后再在右侧矩阵勾选权限。' : 'Use lowercase snake_case for the role code (e.g. billing_auditor).'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="new-role-code" className="text-xs font-medium text-foreground">{zh ? '角色编码' : 'Role code'}</label>
              <Input id="new-role-code" value={newCode} onChange={e => setNewCode(e.target.value)} placeholder="billing_auditor" className="font-mono" />
            </div>
            <div className="space-y-1">
              <label htmlFor="new-role-name" className="text-xs font-medium text-foreground">{zh ? '显示名称' : 'Display name'}</label>
              <Input id="new-role-name" value={newName} onChange={e => setNewName(e.target.value)} placeholder={zh ? '例如：账务审计员' : 'e.g. Billing Auditor'} />
            </div>
            <div className="space-y-1">
              <label htmlFor="new-role-desc" className="text-xs font-medium text-foreground">{zh ? '职责说明（可选）' : 'Description (optional)'}</label>
              <Input id="new-role-desc" value={newDesc} onChange={e => setNewDesc(e.target.value)} placeholder={zh ? '该角色适用的岗位与权限边界' : 'Scope and responsibility'} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={newCode.trim().length < 2 || newName.trim().length < 1 || createMutation.isPending}
              onClick={() => createMutation.mutate()}
            >
              {zh ? '创建角色' : 'Create Role'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '编辑角色资料' : 'Edit Role Details'}</DialogTitle>
            <DialogDescription>
              {zh ? `更新角色 ${selectedRole?.code} 的显示名称与说明。` : `Update display name and description for ${selectedRole?.code}.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input value={editName} onChange={e => setEditName(e.target.value)} placeholder={zh ? '显示名称' : 'Display name'} />
            <Input value={editDesc} onChange={e => setEditDesc(e.target.value)} placeholder={zh ? '职责说明' : 'Description'} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={!selectedRole || !editName.trim() || updateRoleMutation.isPending}
              onClick={() => {
                if (!selectedRole) return
                updateRoleMutation.mutate({ roleId: selectedRole.id, name: editName.trim(), description: editDesc.trim() })
              }}
            >
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {confirmDialog}
    </div>
  )
}
