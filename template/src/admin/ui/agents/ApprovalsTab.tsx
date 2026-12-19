import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  XCircle,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatEpoch, hasAdminCapability } from '../api'
import { useAdminSession } from '../context'
import { useAdminLocale } from '../i18n'
import { translateStatus } from '../labels'
import { ConfirmDialog } from '../../../components/patterns/ConfirmDialog'
import { CopyButton } from '../../../components/patterns/CopyButton'
import { EmptyState } from '../../../components/patterns/EmptyState'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card'
import { Skeleton } from '../../../components/ui/skeleton'
import {
  resolveApprovalTargetNavigation,
  type ApprovalItem,
  type ApprovalsListResponse,
  type ApprovalTargetNavigation,
} from './types'

type StatusFilter = 'pending' | 'all' | 'executed' | 'rejected' | 'failed' | 'unknown' | 'expired'

const STATUS_FILTERS: ReadonlyArray<{ readonly id: StatusFilter; readonly zh: string; readonly en: string }> = [
  { id: 'pending', zh: '待审批', en: 'Pending' },
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'executed', zh: '已执行', en: 'Executed' },
  { id: 'rejected', zh: '已拒绝', en: 'Rejected' },
  { id: 'failed', zh: '执行失败', en: 'Failed' },
  { id: 'unknown', zh: '结果未知', en: 'Unknown' },
  { id: 'expired', zh: '已过期', en: 'Expired' },
]

function statusBadgeVariant(
  status: ApprovalItem['status'],
): 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' {
  if (status === 'pending') return 'warning'
  if (status === 'executed') return 'success'
  if (status === 'failed' || status === 'unknown' || status === 'rejected') return 'destructive'
  return 'outline'
}

function riskLabel(risk: string, zh: boolean): string {
  if (risk === 'high' || risk === 'human_only') return zh ? '高危' : 'High Risk'
  if (risk === 'medium') return zh ? '中风险' : 'Medium Risk'
  return zh ? '低风险' : 'Low Risk'
}

