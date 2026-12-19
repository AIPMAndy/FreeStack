import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, Ban, Coins, Eye, Gift, KeyRound, Shield, ShieldAlert, UserCheck } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  adminFetch,
  formatEpoch,
  formatMoney,
  hasAdminCapability,
  navigateInternalHref,
} from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { translateRoleCode, translateStatus } from '../../admin/ui/labels'
import { ConfirmDialog } from '../../components/patterns/ConfirmDialog'
import { CopyButton } from '../../components/patterns/CopyButton'
import { Timeline, type TimelineViewItem } from '../../components/patterns/Timeline'
import { avatarInitials, avatarToneClass } from '../../components/patterns/UserCell'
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
import { NativeSelect } from '../../components/ui/native-select'
import { Skeleton } from '../../components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { collectClientAdminUserDetailSections } from '../../kernel/client-module-registry'
import { cn } from '../../lib/cn'

export const Route = createFileRoute('/admin/users_/$id')({
  component: AdminUserDetailPage,
})

interface UserDetailResponse {
  user: {
    userId: string
    displayName: string | null
    emailVerified: boolean
    authKind: string
    hasPassword: boolean
    activeSessions: number
    status: 'active' | 'banned' | 'deleted'
    bannedAt: number | null
    bannedUntil: number | null
    banReason: string | null
    isRootOwner?: boolean
  }
  antiAbuse?: {
    aliasNormalizationEnabled: boolean
    emailVerified: boolean
    aliasCount: number
  }
  welcomeBonus?: {
    enabled: boolean
    claimed: boolean
    benefitCode: string
    units: number
    orderId: string | null
    chargeId: string | null
    claimedAt: number | null
  }
  accounts: Array<{ accountId: string; kind: string; role: string; balance: number }>
  roles: Array<{ id: string; code: string; name: string }>
  attribution: Record<string, string | number | null> | null
  subscriptions: Array<{
    id: string
    sku: string
    provider: string
    subscriptionStatus: string | null
    currentPeriodEnd: number | null
  }>
  recentOrders: Array<{
    id: string
    sku: string
    provider: string
    status: string
    minorAmount: number
    currency: string
    units: number
    created: number
  }>
  ticketCount: number
  catalogProducts: Array<{ sku: string; kind: string; units: number; currency: string; amount: number; interval?: string }>
}

interface TimelineApiItem {
  id: string
  kind: string
  timestampMs: number
  title: string
  summary?: string
  href?: string
}

interface TimelineResponse {
  items: TimelineApiItem[]
  nextCursor: string | null
  hasMore: boolean
}

function toViewItem(item: TimelineApiItem): TimelineViewItem {
  return {
    id: item.id,
    kind: item.kind,
    atMs: item.timestampMs,
    title: item.title,
    subtitle: item.summary,
    href: item.href,
  }
}

const TIMELINE_KINDS = [
  'user_signup',
  'signup_bonus_granted',
  'order_paid',
  'order_created',
  'credit_adjust',
  'media_job',
  'support_ticket',
  'redeem_applied',
  'redeem_revoked',
  'view_as_started',
  'view_as_ended',
  'view_as_write_blocked',
  'user_event',
  'admin_audit',
]

function AdminUserDetailPage() {
  const { id } = Route.useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { session } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'

  // Timeline state scoped by filter signature so query refetches never wipe expanded pages
  const [selectedKinds, setSelectedKinds] = useState<string[]>([])
  const [direction, setDirection] = useState<'desc' | 'asc'>('desc')
  const [extraPageState, setExtraPageState] = useState<{
    scope: string
    items: TimelineViewItem[]
    cursor: string | null | undefined
  }>({ scope: '', items: [], cursor: undefined })
  const [loadingMore, setLoadingMore] = useState(false)

  const kindsKey = selectedKinds.join(',')
  const timelineScope = `${id}:${kindsKey}:${direction}`
  const extraItems = extraPageState.scope === timelineScope ? extraPageState.items : []
  const extraCursor = extraPageState.scope === timelineScope ? extraPageState.cursor : undefined

  // Rescue modal state
  const [banOpen, setBanOpen] = useState(false)
  const [banDuration, setBanDuration] = useState<'86400' | '604800' | '2592000' | 'permanent'>('86400')
  const [pwOpen, setPwOpen] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [pwReason, setPwReason] = useState('')

  const [creditOpen, setCreditOpen] = useState(false)
  const [creditAccountId, setCreditAccountId] = useState('')
  const [creditDelta, setCreditDelta] = useState('100')
  const [creditReason, setCreditReason] = useState('')
  const [creditPreview, setCreditPreview] = useState<{ balanceBefore: number; balanceAfter: number } | null>(null)

  const [grantOpen, setGrantOpen] = useState(false)
  const [grantAccountId, setGrantAccountId] = useState('')
  const [grantSku, setGrantSku] = useState('')
  const [grantPeriods, setGrantPeriods] = useState('1')
  const [grantReason, setGrantReason] = useState('')

  const [roleToAssign, setRoleToAssign] = useState('')
  const [revokeRoleTarget, setRevokeRoleTarget] = useState<{ id: string; name: string } | null>(null)

  const [viewAsOpen, setViewAsOpen] = useState(false)
  const [viewAsAccountId, setViewAsAccountId] = useState('')
  const [viewAsReason, setViewAsReason] = useState('')

  const detailQuery = useQuery({
    queryKey: ['admin-user-detail', id, session.principal.actorId],
    queryFn: () => adminFetch<UserDetailResponse>(`/api/admin/users/${encodeURIComponent(id)}`),
  })

  const rolesListQuery = useQuery({
    queryKey: ['admin-rbac-roles'],
    enabled: hasAdminCapability(session, 'admin.rbac.read'),
    queryFn: () => adminFetch<{ roles: Array<{ id: string; code: string; name: string; status: string }> }>('/api/admin/rbac/roles'),
  })

  const timelineQuery = useQuery({
    queryKey: ['admin-user-timeline', id, kindsKey, direction, session.principal.actorId],
    queryFn: async () => {
      const res = await adminFetch<TimelineResponse>(`/api/admin/users/${encodeURIComponent(id)}/timeline`, {
        query: {
          direction,
          limit: 20,
          kinds: kindsKey || undefined,
        },
      })
      return { ...res, items: res.items.map(toViewItem) }
    },
  })

  const accounts = detailQuery.data?.accounts ?? []
  const personalAccount = accounts.find(a => a.kind === 'personal') ?? accounts[0]
  const effectiveCreditAccount =
    accounts.find(a => a.accountId === creditAccountId) ?? personalAccount
  const effectiveGrantAccount =
    accounts.find(a => a.accountId === grantAccountId) ?? personalAccount

  const effectiveCursor = extraCursor !== undefined ? extraCursor : (timelineQuery.data?.nextCursor ?? null)

  async function refreshAll() {
    setExtraPageState({ scope: timelineScope, items: [], cursor: undefined })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-user-detail', id] }),
      queryClient.invalidateQueries({ queryKey: ['admin-user-timeline', id] }),
    ])
  }

  const banMutation = useMutation({
    mutationFn: (payload: { action: 'ban' | 'unban'; reason: string; expiresAt?: number | null }) =>
      adminFetch(`/api/admin/users/${encodeURIComponent(id)}/${payload.action}`, {
        method: 'POST',
        body: {
          reason: payload.reason,
          ...(payload.action === 'ban' ? { expiresAt: payload.expiresAt ?? null } : {}),
        },
      }),
    onSuccess: async () => {
      toast.success(zh ? '用户账号状态已更新' : 'User status updated')
      await refreshAll()
    },
    onError: err => toast.error(err.message),
  })

  const pwMutation = useMutation({
    mutationFn: () =>
      adminFetch(`/api/admin/users/${encodeURIComponent(id)}/password`, {
        method: 'POST',
        body: { newPassword, reason: pwReason },
      }),
    onSuccess: async () => {
      toast.success(zh ? '密码已重置，该用户全部登录会话已强制下线' : 'Password updated and all active sessions revoked')
      await refreshAll()
    },
    onError: err => toast.error(err.message),
  })

  const creditRequestIdRef = useRef<string | null>(null)
  const grantRequestIdRef = useRef<string | null>(null)

  const handleCreditOpenChange = (open: boolean) => {
    setCreditOpen(open)
    creditRequestIdRef.current = open ? crypto.randomUUID() : null
  }

  const handleGrantOpenChange = (open: boolean) => {
    setGrantOpen(open)
    grantRequestIdRef.current = open ? crypto.randomUUID() : null
  }

  const creditMutation = useMutation({
    mutationFn: (previewOnly: boolean) => {
      let requestId: string | undefined
      if (!previewOnly) {
        if (!creditRequestIdRef.current) creditRequestIdRef.current = crypto.randomUUID()
        requestId = creditRequestIdRef.current
      }
      return adminFetch<{ balanceBefore: number; balanceAfter: number }>('/api/admin/credits/adjust', {
        method: 'POST',
        body: {
          accountId: effectiveCreditAccount?.accountId,
          delta: Number(creditDelta),
          reason: creditReason || 'Preview check',
          previewOnly,
          ...(requestId ? { requestId } : {}),
        },
      })
    },
    onSuccess: async (res, previewOnly) => {
      if (previewOnly) {
        setCreditPreview({ balanceBefore: res.balanceBefore, balanceAfter: res.balanceAfter })
      } else {
        toast.success(zh ? `积分已调整：${res.balanceBefore} → ${res.balanceAfter}` : `Credits adjusted: ${res.balanceBefore} → ${res.balanceAfter}`)
        creditRequestIdRef.current = null
        setCreditReason('')
        setCreditPreview(null)
        await refreshAll()
      }
    },
    onError: err => toast.error(err.message),
  })

  const grantMutation = useMutation({
    mutationFn: () => {
      if (!grantRequestIdRef.current) grantRequestIdRef.current = crypto.randomUUID()
      const requestId = grantRequestIdRef.current
      return adminFetch(`/api/admin/users/${encodeURIComponent(id)}/grant-plan`, {
        method: 'POST',
        body: {
          accountId: effectiveGrantAccount?.accountId,
          sku: grantSku,
          periods: Number(grantPeriods),
          reason: grantReason,
          requestId,
        },
      })
    },
    onSuccess: async () => {
      toast.success(zh ? '套餐/积分包直授成功' : 'Plan granted successfully')
      grantRequestIdRef.current = null
      setGrantReason('')
      await refreshAll()
    },
    onError: err => toast.error(err.message),
  })

  const assignRoleMutation = useMutation({
    mutationFn: (roleId: string) =>
      adminFetch(`/api/admin/users/${encodeURIComponent(id)}/roles`, {
        method: 'POST',
        body: { roleId },
      }),
    onSuccess: async () => {
      toast.success(zh ? '角色已授予' : 'Role assigned')
      setRoleToAssign('')
      await refreshAll()
    },
    onError: err => toast.error(err.message),
  })

  const revokeRoleMutation = useMutation({
    mutationFn: (roleId: string) =>
      adminFetch(`/api/admin/users/${encodeURIComponent(id)}/roles/${encodeURIComponent(roleId)}`, {
        method: 'DELETE',
      }),
    onSuccess: async () => {
      toast.success(zh ? '角色已撤销' : 'Role revoked')
      await refreshAll()
    },
    onError: err => toast.error(err.message),
  })

  const viewAsMutation = useMutation({
    mutationFn: () =>
      adminFetch<{ ok: true; redirectTo?: string }>('/api/admin/view-as/start', {
        method: 'POST',
        body: {
          targetUserId: id,
          ...(viewAsAccountId ? { targetAccountId: viewAsAccountId } : {}),
          reason: viewAsReason.trim(),
        },
      }),
    onSuccess: async res => {
      await queryClient.cancelQueries()
      queryClient.clear()
      window.location.assign(res.redirectTo || '/account')
    },
    onError: err => toast.error(err.message),
  })

  async function handleLoadMoreTimeline() {
    if (!effectiveCursor || loadingMore) return
    setLoadingMore(true)
    try {
      const res = await adminFetch<TimelineResponse>(`/api/admin/users/${encodeURIComponent(id)}/timeline`, {
        query: {
          cursor: effectiveCursor,
          direction,
          limit: 20,
          kinds: kindsKey || undefined,
        },
      })
      const capturedScope = timelineScope
      setExtraPageState(prev => {
        const base = prev.scope === capturedScope ? prev.items : []
        const seen = new Set(base.map(i => i.id))
        const incoming = res.items.map(toViewItem).filter(item => !seen.has(item.id))
        return {
          scope: capturedScope,
          items: [...base, ...incoming],
          cursor: res.nextCursor,
        }
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (zh ? '加载更多时间线记录失败' : 'Failed to load more timeline items'))
    } finally {
      setLoadingMore(false)
    }
  }

  if (detailQuery.isLoading) {
    return <Skeleton className="h-96 rounded-[var(--radius-card)]" />
  }

  const data = detailQuery.data
  if (!data) {
    return <div className="text-sm text-muted-foreground">{zh ? '未找到该用户（可能已删除或不属于当前环境）。' : 'User not found.'}</div>
  }

  const mergedTimeline = [...(timelineQuery.data?.items ?? []), ...extraItems]
  const isBanned = data.user.status === 'banned'
  const canStartViewAs =
    session.principal.kind !== 'admin_agent' &&
    hasAdminCapability(session, 'admin.users.view_as') &&
    data.user.userId !== session.principal.userId &&
    data.user.status !== 'deleted' &&
    !data.user.isRootOwner &&
    !data.user.authKind.startsWith('owner')
  const effectiveViewAsAccount =
    accounts.find(a => a.accountId === viewAsAccountId) ?? personalAccount
  const activeRoles = (rolesListQuery.data?.roles ?? []).filter(r => r.status === 'active')
  const selectedGrantProduct = data.catalogProducts.find(p => p.sku === grantSku) ?? data.catalogProducts[0]
  const parsedGrantPeriods = Math.min(120, Math.max(1, Number.parseInt(grantPeriods, 10) || 1))
  const estimatedGrantUnits = selectedGrantProduct ? selectedGrantProduct.units * parsedGrantPeriods : 0

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={zh ? '返回用户列表' : 'Back to users'}
            onClick={() => void navigate({ to: '/admin/users' })}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </Button>
          <div
            aria-hidden="true"
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold ring-1 ring-inset',
              avatarToneClass(data.user.userId),
            )}
          >
            {avatarInitials(data.user.displayName, data.user.userId)}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-xl font-semibold tracking-tight text-foreground">
                {data.user.displayName || data.user.userId}
              </h1>
              <Badge variant={isBanned ? 'destructive' : data.user.status === 'active' ? 'success' : 'outline'}>
                {translateStatus(data.user.status, locale)}
              </Badge>
              {data.user.emailVerified ? <Badge variant="info">{zh ? '邮箱已验证' : 'Verified Email'}</Badge> : null}
              {data.welcomeBonus?.claimed ? (
                <Badge variant="success" className="gap-1">
                  <Gift className="size-3" aria-hidden="true" />
                  {zh
                    ? `新人礼遇已领取 (+${data.welcomeBonus.units})`
                    : `Welcome Bonus Claimed (+${data.welcomeBonus.units})`}
                </Badge>
              ) : data.welcomeBonus?.enabled ? (
                <Badge variant="outline" className="text-[11px]">
                  {zh ? '新人礼遇未领取' : 'Welcome Bonus: Not Claimed'}
                </Badge>
              ) : null}
              {data.antiAbuse && data.antiAbuse.aliasCount > 0 ? (
                <Badge variant="secondary" className="text-[11px] tabular-nums">
                  {zh
                    ? `归一化别名记录：${data.antiAbuse.aliasCount}`
                    : `Canonical aliases: ${data.antiAbuse.aliasCount}`}
                </Badge>
              ) : null}
            </div>
            <div className="mt-0.5 flex items-center gap-1 font-mono text-xs text-muted-foreground">
              <span>{data.user.userId}</span>
              <CopyButton value={data.user.userId} />
            </div>
            {isBanned ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {zh ? '封禁期限：' : 'Ban duration: '}
                <span className="font-medium text-foreground">
                  {data.user.bannedUntil
                    ? (zh
                        ? `至 ${formatEpoch(data.user.bannedUntil, locale)}（到期自动解封）`
                        : `Expires ${formatEpoch(data.user.bannedUntil, locale)} (auto-unbans)`)
                    : (zh ? '永久封禁（无到期时间）' : 'Permanent (no expiry)')}
                </span>
              </p>
            ) : null}
          </div>
        </div>

        {/* 5 Rescue Actions Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {canStartViewAs && personalAccount ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 border-warning/45 text-warning-ink hover:bg-warning/12"
              onClick={() => {
                setViewAsAccountId(personalAccount.accountId)
                setViewAsReason('')
                setViewAsOpen(true)
              }}
            >
              <Eye className="size-3.5" aria-hidden="true" />
              {zh ? '只读排障 (15 分钟)' : 'View-As (15m Read-Only)'}
            </Button>
          ) : null}
          {hasAdminCapability(session, 'admin.credits.adjust') && personalAccount ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => {
                setCreditAccountId(personalAccount.accountId)
                setCreditPreview(null)
                handleCreditOpenChange(true)
              }}
            >
              <Coins className="size-3.5" aria-hidden="true" />
              {locale === 'zh' ? '调整积分' : 'Adjust Credits'}
            </Button>
          ) : null}
          {hasAdminCapability(session, 'admin.plans.grant') && personalAccount ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => {
                setGrantAccountId(personalAccount.accountId)
                setGrantSku(data.catalogProducts[0]?.sku ?? '')
                setGrantPeriods('1')
                handleGrantOpenChange(true)
              }}
            >
              <Gift className="size-3.5" aria-hidden="true" />
              {locale === 'zh' ? '直授套餐' : 'Grant Plan'}
            </Button>
          ) : null}
          {hasAdminCapability(session, 'admin.passwords.reset') ? (
            <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => setPwOpen(true)}>
              <KeyRound className="size-3.5" aria-hidden="true" />
              {locale === 'zh' ? '重置密码' : 'Set Password'}
            </Button>
          ) : null}
          {hasAdminCapability(session, 'admin.users.ban') ? (
            <Button
              type="button"
              variant={isBanned ? 'default' : 'destructive'}
              size="sm"
              className="gap-1.5"
              onClick={() => {
                setBanDuration('86400')
                setBanOpen(true)
              }}
            >
              {isBanned ? <UserCheck className="size-3.5" aria-hidden="true" /> : <Ban className="size-3.5" aria-hidden="true" />}
              {isBanned ? (locale === 'zh' ? '解封用户' : 'Unban User') : locale === 'zh' ? '封禁用户' : 'Ban User'}
            </Button>
          ) : null}
        </div>
      </div>

      {/* 360° Cards Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">{locale === 'zh' ? '账户与积分余额' : 'Accounts & Balances'}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-sm">
            {data.accounts.map(acc => (
              <div key={acc.accountId} className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">
                    {acc.kind === 'personal' ? (zh ? '个人账户' : 'Personal') : (zh ? '团队空间' : 'Team')} · {acc.role === 'owner' ? (zh ? '所有者' : 'Owner') : acc.role}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">{acc.accountId}</div>
                </div>
                <span className="font-display text-base font-semibold tabular-nums">{acc.balance.toLocaleString()}</span>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-muted-foreground">
              <span>{zh ? '活跃会话' : 'Active sessions'}: {data.user.activeSessions}</span>
              <span>·</span>
              <button
                type="button"
                className="underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => navigateInternalHref(navigate, `/admin/tickets?search=${encodeURIComponent(data.user.userId)}`)}
              >
                {zh ? '工单数' : 'Tickets'}: {data.ticketCount}
              </button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-1.5 text-sm">
              <Shield className="size-4" aria-hidden="true" />
              {locale === 'zh' ? 'RBAC 管理员角色' : 'RBAC Roles'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {data.roles.length === 0 ? (
                <span className="text-xs text-muted-foreground">{zh ? '未分配任何后台管理角色' : 'No admin roles assigned'}</span>
              ) : (
                data.roles.map(role => (
                  <Badge key={role.id} variant={role.code === 'super_admin' ? 'info' : 'secondary'} className="gap-1.5 pr-1">
                    <span>{translateRoleCode(role.code, locale) || role.name}</span>
                    {hasAdminCapability(session, 'admin.rbac.write') ? (
                      <button
                        type="button"
                        aria-label={`${zh ? '撤销角色' : 'Revoke role'} ${role.name}`}
                        onClick={() => setRevokeRoleTarget({ id: role.id, name: role.name })}
                        className="rounded px-1 text-[10px] hover:bg-destructive/20 hover:text-destructive-ink"
                      >
                        ×
                      </button>
                    ) : null}
                  </Badge>
                ))
              )}
            </div>
            {hasAdminCapability(session, 'admin.rbac.write') && rolesListQuery.data ? (
              <div className="flex items-center gap-2">
                <NativeSelect
                  size="sm"
                  aria-label={zh ? '选择要授予的角色' : 'Select role to assign'}
                  value={roleToAssign}
                  onChange={e => setRoleToAssign(e.target.value)}
                >
                  <option value="">{zh ? '选择生效中的角色…' : 'Assign active role…'}</option>
                  {activeRoles.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.code})
                    </option>
                  ))}
                </NativeSelect>
                <Button
                  type="button"
                  size="sm"
                  className="h-8 shrink-0"
                  disabled={!roleToAssign || assignRoleMutation.isPending}
                  onClick={() => assignRoleMutation.mutate(roleToAssign)}
                >
                  {zh ? '添加' : 'Add'}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">{locale === 'zh' ? '首触获客归因' : 'First-Touch Attribution'}</CardTitle>
          </CardHeader>
          <CardContent>
            {data.attribution ? (
              <div className="space-y-3">
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
                  {(
                    [
                      ['UTM Source', zh ? '来源 (Source)' : 'UTM Source', data.attribution.utmSource],
                      ['UTM Medium', zh ? '媒介 (Medium)' : 'UTM Medium', data.attribution.utmMedium],
                      ['UTM Campaign', zh ? '活动 (Campaign)' : 'UTM Campaign', data.attribution.utmCampaign],
                      ['UTM Term', zh ? '关键词 (Term)' : 'UTM Term', data.attribution.utmTerm],
                      ['UTM Content', zh ? '内容 (Content)' : 'UTM Content', data.attribution.utmContent],
                      ['Referrer', zh ? '引荐页 (Referrer)' : 'Referrer', data.attribution.referrer],
                    ] as const
                  ).map(([key, label, val]) => (
                    <div key={key} className="min-w-0">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="truncate font-medium text-foreground" title={val ? String(val) : undefined}>
                        {val ? String(val) : (zh ? '—（未标记）' : '—')}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="border-t border-border/60 pt-2 text-[11px] leading-relaxed text-muted-foreground">
                  {zh ? '国家/地区' : 'Country'}: {data.attribution.country ? String(data.attribution.country) : '—'} · {zh ? '语言' : 'Locale'}: {data.attribution.locale ? String(data.attribution.locale) : '—'}
                  {data.attribution.createdAt ? (
                    <> · {zh ? '首触时间' : 'First touch'}: {formatEpoch(Number(data.attribution.createdAt), locale)}</>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{zh ? '未捕获到首触归因记录（非 A7s 来源或未开启归因）。' : 'No attribution record captured.'}</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Orders & Subscriptions Sub-Tabs */}
      {(data.recentOrders.length > 0 || data.subscriptions.length > 0) ? (
        <Card>
          <CardContent className="pt-5">
            <Tabs defaultValue="orders">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                <TabsList>
                  <TabsTrigger value="orders">
                    {zh ? '订单' : 'Orders'} ({data.recentOrders.length})
                  </TabsTrigger>
                  <TabsTrigger value="subscriptions">
                    {zh ? '订阅' : 'Subscriptions'} ({data.subscriptions.length})
                  </TabsTrigger>
                </TabsList>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground"
                  onClick={() => navigateInternalHref(navigate, `/admin/orders?search=${encodeURIComponent(data.user.userId)}`)}
                >
                  {zh ? '查看该用户全部订单 →' : 'View all in Orders →'}
                </Button>
              </div>
              <TabsContent value="orders" className="space-y-1.5">
                {data.recentOrders.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{zh ? '暂无订单记录。' : 'No orders yet.'}</p>
                ) : (
                  data.recentOrders.slice(0, 8).map(order => (
                    <button
                      key={order.id}
                      type="button"
                      onClick={() => navigateInternalHref(navigate, `/admin/orders?order=${encodeURIComponent(order.id)}`)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/30 px-3 py-2 text-left text-xs transition-colors hover:bg-accent/40"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">{order.sku}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {order.provider}
                        </Badge>
                        <Badge
                          variant={order.status === 'paid' ? 'success' : order.status === 'refunded' ? 'destructive' : 'secondary'}
                          className="text-[10px]"
                        >
                          {translateStatus(order.status, locale)}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-3 text-muted-foreground tabular-nums">
                        <span className="font-medium text-foreground">
                          {order.minorAmount > 0 ? formatMoney(order.minorAmount, order.currency, locale) : `${order.units} ${zh ? '积分' : 'credits'}`}
                        </span>
                        <span>{formatEpoch(order.created, locale)}</span>
                      </div>
                    </button>
                  ))
                )}
              </TabsContent>
              <TabsContent value="subscriptions" className="space-y-1.5">
                {data.subscriptions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{zh ? '暂无订阅记录。' : 'No subscriptions yet.'}</p>
                ) : (
                  data.subscriptions.map(sub => (
                    <div key={sub.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/30 px-3 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">{sub.sku}</span>
                        <Badge variant="outline" className="text-[10px]">{sub.provider}</Badge>
                        <Badge
                          variant={sub.subscriptionStatus === 'active' ? 'success' : 'secondary'}
                          className="text-[10px]"
                        >
                          {translateStatus(sub.subscriptionStatus || 'active', locale)}
                        </Badge>
                      </div>
                      <span className="text-muted-foreground tabular-nums">
                        {zh ? '到期时间' : 'Ends'} {formatEpoch(sub.currentPeriodEnd, locale)}
                      </span>
                    </div>
                  ))
                )}
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      ) : null}

      {/* Plugin User Detail Sections */}
      {collectClientAdminUserDetailSections()
        .filter(sec => !sec.permission || hasAdminCapability(session, sec.permission))
        .map(sec => {
          const SectionComp = sec.Component
          return (
            <Card key={sec.id}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{sec.label}</CardTitle>
              </CardHeader>
              <CardContent>
                <SectionComp userId={id} accountId={personalAccount?.accountId} />
              </CardContent>
            </Card>
          )
        })}

      {/* Pluggable Multi-Source Cursor Timeline (with query-safe navigation) */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{locale === 'zh' ? '360° 全生命周期时间线' : '360° Activity Timeline'}</CardTitle>
          <CardDescription>
            {zh ? '跨订单、积分账本、工单、媒体任务、用户事件与后台审计合并的统一时间线。' : 'Unified chronological feed merged across orders, credits, tickets, media jobs, events, and admin actions.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Timeline
            items={mergedTimeline}
            availableKinds={TIMELINE_KINDS}
            selectedKinds={selectedKinds}
            onToggleKind={kind =>
              setSelectedKinds(prev => (prev.includes(kind) ? prev.filter(k => k !== kind) : [...prev, kind]))
            }
            onClearKinds={() => setSelectedKinds([])}
            direction={direction}
            onToggleDirection={() => setDirection(d => (d === 'desc' ? 'asc' : 'desc'))}
            hasMore={Boolean(effectiveCursor)}
            isLoadingMore={loadingMore}
            onLoadMore={() => void handleLoadMoreTimeline()}
            onNavigate={href => navigateInternalHref(navigate, href)}
          />
        </CardContent>
      </Card>

      {/* Rescue Dialogs */}
      <ConfirmDialog
        open={banOpen}
        onOpenChange={setBanOpen}
        title={isBanned ? (zh ? '解封用户账号' : 'Unban User Account') : (zh ? '封禁用户账号' : 'Suspend User Account')}
        description={
          isBanned
            ? (zh ? '解封后该用户可重新登录账户并使用已授权服务。' : 'Restoring access allows the user to sign in again.')
            : (zh ? '封禁将立即吊销该用户的全部浏览器会话与 API 访问令牌。' : 'Immediately revokes all browser sessions and agent API keys.')
        }
        confirmLabel={isBanned ? (zh ? '确认解封' : 'Unban') : (zh ? '确认封禁用户' : 'Ban User')}
        confirmPhrase={isBanned ? 'UNBAN' : 'BAN'}
        destructive={!isBanned}
        requireReason
        busy={banMutation.isPending}
        onConfirm={async ({ reason }) => {
          const nowSec = Math.floor(Date.now() / 1000)
          const expiresAt = isBanned || banDuration === 'permanent' ? null : nowSec + Number(banDuration)
          await banMutation.mutateAsync({ action: isBanned ? 'unban' : 'ban', reason, expiresAt })
        }}
      >
        {!isBanned ? (
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="ban-duration-select">
              {zh ? '封禁时长' : 'Ban duration'}
            </label>
            <NativeSelect
              id="ban-duration-select"
              value={banDuration}
              onChange={event => setBanDuration(event.target.value as typeof banDuration)}
              disabled={banMutation.isPending}
            >
              <option value="86400">{zh ? '24 小时' : '24 Hours'}</option>
              <option value="604800">{zh ? '7 天' : '7 Days'}</option>
              <option value="2592000">{zh ? '30 天' : '30 Days'}</option>
              <option value="permanent">{zh ? '永久封禁' : 'Permanent Ban'}</option>
            </NativeSelect>
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(revokeRoleTarget)}
        onOpenChange={open => {
          if (!open) setRevokeRoleTarget(null)
        }}
        title={zh ? '撤销该用户的管理角色？' : 'Revoke User Role?'}
        description={
          zh
            ? `撤销后，用户 ${data.user.displayName || data.user.userId} 将立即失去角色「${revokeRoleTarget?.name}」授予的全部权限。此操作可随时通过重新授予恢复。`
            : `This immediately removes all permissions granted by "${revokeRoleTarget?.name}". You can reassign it at any time.`
        }
        confirmLabel={zh ? '确认撤销角色' : 'Revoke Role'}
        destructive
        busy={revokeRoleMutation.isPending}
        onConfirm={async () => {
          if (!revokeRoleTarget) return
          await revokeRoleMutation.mutateAsync(revokeRoleTarget.id)
        }}
      />

      <Dialog open={pwOpen} onOpenChange={open => { if (!open && !pwMutation.isPending) setPwOpen(open) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '重置用户密码（仅限人类管理员）' : 'Reset User Password (Human Only)'}</DialogTitle>
            <DialogDescription>
              {zh ? '采用 PBKDF2-100k 加盐哈希存储，保存后立即注销该用户全部现有登录会话。' : 'Hashes with PBKDF2-100k and signs out all existing sessions immediately.'}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={async e => {
              e.preventDefault()
              if (newPassword.length < 10 || pwReason.trim().length < 2 || pwMutation.isPending) return
              try {
                await pwMutation.mutateAsync()
                setPwOpen(false)
                setNewPassword('')
                setPwReason('')
              } catch {
                // Error toast already emitted by mutation onError; keep dialog open.
              }
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="user-new-password" className="text-xs font-medium text-foreground">{zh ? '新密码' : 'New password'}</label>
              <Input
                id="user-new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                placeholder={zh ? '新密码（至少 10 位，包含字母与数字）' : 'New password (≥10 chars, letters + digits)'}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="user-pw-reason" className="text-xs font-medium text-foreground">{zh ? '审计原因（必填）' : 'Audit reason (required)'}</label>
              <Input
                id="user-pw-reason"
                value={pwReason}
                onChange={e => setPwReason(e.target.value)}
                placeholder={zh ? '例如：已核实工单申请人身份后协助重置' : 'Audit reason (e.g. Verified support identity reset)'}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPwOpen(false)} disabled={pwMutation.isPending}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button
                type="submit"
                disabled={newPassword.length < 10 || pwReason.trim().length < 2 || pwMutation.isPending}
              >
                {pwMutation.isPending ? (zh ? '提交中…' : 'Saving…') : (zh ? '确认重置密码' : 'Update Password')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={creditOpen} onOpenChange={open => { if (!open && !creditMutation.isPending) handleCreditOpenChange(false) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '人工调整积分' : 'Adjust Credits'}</DialogTitle>
            <DialogDescription>
              {zh
                ? `当前可用余额：${effectiveCreditAccount?.balance.toLocaleString() ?? 0}。输入正数发放，输入负数扣减；提交前建议先预览余额。`
                : `Current balance: ${effectiveCreditAccount?.balance.toLocaleString() ?? 0}. Enter a positive grant or negative deduction.`}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={async e => {
              e.preventDefault()
              if (creditReason.trim().length < 2 || !Number.isSafeInteger(Number(creditDelta)) || Number(creditDelta) === 0 || creditMutation.isPending) return
              try {
                await creditMutation.mutateAsync(false)
                handleCreditOpenChange(false)
                setCreditPreview(null)
              } catch {
                // Keep inputs intact on failure.
              }
            }}
          >
            {accounts.length > 1 ? (
              <div className="space-y-1">
                <label htmlFor="credit-target-account" className="text-xs font-medium text-foreground">
                  {zh ? '目标账户空间' : 'Target Workspace Account'}
                </label>
                <NativeSelect
                  id="credit-target-account"
                  value={effectiveCreditAccount?.accountId ?? ''}
                  onChange={e => {
                    setCreditAccountId(e.target.value)
                    setCreditPreview(null)
                  }}
                >
                  {accounts.map(acc => (
                    <option key={acc.accountId} value={acc.accountId}>
                      {acc.kind === 'personal' ? (zh ? '个人' : 'Personal') : (zh ? '团队' : 'Team')} · {acc.accountId} · {acc.balance.toLocaleString()} {zh ? '积分' : 'cr'}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}
            <div className="space-y-1">
              <label htmlFor="credit-delta-input" className="text-xs font-medium text-foreground">{zh ? '调整数量（正负整数）' : 'Delta (integer)'}</label>
              <Input
                id="credit-delta-input"
                type="number"
                value={creditDelta}
                onChange={e => {
                  setCreditDelta(e.target.value)
                  setCreditPreview(null)
                }}
                placeholder={zh ? '例如 100 或 -50' : 'Delta (e.g. 100 or -50)'}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="credit-reason-input" className="text-xs font-medium text-foreground">{zh ? '调整原因（必填，写入账本与审计日志）' : 'Audit reason (required)'}</label>
              <Input
                id="credit-reason-input"
                value={creditReason}
                onChange={e => setCreditReason(e.target.value)}
                placeholder={zh ? '例如：补偿支付失败导致的任务中断' : 'Audit reason (required)'}
              />
            </div>
            {creditPreview ? (
              <div className="rounded-lg bg-success/10 px-3 py-2 text-xs text-foreground tabular-nums ring-1 ring-success/25">
                {zh ? '试算预览' : 'Preview'}: <strong>{creditPreview.balanceBefore.toLocaleString()}</strong> →{' '}
                <strong>{creditPreview.balanceAfter.toLocaleString()}</strong> {zh ? '积分' : 'credits'}
              </div>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={creditMutation.isPending || !Number.isSafeInteger(Number(creditDelta))}
                onClick={() => creditMutation.mutate(true)}
              >
                {zh ? '试算余额' : 'Preview Balance'}
              </Button>
              <Button
                type="submit"
                disabled={creditReason.trim().length < 2 || !Number.isSafeInteger(Number(creditDelta)) || Number(creditDelta) === 0 || creditMutation.isPending}
              >
                {creditMutation.isPending ? (zh ? '提交中…' : 'Applying…') : (zh ? '确认调整' : 'Apply Adjustment')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={grantOpen} onOpenChange={open => { if (!open && !grantMutation.isPending) handleGrantOpenChange(false) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '直授套餐或积分包' : 'Direct-Grant Plan or Pack'}</DialogTitle>
            <DialogDescription>
              {zh ? '不向支付网关收费直接发放目录商品；同 SKU 的直授订阅会自动顺延有效期。' : 'Grants a catalog product without charging a payment gateway. Same-SKU direct subscriptions extend cleanly.'}
            </DialogDescription>
          </DialogHeader>
          {data.catalogProducts.length === 0 ? (
            <div className="space-y-3 rounded-xl bg-muted/45 p-4 text-xs text-muted-foreground ring-1 ring-foreground/8">
              <p>
                {zh
                  ? '尚未在 COMMERCE_CATALOG 中配置任何商品。请先在支付与商品目录设置中配置 SKU，再执行直授。'
                  : 'No products are configured in COMMERCE_CATALOG yet. Configure your product catalog in Payment Settings first.'}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setGrantOpen(false)
                  navigateInternalHref(navigate, '/admin/settings?group=payments')
                }}
              >
                {zh ? '打开支付与商品目录设置 →' : 'Open Payments & Catalog Settings →'}
              </Button>
            </div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={async e => {
                e.preventDefault()
                if (data.catalogProducts.length === 0 || !grantSku || grantReason.trim().length < 2 || grantMutation.isPending) return
                try {
                  await grantMutation.mutateAsync()
                  handleGrantOpenChange(false)
                } catch {
                  // Keep dialog open on failure.
                }
              }}
            >
              {accounts.length > 1 ? (
                <div className="space-y-1">
                  <label htmlFor="grant-target-account" className="text-xs font-medium text-foreground">
                    {zh ? '目标账户空间' : 'Target Workspace Account'}
                  </label>
                  <NativeSelect
                    id="grant-target-account"
                    value={effectiveGrantAccount?.accountId ?? ''}
                    onChange={e => setGrantAccountId(e.target.value)}
                  >
                    {accounts.map(acc => (
                      <option key={acc.accountId} value={acc.accountId}>
                        {acc.kind === 'personal' ? (zh ? '个人' : 'Personal') : (zh ? '团队' : 'Team')} · {acc.accountId}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              ) : null}
              <div className="space-y-1">
                <label htmlFor="grant-sku-select" className="text-xs font-medium text-foreground">{zh ? '商品 SKU' : 'Product SKU'}</label>
                <NativeSelect
                  id="grant-sku-select"
                  value={grantSku}
                  onChange={e => setGrantSku(e.target.value)}
                >
                  {data.catalogProducts.map(p => (
                    <option key={p.sku} value={p.sku}>
                      {p.sku} ({p.kind === 'subscription' ? (zh ? '订阅' : 'subscription') : (zh ? '积分包' : 'pack')} · {p.units.toLocaleString()} {zh ? '积分' : 'credits'})
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1">
                <label htmlFor="grant-periods-input" className="text-xs font-medium text-foreground">{zh ? '发放期数（1–120）' : 'Periods (1–120)'}</label>
                <Input
                  id="grant-periods-input"
                  type="number"
                  min={1}
                  max={120}
                  value={grantPeriods}
                  onChange={e => setGrantPeriods(e.target.value)}
                  placeholder={zh ? '期数（1–120）' : 'Periods (1–120)'}
                />
              </div>
              {selectedGrantProduct ? (
                <div className="rounded-lg bg-info/10 px-3 py-2 text-xs text-foreground tabular-nums ring-1 ring-info/25">
                  {zh ? '发放预览' : 'Grant preview'}: <strong>{parsedGrantPeriods}</strong> × {selectedGrantProduct.units.toLocaleString()} ={' '}
                  <strong>{estimatedGrantUnits.toLocaleString()} {zh ? '积分' : 'credits'}</strong>
                  {selectedGrantProduct.interval ? ` (${selectedGrantProduct.interval})` : ''}
                </div>
              ) : null}
              <div className="space-y-1">
                <label htmlFor="grant-reason-input" className="text-xs font-medium text-foreground">{zh ? '直授原因（必填）' : 'Audit reason (required)'}</label>
                <Input
                  id="grant-reason-input"
                  value={grantReason}
                  onChange={e => setGrantReason(e.target.value)}
                  placeholder={zh ? '例如：线下合同已签约赠送首年套餐' : 'Audit reason (required)'}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => handleGrantOpenChange(false)} disabled={grantMutation.isPending}>
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button
                  type="submit"
                  disabled={data.catalogProducts.length === 0 || !grantSku || grantReason.trim().length < 2 || grantMutation.isPending}
                >
                  {grantMutation.isPending ? (zh ? '发放中…' : 'Granting…') : (zh ? '确认直授' : 'Confirm Grant')}
                </Button>
              </DialogFooter>
            </form>
          )}
          {data.catalogProducts.length === 0 ? (
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleGrantOpenChange(false)}>
                {zh ? '关闭' : 'Close'}
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={viewAsOpen} onOpenChange={open => { if (!open && !viewAsMutation.isPending) setViewAsOpen(false) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Eye className="size-4 text-warning-ink" aria-hidden="true" />
              {zh ? '开启只读排障视角（15 分钟）' : 'Start Read-Only View-As Session (15m)'}
            </DialogTitle>
            <DialogDescription>
              {zh
                ? '15 分钟不可续期只读会话。所有变更操作均会被后端 HTTP 403 硬拦截。你的管理员登录态保持不变，启动与退出全程写入不可变审计日志。'
                : '15-minute non-renewable read-only session. All mutations return HTTP 403. Your admin session stays intact and start/stop are logged to the immutable audit trail.'}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={e => {
              e.preventDefault()
              if (viewAsReason.trim().length < 2 || viewAsMutation.isPending) return
              viewAsMutation.mutate()
            }}
          >
            <div className="flex items-start gap-2 rounded-[var(--radius-card)] border border-warning/35 bg-warning/12 px-3 py-2.5 text-xs text-warning-ink">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                {zh
                  ? `目标用户：${data.user.displayName || data.user.userId}。排障期间不会向第三方客服组件签发身份签名。`
                  : `Target user: ${data.user.displayName || data.user.userId}. Support chat identity signing is suppressed throughout View-As.`}
              </span>
            </div>

            {accounts.length > 1 ? (
              <div className="space-y-1">
                <label htmlFor="view-as-target-account" className="text-xs font-medium text-foreground">
                  {zh ? '锁定目标账户空间（15 分钟内不可切换）' : 'Target Account / Workspace (Locked for 15m)'}
                </label>
                <NativeSelect
                  id="view-as-target-account"
                  value={effectiveViewAsAccount?.accountId ?? ''}
                  onChange={e => setViewAsAccountId(e.target.value)}
                  disabled={viewAsMutation.isPending}
                >
                  {accounts.map(acc => (
                    <option key={acc.accountId} value={acc.accountId}>
                      {acc.kind === 'personal' ? (zh ? '个人空间' : 'Personal') : (zh ? '团队空间' : 'Team')} · {acc.accountId} ({acc.balance.toLocaleString()} {zh ? '积分' : 'cr'})
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="view-as-reason-input" className="text-xs font-medium text-foreground">
                {zh ? '审计原因（必填，2–200 字符）' : 'Audit reason (required, 2–200 chars)'}
              </label>
              <Input
                id="view-as-reason-input"
                maxLength={200}
                value={viewAsReason}
                onChange={e => setViewAsReason(e.target.value)}
                disabled={viewAsMutation.isPending}
                placeholder={zh ? '例如：排查工单 #T-209 冻结余额显示异常' : 'e.g. Investigating ticket #T-209 frozen credit display'}
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setViewAsOpen(false)} disabled={viewAsMutation.isPending}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button
                type="submit"
                disabled={viewAsReason.trim().length < 2 || viewAsMutation.isPending}
              >
                {viewAsMutation.isPending
                  ? (zh ? '正在启动…' : 'Starting…')
                  : (zh ? '进入只读排障视角' : 'Start View-As')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