export function ApprovalsTab() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const searchParams = new URLSearchParams(searchStr)
  const focusedApprovalId = searchParams.get('proposal') || searchParams.get('id')
  const { session, refreshSession } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const canDecide = hasAdminCapability(session, 'admin.approvals.decide')

  const [statusFilter, setStatusFilter] = useState<StatusFilter>(focusedApprovalId ? 'all' : 'pending')
  const [page, setPage] = useState(1)
  const [decisionTarget, setDecisionTarget] = useState<{
    item: ApprovalItem
    action: 'approve' | 'reject'
  } | null>(null)

  function navigateToTarget(target: ApprovalTargetNavigation) {
    if (target.to === '/admin/users/$id') {
      void navigate({ to: '/admin/users/$id', params: target.params })
      return
    }
    if ('search' in target) {
      void navigate({ to: target.to, search: () => target.search })
      return
    }
    void navigate({ to: target.to })
  }

  const approvalsQuery = useQuery({
    queryKey: ['owner-admin-approvals', statusFilter, page],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<ApprovalsListResponse>('/api/owner/approvals', {
        query: { status: statusFilter, page, pageSize: 20 },
      }),
    enabled: canDecide,
  })

  // Scroll focused deep-linked proposal card into view once data is loaded.
  useEffect(() => {
    if (!focusedApprovalId || approvalsQuery.isLoading) return
    const timer = window.setTimeout(() => {
      document.getElementById(`approval-${focusedApprovalId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [focusedApprovalId, approvalsQuery.isLoading])

  const decisionMutation = useMutation({
    mutationFn: async (input: { id: string; action: 'approve' | 'reject'; note: string }) =>
      adminFetch<{ ok: boolean; status?: string; error?: string; message?: string }>(
        `/api/owner/approvals/${encodeURIComponent(input.id)}/${input.action}`,
        {
          method: 'POST',
          body: { note: input.note.trim() || undefined },
        },
      ),
    onSuccess: async (res, vars) => {
      if (vars.action === 'approve') {
        if (res.ok) {
          toast.success(zh ? '审批通过，提案已原子执行完成' : 'Approval executed successfully')
        } else {
          toast.error(res.message ?? (zh ? `提案已审批，但执行返回状态：${res.status ?? 'failed'}` : `Execution finished with status: ${res.status ?? 'failed'}`))
        }
      } else {
        toast.success(zh ? '已拒绝该 Agent 提案（无任何副作用）' : 'Approval request rejected')
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['owner-admin-approvals'] }),
        queryClient.invalidateQueries({ queryKey: ['owner-admin-executions'] }),
        queryClient.invalidateQueries({ queryKey: ['owner-admin-agents'] }),
        refreshSession(),
      ])
    },
    onError: err => toast.error(err.message),
  })

  if (!canDecide) {
    return (
      <EmptyState
        icon={ShieldOff}
        title={zh ? '审批队列受限' : 'Approval Queue Restricted'}
        description={
          zh
            ? '当前账号未持有 admin.approvals.decide 权限。只有被授权的人类管理员可以批准或拒绝排队中的 Agent 提案。'
            : 'Your account does not hold the admin.approvals.decide capability. Only authorized human administrators can approve or reject queued Agent proposals.'
        }
      />
    )
  }

  const items = approvalsQuery.data?.items ?? []
  const pendingCount = approvalsQuery.data?.pendingCount ?? 0
  const total = approvalsQuery.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / 20))
  const nowSec = approvalsQuery.dataUpdatedAt > 0 ? Math.floor(approvalsQuery.dataUpdatedAt / 1000) : Math.floor(Date.now() / 1000)
  const highRiskPendingCount = items.filter(i => i.status === 'pending' && (i.risk === 'high' || i.risk === 'human_only')).length
  const expiringSoonCount = items.filter(i => i.status === 'pending' && i.expiresAt - nowSec <= 15 * 60).length

  function buildShareUrl(proposalId: string): string {
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    return `${origin}/admin/agents?tab=approvals&proposal=${encodeURIComponent(proposalId)}`
  }

  function focusProposal(id: string) {
    setStatusFilter('all')
    setPage(1)
    void navigate({
      to: '/admin/agents',
      search: prev => ({ ...prev, tab: 'approvals', proposal: id }),
      replace: false,
      resetScroll: false,
    })
  }

  return (
    <div className="space-y-5">
      {/* Queue summary strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-[var(--radius-card)] bg-card px-4 py-3 ring-1 ring-foreground/8">
          <div className="text-xs text-muted-foreground">{zh ? '待审批队列总数' : 'Pending Queue Total'}</div>
          <div className="mt-1 font-display text-xl font-semibold tabular-nums text-foreground">{pendingCount}</div>
        </div>
        <div className="rounded-[var(--radius-card)] bg-card px-4 py-3 ring-1 ring-foreground/8">
          <div className="text-xs text-muted-foreground">{zh ? '本页待审批高危提案' : 'High-Risk on This Page'}</div>
          <div className="mt-1 font-display text-xl font-semibold tabular-nums text-foreground">{highRiskPendingCount}</div>
        </div>
        <div className="rounded-[var(--radius-card)] bg-card px-4 py-3 ring-1 ring-foreground/8">
          <div className="text-xs text-muted-foreground">{zh ? '15 分钟内即将过期' : 'Expiring Within 15 min'}</div>
          <div className={expiringSoonCount > 0 ? 'mt-1 font-display text-xl font-semibold tabular-nums text-warning-ink' : 'mt-1 font-display text-xl font-semibold tabular-nums text-foreground'}>
            {expiringSoonCount}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {STATUS_FILTERS.map(filter => {
            const active = statusFilter === filter.id
            return (
              <Button
                key={filter.id}
                type="button"
                size="sm"
                aria-pressed={active}
                variant={active ? 'default' : 'outline'}
                className="h-8 gap-1.5 text-xs max-sm:min-h-10"
                onClick={() => {
                  setStatusFilter(filter.id)
                  setPage(1)
                }}
              >
                <span>{zh ? filter.zh : filter.en}</span>
                {filter.id === 'pending' && pendingCount > 0 ? (
                  <Badge variant={active ? 'secondary' : 'destructive'} className="h-4 px-1.5 text-[10px] tabular-nums">
                    {pendingCount}
                  </Badge>
                ) : null}
              </Button>
            )
          })}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          onClick={() => void approvalsQuery.refetch()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {zh ? '刷新' : 'Refresh'}
        </Button>
      </div>

      {approvalsQuery.isLoading ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          title={statusFilter === 'pending' ? (zh ? '暂无待审批提案' : 'No Pending Approvals') : (zh ? '没有匹配的审批记录' : 'No Matching Approval Records')}
          description={
            statusFilter === 'pending'
              ? (zh ? '高危或超出配额护栏的 Agent 写操作提案会先进入此处，经人类审批后才真正执行。' : 'High-risk or quota-exceeding Agent proposals will appear here for human review before execution.')
              : (zh ? '尝试切换其他状态筛选条件。' : 'Try selecting a different status filter.')
          }
        />
      ) : (
        <div className="space-y-3">
          {items.map(item => {
            const targetNav = resolveApprovalTargetNavigation(item.operationId, item.targetId)
            const isFocused = focusedApprovalId === item.id
            const expiresInSec = item.expiresAt - nowSec
            return (
              <Card key={item.id} id={`approval-${item.id}`} className={isFocused ? 'ring-2 ring-ring' : undefined}>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="font-mono text-sm">{item.operationId}</CardTitle>
                      <Badge variant={statusBadgeVariant(item.status)} className="text-[10px]">
                        {translateStatus(item.status, locale)}
                      </Badge>
                      <Badge variant={item.risk === 'high' || item.risk === 'human_only' ? 'destructive' : 'outline'} className="text-[10px]">
                        {riskLabel(item.risk, zh)}
                      </Badge>
                    </div>
                    <CardDescription className="text-xs leading-relaxed text-foreground/85">
                      {item.reason}
                    </CardDescription>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                      <span>{zh ? 'Agent' : 'Agent'}: {item.agentName ?? item.agentId}</span>
                      <span>Request: {item.executionId.slice(0, 16)}…</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3" aria-hidden="true" />
                        {zh ? '提交于' : 'Created'} {formatEpoch(item.createdAt, locale)}
                      </span>
                      {item.status === 'pending' ? (
                        <span className={expiresInSec < 15 * 60 ? 'font-semibold text-warning-ink' : undefined}>
                          {zh ? '有效期至' : 'Expires'} {formatEpoch(item.expiresAt, locale)}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <div className="flex items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 text-xs"
                        onClick={() => focusProposal(item.id)}
                      >
                        {zh ? '聚焦链接' : 'Deep link'}
                      </Button>
                      <CopyButton value={buildShareUrl(item.id)} size="sm" label={zh ? '复制审批链接' : 'Copy approval link'} />
                    </div>
                    {targetNav ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => navigateToTarget(targetNav)}
                      >
                        {zh ? '查看目标对象' : 'Inspect Target'}
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </Button>
                    ) : null}
                    {item.status === 'pending' ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 gap-1.5 text-xs text-destructive-ink hover:text-destructive-ink"
                          onClick={() => setDecisionTarget({ item, action: 'reject' })}
                        >
                          <XCircle className="size-3.5" aria-hidden="true" />
                          {zh ? '拒绝' : 'Reject'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 gap-1.5 text-xs"
                          onClick={() => setDecisionTarget({ item, action: 'approve' })}
                        >
                          <CheckCircle2 className="size-3.5" aria-hidden="true" />
                          {zh ? '批准并执行' : 'Approve & Execute'}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </CardHeader>

                <CardContent className="space-y-3">
                  <div className="rounded-xl bg-muted/45 p-3 ring-1 ring-foreground/6">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                      <span>{zh ? '已脱敏操作参数（HMAC 完整性校验）' : 'Sanitized Operation Input (HMAC-Verified)'}</span>
                      <CopyButton value={JSON.stringify(item.input, null, 2)} size="sm" label={zh ? '复制 JSON' : 'Copy JSON'} />
                    </div>
                    <pre className="max-h-44 overflow-auto font-mono text-[11px] leading-relaxed text-foreground">
                      {JSON.stringify(item.input, null, 2)}
                    </pre>
                  </div>

                  {item.status === 'unknown' ? (
                    <div className="flex items-start gap-2 rounded-xl bg-warning/14 p-3 text-xs text-foreground ring-1 ring-warning/35">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-ink" aria-hidden="true" />
                      <span>
                        {zh
                          ? '本次执行的上游返回结果不确定（例如超时后网关状态未知）。在核对支付网关或积分账本真实状态前，请勿使用新的幂等键盲目重试。'
                          : 'Execution ended with an indeterminate upstream outcome. Verify payment/ledger state before taking further action.'}
                      </span>
                    </div>
                  ) : null}

                  {item.decidedBy ? (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>
                        {zh ? '审批人' : 'Decided by'} <code className="font-mono text-foreground">{item.decidedBy}</code> ·{' '}
                        {formatEpoch(item.decidedAt, locale)}
                      </span>
                      {item.decisionNote ? <span>{zh ? '审批备注：' : 'Note: '}{item.decisionNote}</span> : null}
                    </div>
                  ) : null}

                  {item.result !== null && item.result !== undefined ? (
                    <details className="rounded-xl bg-muted/30 p-3 ring-1 ring-foreground/6">
                      <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">
                        {zh ? '执行结果详情' : 'Execution Result'}
                      </summary>
                      <pre className="mt-2 max-h-40 overflow-auto font-mono text-[11px] text-foreground">
                        {JSON.stringify(item.result, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </CardContent>
              </Card>
            )
          })}

          {totalPages > 1 ? (
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {zh ? `第 ${page} / ${totalPages} 页（共 ${total} 条）` : `Page ${page} of ${totalPages} (${total} total)`}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                >
                  {t('common.prev')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={page >= totalPages}
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                >
                  {t('common.next')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={decisionTarget !== null}
        onOpenChange={open => {
          if (!open) setDecisionTarget(null)
        }}
        title={decisionTarget?.action === 'approve' ? (zh ? '批准并立即执行该提案？' : 'Approve and Execute Operation') : (zh ? '拒绝该 Agent 提案？' : 'Reject Agent Proposal')}
        description={
          decisionTarget?.action === 'approve'
            ? (zh ? `批准后将校验「${decisionTarget.item.operationId}」的 HMAC 签名载荷，并在你的人类审计记录下原子执行。` : `Approving "${decisionTarget.item.operationId}" verifies the stored HMAC payload and executes it atomically under your human audit record.`)
            : (zh ? `拒绝后「${decisionTarget?.item.operationId ?? ''}」及其预占执行记录将被标记为失败，不会产生任何副作用。` : `Rejecting "${decisionTarget?.item.operationId ?? ''}" marks this proposal and its reserved execution as failed with no side effects.`)
        }
        confirmLabel={decisionTarget?.action === 'approve' ? (zh ? '确认批准并执行' : 'Confirm & Execute') : (zh ? '确认拒绝提案' : 'Confirm Rejection')}
        destructive={decisionTarget?.action === 'reject'}
        requireReason={decisionTarget?.action === 'reject'}
        reasonPlaceholder={
          decisionTarget?.action === 'reject'
            ? (zh ? '请填写拒绝原因（必填，将反馈给提案来源并记入审计日志）…' : 'Explain why this proposal is rejected…')
            : (zh ? '审批备注（选填，记录到审计日志）…' : 'Optional note recorded in audit log…')
        }
        busy={decisionMutation.isPending}
        onConfirm={async ({ reason }) => {
          if (!decisionTarget) return
          await decisionMutation.mutateAsync({
            id: decisionTarget.item.id,
            action: decisionTarget.action,
            note: reason,
          })
        }}
      />
    </div>
  )
}
