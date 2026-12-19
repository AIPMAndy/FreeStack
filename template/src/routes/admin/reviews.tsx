import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatMoney, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { formatEpochPrecise } from '../../admin/ui/format'
import { useAdminLocale } from '../../admin/ui/i18n'
import { CopyButton } from '../../components/patterns/CopyButton'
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
import { NativeSelect } from '../../components/ui/native-select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../components/ui/sheet'
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { Textarea } from '../../components/ui/textarea'
import { cn } from '../../lib/cn'

type ReviewsTab = 'disputes' | 'legacy' | 'all'
type DisputeStateFilter = 'all' | 'open' | 'won' | 'lost'

export const Route = createFileRoute('/admin/reviews')({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    tab?: ReviewsTab
    state?: DisputeStateFilter
    provider?: string
    dispute?: string
  } => {
    const rawTab = typeof search.tab === 'string' ? search.tab : ''
    const rawState = typeof search.state === 'string' ? search.state : ''
    return {
      tab: rawTab === 'disputes' || rawTab === 'legacy' || rawTab === 'all' ? rawTab : undefined,
      state:
        rawState === 'all' || rawState === 'open' || rawState === 'won' || rawState === 'lost'
          ? rawState
          : undefined,
      provider: typeof search.provider === 'string' && search.provider.trim() ? search.provider.trim() : undefined,
      dispute: typeof search.dispute === 'string' && search.dispute.trim() ? search.dispute.trim() : undefined,
    }
  },
  component: AdminReviewsPage,
})

interface DisputeItem {
  readonly provider: string
  readonly environment: string
  readonly paymentRef: string
  readonly disputeRef: string
  readonly chargeId: string | null
  readonly orderId: string | null
  readonly accountId: string | null
  readonly userId?: string | null
  readonly status: 'open' | 'won' | 'lost'
  readonly disputeAmount: number | null
  readonly currency: string | null
  readonly stage: string
  readonly reason: string | null
  readonly upstreamStatus: string
  readonly evidenceDueAt: number | null
  readonly reclaimApplied: boolean
  readonly reclaimedCredits: number
  readonly shortfallCredits: number
  readonly upstreamAtMs: number
  readonly sourceEventRef: string
  readonly adminNote: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly sku?: string | null
  readonly batchUnits?: number | null
  readonly batchSpent?: number | null
  readonly frozenCredits?: number
  readonly windowStatus?: string | null
  readonly providerDashboardUrl?: string | null
}

interface DisputeCounts {
  readonly total: number
  readonly open: number
  readonly won: number
  readonly lost: number
  readonly warning: number
}

interface DisputeListResponse {
  readonly items: DisputeItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
  readonly disputeCounts: DisputeCounts
}

interface PeriodConflictCandidate {
  readonly role: 'first' | 'second' | 'newer'
  readonly starts: number
  readonly expires: number
  readonly observedAt: number
  readonly eventRef: string | null
}

interface ReviewItem {
  readonly reviewKind: 'refund' | 'exception'
  readonly provider: string
  readonly ref: string
  readonly orderId: string | null
  readonly status: string
  readonly reason: string | null
  readonly spent: number
  readonly reclaimed: number | null
  readonly amount: number | null
  readonly currency: string | null
  readonly chargeMinorAmount?: number | null
  readonly cumulativeRefundedAmount?: number | null
  readonly unspentCredits?: number
  readonly chargeRefunded?: number
  readonly created: number
  readonly resolvedAt: number | null
  readonly resolutionNote: string | null
  readonly dispute?: DisputeItem | null
  readonly periodConflict?: {
    readonly orderId: string
    readonly subscriptionRef: string
    readonly cycleRef: string
    readonly conflictEventRef: string
    readonly candidates: PeriodConflictCandidate[]
    readonly newerCandidate?: {
      readonly starts: number
      readonly expires: number
      readonly observedAt: number
      readonly eventRef: string | null
    } | null
    readonly queuedEventsCount: number
  }
}

interface UnifiedRow {
  readonly rowKey: string
  readonly unifiedKind: 'dispute' | 'refund' | 'exception'
  readonly timestamp: number
  readonly provider: string
  readonly ref: string
  readonly orderId: string | null
  readonly amount: number | null
  readonly currency: string | null
  readonly dispute?: DisputeItem
  readonly review?: ReviewItem
}

const ALLOWED_PROVIDER_DASHBOARD_HOSTS = new Set([
  'dashboard.stripe.com',
  'app.dodopayments.com',
  'dashboard.waffo.ai',
])

function safeProviderDashboardUrl(raw?: string | null): string | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return null
    if (!ALLOWED_PROVIDER_DASHBOARD_HOSTS.has(parsed.hostname.toLowerCase())) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function providerDisplayName(provider: string): string {
  const key = provider.trim().toLowerCase()
  if (key === 'waffo') return 'Waffo Pancake'
  if (key === 'dodo') return 'Dodo Payments'
  if (key === 'stripe') return 'Stripe'
  return provider
}

function reasonLabel(reason: string | null, status: string, zh: boolean): string {
  const map: Record<string, { zh: string; en: string }> = {
    spent_before_refund: { zh: '退款前已消费部分积分', en: 'Credits spent before refund' },
    partial_reclaim_shortfall: { zh: '积分回收缺口', en: 'Credit reclaim shortfall' },
    pending_renewal_confirmation: { zh: '等待续费扣款确认（系统托管）', en: 'Pending renewal confirmation (auto-managed)' },
    amount_mismatch: { zh: '金额与订单目录不一致', en: 'Amount mismatch' },
    currency_mismatch: { zh: '币种不一致', en: 'Currency mismatch' },
    webhook_amount_mismatch: { zh: 'Webhook 金额不一致', en: 'Webhook amount mismatch' },
    duplicate_cycle: { zh: '重复扣费周期', en: 'Duplicate billing cycle' },
    period_cas_conflict: { zh: '订阅周期 CAS 并发冲突', en: 'Subscription period CAS conflict' },
    refund_pending_timeout: { zh: '退款结算超时', en: 'Refund settlement timeout' },
    fraudulent: { zh: '欺诈交易拒付', en: 'Fraudulent' },
    product_not_received: { zh: '未收到商品/服务', en: 'Product not received' },
    subscription_canceled: { zh: '订阅取消后扣款争议', en: 'Subscription canceled' },
    duplicate: { zh: '重复扣款', en: 'Duplicate' },
    unrecognized: { zh: '持卡人未识别交易', en: 'Unrecognized' },
    credit_not_processed: { zh: '未处理退款', en: 'Credit not processed' },
  }
  if (reason && map[reason]) return zh ? map[reason].zh : map[reason].en
  return reason || status
}

function candidateRoleLabel(role: PeriodConflictCandidate['role'], zh: boolean): string {
  if (role === 'first') return zh ? '候选 A（首个到达周期）' : 'Candidate A (first)'
  if (role === 'second') return zh ? '候选 B（后发到达周期）' : 'Candidate B (second)'
  return zh ? '候选 C（最新观测事件）' : 'Candidate: Newer (latest observed)'
}

/**
 * Distinct zero-purple dispute tri-state badge (never reuses order `open = 待支付`).
 */
function DisputeStateBadge({ status, stage, zh }: { status: DisputeItem['status']; stage: string; zh: boolean }) {
  if (status === 'open' && stage === 'warning') {
    return (
      <Badge variant="outline" className="gap-1 border-warning/45 bg-warning/10 text-warning-ink">
        <Clock className="size-3" aria-hidden="true" />
        {zh ? '早期预警' : 'Early Warning'}
      </Badge>
    )
  }
  if (status === 'open') {
    return (
      <Badge variant="warning" className="gap-1">
        <ShieldAlert className="size-3" aria-hidden="true" />
        {zh ? '争议冻结中' : 'Disputed · Frozen'}
      </Badge>
    )
  }
  if (status === 'won') {
    return (
      <Badge variant="success" className="gap-1">
        <ShieldCheck className="size-3" aria-hidden="true" />
        {zh ? '申诉胜诉 · 已恢复' : 'Won · Restored'}
      </Badge>
    )
  }
  return (
    <Badge variant="destructive" className="gap-1">
      <RotateCcw className="size-3" aria-hidden="true" />
      {zh ? '拒付败诉 · 已回收' : 'Lost · Reclaimed'}
    </Badge>
  )
}

function EvidenceDueBadge({ dueAt, status, zh }: { dueAt: number | null; status: DisputeItem['status']; zh: boolean }) {
  if (!dueAt || status !== 'open') return <span className="text-xs text-muted-foreground">—</span>
  const nowSec = Math.floor(Date.now() / 1000)
  const diffSec = dueAt - nowSec
  const absHours = Math.max(0, Math.floor(Math.abs(diffSec) / 3600))
  const days = Math.floor(absHours / 24)
  const remHours = absHours % 24
  const formatted =
    diffSec <= 0
      ? zh
        ? `已逾期 ${days > 0 ? `${days}天` : `${absHours}h`}`
        : `Overdue ${days > 0 ? `${days}d` : `${absHours}h`}`
      : days > 0
        ? zh
          ? `剩余 ${days}天${remHours}h`
          : `${days}d ${remHours}h left`
        : zh
          ? `剩余 ${Math.max(1, absHours)}h`
          : `${Math.max(1, absHours)}h left`

  if (diffSec <= 48 * 3600) {
    return (
      <Badge variant="destructive" className="gap-1 font-mono text-[10px] tabular-nums">
        <AlertTriangle className="size-3" aria-hidden="true" />
        {formatted}
      </Badge>
    )
  }
  if (diffSec <= 5 * 24 * 3600) {
    return (
      <Badge variant="warning" className="gap-1 font-mono text-[10px] tabular-nums">
        <Clock className="size-3" aria-hidden="true" />
        {formatted}
      </Badge>
    )
  }
  return (
    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
      {formatted}
    </span>
  )
}

function AdminReviewsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { session, refreshSession } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const canResolve = hasAdminCapability(session, 'admin.reviews.resolve')

  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const urlParams = useMemo(() => new URLSearchParams(searchStr), [searchStr])
  const urlTab = urlParams.get('tab')
  const activeTab: ReviewsTab =
    urlTab === 'disputes' || urlTab === 'legacy' || urlTab === 'all' ? urlTab : 'disputes'
  const urlState = urlParams.get('state')
  const disputeStateFilter: DisputeStateFilter =
    urlState === 'open' || urlState === 'won' || urlState === 'lost' || urlState === 'all'
      ? urlState
      : 'all'
  const disputeProviderFilter = urlParams.get('provider') ?? ''
  const urlDisputeRef = urlParams.get('dispute') ?? ''

  const [disputePage, setDisputePage] = useState(1)
  const [legacyPage, setLegacyPage] = useState(1)
  const [statusFilter, setStatusFilter] = useState<'unresolved' | 'resolved' | 'all'>('unresolved')

  const [selected, setSelected] = useState<ReviewItem | null>(null)
  const [note, setNote] = useState('')
  const [creditAction, setCreditAction] = useState<'none' | 'reclaim_unspent'>('none')
  // Never pre-select a destructive candidate window — operator must explicitly choose.
  const [pickedCandidate, setPickedCandidate] = useState<PeriodConflictCandidate | null>(null)

  const [activeDisputeRef, setActiveDisputeRef] = useState<string | null>(urlDisputeRef || null)
  const [disputeNoteDraft, setDisputeNoteDraft] = useState('')

  useEffect(() => {
    if (urlDisputeRef) setActiveDisputeRef(urlDisputeRef)
  }, [urlDisputeRef])

  function updateSearch(patch: Partial<{ tab: ReviewsTab; state: DisputeStateFilter; provider: string; dispute: string }>) {
    void navigate({
      to: '/admin/reviews',
      search: {
        tab: patch.tab ?? activeTab,
        state: patch.state ?? disputeStateFilter,
        provider: patch.provider !== undefined ? (patch.provider || undefined) : (disputeProviderFilter || undefined),
        dispute: patch.dispute !== undefined ? (patch.dispute || undefined) : (urlDisputeRef || undefined),
      },
      replace: true,
      resetScroll: false,
    })
  }

  const disputesQuery = useQuery({
    queryKey: ['admin-reviews-disputes', disputePage, disputeStateFilter, disputeProviderFilter],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<DisputeListResponse>('/api/admin/reviews/disputes', {
        query: {
          page: disputePage,
          pageSize: 25,
          status: disputeStateFilter,
          ...(disputeProviderFilter ? { provider: disputeProviderFilter } : {}),
        },
      }),
  })

  const reviewsQuery = useQuery({
    queryKey: ['admin-reviews', legacyPage, statusFilter],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: ReviewItem[]; total: number; disputeCounts?: DisputeCounts }>('/api/admin/reviews', {
        query: { page: legacyPage, pageSize: 25, status: statusFilter },
      }),
  })

  const disputeDetailQuery = useQuery({
    queryKey: ['admin-reviews-dispute-detail', activeDisputeRef],
    enabled: Boolean(activeDisputeRef),
    queryFn: () =>
      adminFetch<{ dispute: DisputeItem } & DisputeItem>(
        `/api/admin/reviews/disputes/${encodeURIComponent(activeDisputeRef!)}`,
      ),
  })

  const activeDispute =
    disputeDetailQuery.data?.dispute ??
    disputesQuery.data?.items.find(item => item.disputeRef === activeDisputeRef) ??
    null

  const activeDisputeKey = activeDispute?.disputeRef ?? ''
  const activeDisputeNote = activeDispute?.adminNote ?? ''
  useEffect(() => {
    if (activeDisputeKey) {
      setDisputeNoteDraft(activeDisputeNote)
    }
  }, [activeDisputeKey, activeDisputeNote])

  const resolveMutation = useMutation({
    mutationFn: () =>
      adminFetch('/api/admin/reviews/resolve', {
        method: 'POST',
        body: {
          kind: selected!.reviewKind,
          provider: selected!.provider,
          ref: selected!.ref,
          note: note.trim(),
          ...(selected!.reviewKind === 'refund' ? { creditAction } : {}),
          ...(selected!.periodConflict && pickedCandidate
            ? {
                selectedStarts: pickedCandidate.starts,
                selectedExpires: pickedCandidate.expires,
                expectedConflictEventRef: selected!.periodConflict.conflictEventRef,
              }
            : {}),
        },
      }),
    onSuccess: async () => {
      toast.success(zh ? '账务复核已裁决并写入审计日志' : 'Billing review resolved')
      setSelected(null)
      setNote('')
      setCreditAction('none')
      setPickedCandidate(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-reviews'] }),
        refreshSession(),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const disputeNoteMutation = useMutation({
    mutationFn: () =>
      adminFetch<{ ok: true; dispute: DisputeItem }>('/api/admin/reviews/disputes/note', {
        method: 'POST',
        body: {
          disputeRef: activeDispute!.disputeRef,
          provider: activeDispute!.provider,
          note: disputeNoteDraft.trim(),
        },
      }),
    onSuccess: async res => {
      toast.success(zh ? '内部备注已保存并写入审计日志' : 'Internal case note saved')
      setDisputeNoteDraft(res.dispute.adminNote ?? '')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-reviews-disputes'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-reviews-dispute-detail', activeDispute!.disputeRef] }),
        queryClient.invalidateQueries({ queryKey: ['admin-reviews'] }),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const counts: DisputeCounts =
    disputesQuery.data?.disputeCounts ??
    reviewsQuery.data?.disputeCounts ??
    { total: 0, open: 0, won: 0, lost: 0, warning: 0 }
  const legacyCount = reviewsQuery.data?.total ?? 0
  const allCount = counts.total + legacyCount

  function openDisputeDrawer(ref: string) {
    setActiveDisputeRef(ref)
    updateSearch({ dispute: ref })
  }

  function closeDisputeDrawer() {
    setActiveDisputeRef(null)
    updateSearch({ dispute: '' })
  }

  const disputeColumns: readonly DataTableColumn<DisputeItem>[] = [
    {
      id: 'state',
      header: zh ? '争议状态 / 渠道' : 'Status / Provider',
      cell: row => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <DisputeStateBadge status={row.status} stage={row.stage} zh={zh} />
            <Badge variant="outline" className="text-[10px]">
              {providerDisplayName(row.provider)}
            </Badge>
          </div>
          <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <span className="truncate max-w-[14rem]" title={row.disputeRef}>{row.disputeRef}</span>
            {row.orderId ? (
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation()
                  void navigate({ to: '/admin/orders', search: { order: row.orderId! } })
                }}
                className="inline-flex shrink-0 items-center gap-0.5 text-primary-ink hover:underline"
              >
                {zh ? '订单' : 'Order'}
                <ArrowUpRight className="size-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      id: 'reason',
      header: zh ? '原因与积分状态' : 'Reason & Credits',
      cell: row => (
        <div className="space-y-0.5 text-xs">
          <div className="font-medium text-foreground">{reasonLabel(row.reason, row.upstreamStatus, zh)}</div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
            {row.sku ? <span>{row.sku}</span> : null}
            {row.status === 'open' && row.stage !== 'warning' && Number(row.frozenCredits ?? 0) > 0 ? (
              <span className="font-medium text-warning-ink">
                {zh ? `冻结 ${row.frozenCredits} 积分` : `${row.frozenCredits} frozen`}
              </span>
            ) : null}
            {row.reclaimedCredits > 0 ? (
              <span className="font-medium text-destructive-ink">
                {zh ? `已回收 ${row.reclaimedCredits} 积分` : `${row.reclaimedCredits} reclaimed`}
              </span>
            ) : null}
            {row.shortfallCredits > 0 ? (
              <span className="font-medium text-destructive-ink">
                {zh ? `缺口 ${row.shortfallCredits} 积分` : `${row.shortfallCredits} shortfall`}
              </span>
            ) : null}
          </div>
          {row.adminNote ? (
            <div className="truncate max-w-[20rem] text-[11px] text-muted-foreground">
              {zh ? '备注：' : 'Note: '}
              {row.adminNote}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      id: 'amount',
      header: zh ? '争议金额' : 'Amount',
      className: 'text-right tabular-nums text-xs font-medium',
      headerClassName: 'text-right',
      cell: row =>
        row.disputeAmount !== null ? formatMoney(row.disputeAmount, row.currency ?? 'USD', locale) : '—',
    },
    {
      id: 'evidence',
      header: zh ? '举证截止' : 'Evidence Due',
      cell: row => <EvidenceDueBadge dueAt={row.evidenceDueAt} status={row.status} zh={zh} />,
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row => (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 text-xs"
          onClick={() => openDisputeDrawer(row.disputeRef)}
        >
          {zh ? '详情' : 'Inspect'}
        </Button>
      ),
    },
  ]

  const legacyColumns: readonly DataTableColumn<ReviewItem>[] = [
    {
      id: 'kind',
      header: zh ? '类型 / 凭证' : 'Type',
      cell: row => {
        const linkedOrderId = row.orderId || row.periodConflict?.orderId || null
        return (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={row.reviewKind === 'exception' ? 'destructive' : 'warning'}>
                {row.reviewKind === 'refund' ? (zh ? '退款异常' : 'Refund') : (zh ? 'Webhook 异常' : 'Exception')}
              </Badge>
              <Badge variant="outline">{providerDisplayName(row.provider)}</Badge>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
              <span className="truncate max-w-[14rem]" title={row.ref}>{row.ref}</span>
              {linkedOrderId ? (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation()
                    void navigate({ to: '/admin/orders', search: { order: linkedOrderId } })
                  }}
                  className="inline-flex shrink-0 items-center gap-0.5 text-primary-ink hover:underline"
                >
                  {zh ? '查看订单' : 'Order'}
                  <ArrowUpRight className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        )
      },
    },
    {
      id: 'reason',
      header: zh ? '原因与消耗' : 'Reason / Usage',
      cell: row => (
        <div className="space-y-0.5 text-xs">
          <div className="font-medium text-foreground">{reasonLabel(row.reason, row.status, zh)}</div>
          {row.reason ? (
            <div className="font-mono text-[10px] text-muted-foreground">{row.reason}</div>
          ) : null}
          {row.spent > 0 ? (
            <div className="text-warning-ink">
              {zh ? `退款前已消耗：${row.spent} 积分` : `Spent before refund: ${row.spent} credits`}
            </div>
          ) : null}
          {row.reviewKind === 'refund' && typeof row.cumulativeRefundedAmount === 'number' && row.chargeMinorAmount ? (
            <div className="text-muted-foreground tabular-nums">
              {zh
                ? `累计已退：${formatMoney(row.cumulativeRefundedAmount, row.currency ?? 'USD', locale)} / ${formatMoney(row.chargeMinorAmount, row.currency ?? 'USD', locale)}`
                : `Cumulative refunded: ${formatMoney(row.cumulativeRefundedAmount, row.currency ?? 'USD', locale)} / ${formatMoney(row.chargeMinorAmount, row.currency ?? 'USD', locale)}`}
              {Number(row.unspentCredits ?? 0) > 0 && !row.chargeRefunded
                ? zh
                  ? ` · 剩余未回收 ${row.unspentCredits} 积分`
                  : ` · ${row.unspentCredits} unspent credits`
                : ''}
            </div>
          ) : null}
          {row.periodConflict ? (
            <div className="text-destructive-ink">
              {zh
                ? `CAS 同毫秒周期冲突（${row.periodConflict.queuedEventsCount} 条事件排队等待裁决）`
                : `CAS same-ms period conflict (${row.periodConflict.queuedEventsCount} queued)`}
            </div>
          ) : null}
          {row.resolutionNote ? (
            <div className="mt-0.5 text-muted-foreground">
              {zh ? '裁决备注：' : 'Note: '}
              {row.resolutionNote}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      id: 'amount',
      header: zh ? '金额' : 'Amount',
      className: 'text-right tabular-nums text-xs',
      headerClassName: 'text-right',
      cell: row => (row.amount !== null ? formatMoney(row.amount, row.currency ?? 'USD', locale) : '—'),
    },
    {
      id: 'created',
      header: zh ? '观测时间（毫秒精度）' : 'Observed (ms precision)',
      className: 'text-[11px] text-muted-foreground tabular-nums',
      cell: row => (
        <span title={new Date(row.created * 1000).toISOString()}>{formatEpochPrecise(row.created, locale)}</span>
      ),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row =>
        row.resolvedAt ? (
          <div className="inline-flex flex-col items-end gap-0.5">
            <Badge variant="success" className="inline-flex items-center gap-1">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              {zh ? '已解决' : 'Resolved'}
            </Badge>
            <span className="text-[10px] text-muted-foreground tabular-nums">{formatEpochPrecise(row.resolvedAt, locale)}</span>
          </div>
        ) : canResolve && row.reason !== 'pending_renewal_confirmation' ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={() => {
              setSelected(row)
              setNote('')
              setCreditAction('none')
              // Intentionally no preselection — force explicit human choice.
              setPickedCandidate(null)
            }}
          >
            {zh ? '裁决处理' : 'Resolve'}
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">{zh ? '系统托管' : 'Auto-managed'}</span>
        ),
    },
  ]

  const unifiedRows = useMemo<UnifiedRow[]>(() => {
    const out: UnifiedRow[] = []
    for (const d of disputesQuery.data?.items ?? []) {
      out.push({
        rowKey: `dispute:${d.provider}:${d.disputeRef}`,
        unifiedKind: 'dispute',
        timestamp: d.updatedAt || d.createdAt,
        provider: d.provider,
        ref: d.disputeRef,
        orderId: d.orderId,
        amount: d.disputeAmount,
        currency: d.currency,
        dispute: d,
      })
    }
    for (const r of reviewsQuery.data?.items ?? []) {
      out.push({
        rowKey: `${r.reviewKind}:${r.provider}:${r.ref}`,
        unifiedKind: r.reviewKind,
        timestamp: r.created,
        provider: r.provider,
        ref: r.ref,
        orderId: r.orderId,
        amount: r.amount,
        currency: r.currency,
        review: r,
      })
    }
    return out.sort((a, b) => b.timestamp - a.timestamp)
  }, [disputesQuery.data?.items, reviewsQuery.data?.items])

  const allColumns: readonly DataTableColumn<UnifiedRow>[] = [
    {
      id: 'type',
      header: zh ? '类型 / 状态' : 'Type / State',
      cell: row => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {row.dispute ? (
              <DisputeStateBadge status={row.dispute.status} stage={row.dispute.stage} zh={zh} />
            ) : (
              <Badge variant={row.unifiedKind === 'exception' ? 'destructive' : 'warning'}>
                {row.unifiedKind === 'refund' ? (zh ? '退款异常' : 'Refund') : (zh ? 'Webhook 异常' : 'Exception')}
              </Badge>
            )}
            <Badge variant="outline" className="text-[10px]">
              {providerDisplayName(row.provider)}
            </Badge>
          </div>
          <div className="truncate max-w-[14rem] font-mono text-[11px] text-muted-foreground" title={row.ref}>
            {row.ref}
          </div>
        </div>
      ),
    },
    {
      id: 'detail',
      header: zh ? '摘要' : 'Summary',
      cell: row => {
        if (row.dispute) {
          return (
            <div className="space-y-0.5 text-xs">
              <div className="font-medium text-foreground">{reasonLabel(row.dispute.reason, row.dispute.upstreamStatus, zh)}</div>
              <EvidenceDueBadge dueAt={row.dispute.evidenceDueAt} status={row.dispute.status} zh={zh} />
            </div>
          )
        }
        if (row.review) {
          return (
            <div className="text-xs font-medium text-foreground">
              {reasonLabel(row.review.reason, row.review.status, zh)}
            </div>
          )
        }
        return '—'
      },
    },
    {
      id: 'amount',
      header: zh ? '金额' : 'Amount',
      className: 'text-right tabular-nums text-xs',
      headerClassName: 'text-right',
      cell: row => (row.amount !== null ? formatMoney(row.amount, row.currency ?? 'USD', locale) : '—'),
    },
    {
      id: 'updated',
      header: zh ? '时间' : 'Observed',
      className: 'text-[11px] text-muted-foreground tabular-nums',
      cell: row => formatEpochPrecise(row.timestamp, locale),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row => {
        if (row.dispute) {
          return (
            <Button type="button" size="sm" variant="outline" className="h-8 text-xs" onClick={() => openDisputeDrawer(row.dispute!.disputeRef)}>
              {zh ? '详情' : 'Inspect'}
            </Button>
          )
        }
        if (row.review && !row.review.resolvedAt && canResolve && row.review.reason !== 'pending_renewal_confirmation') {
          return (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              onClick={() => {
                setSelected(row.review!)
                setNote('')
                setCreditAction('none')
                setPickedCandidate(null)
              }}
            >
              {zh ? '裁决处理' : 'Resolve'}
            </Button>
          )
        }
        return row.review?.resolvedAt ? (
          <Badge variant="success" className="text-[10px]">{zh ? '已解决' : 'Resolved'}</Badge>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )
      },
    },
  ]

  const safeExternalUrl = safeProviderDashboardUrl(activeDispute?.providerDashboardUrl)

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
          {zh ? '拒付争议与异常复核' : 'Disputes & Billing Reviews'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {zh
            ? '统一跟踪三渠道拒付三态（冻结 / 胜诉恢复 / 败诉回收）、退款积分缺口及同毫秒订阅周期 CAS 冲突。上游财务终态由 Webhook 权威驱动，禁止人工篡改。'
            : 'Track tri-state chargeback disputes (frozen, won, lost), refund shortfalls, and same-ms subscription period conflicts. Upstream dispute states are webhook-authoritative and read-only.'}
        </p>
      </div>

      {/* 3 Structured Tabs synced via URL search params */}
      <Tabs
        value={activeTab}
        onValueChange={next => {
          updateSearch({ tab: next as ReviewsTab })
        }}
      >
        <TabsList>
          <TabsTrigger value="disputes" className="gap-1.5">
            <span>{zh ? '拒付争议' : 'Disputes'}</span>
            <Badge variant={counts.open > 0 ? 'warning' : 'secondary'} className="h-4 min-w-4 justify-center px-1 text-[10px] tabular-nums">
              {counts.open > 0 ? counts.open : counts.total}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="legacy" className="gap-1.5">
            <span>{zh ? '退款与异常' : 'Refunds & Exceptions'}</span>
            <Badge variant="secondary" className="h-4 min-w-4 justify-center px-1 text-[10px] tabular-nums">
              {legacyCount}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="all" className="gap-1.5">
            <span>{zh ? '全部' : 'All'}</span>
            <Badge variant="secondary" className="h-4 min-w-4 justify-center px-1 text-[10px] tabular-nums">
              {allCount}
            </Badge>
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {/* Tri-state KPI summary strip on Disputes tab */}
      {activeTab === 'disputes' ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(
            [
              {
                key: 'open' as const,
                label: zh ? '争议冻结中' : 'Disputed · Frozen',
                value: counts.open,
                hint: counts.warning > 0
                  ? (zh ? `含 ${counts.warning} 条早期预警` : `${counts.warning} early warning(s)`)
                  : (zh ? '积分与窗口可逆冻结' : 'Reversibly held pending bank review'),
                tone: 'border-warning/35 bg-warning/10 text-warning-ink',
                Icon: ShieldAlert,
              },
              {
                key: 'won' as const,
                label: zh ? '申诉胜诉 · 已恢复' : 'Won · Restored',
                value: counts.won,
                hint: zh ? '权益已原路解冻' : 'Held credits & windows restored',
                tone: 'border-success/35 bg-success/10 text-success-ink',
                Icon: ShieldCheck,
              },
              {
                key: 'lost' as const,
                label: zh ? '拒付败诉 · 已回收' : 'Lost · Reclaimed',
                value: counts.lost,
                hint: zh ? '缺口单需人工复核' : 'Shortfalls routed for human review',
                tone: 'border-destructive/35 bg-destructive/10 text-destructive-ink',
                Icon: RotateCcw,
              },
            ] as const
          ).map(card => {
            const active = disputeStateFilter === card.key
            const Icon = card.Icon
            return (
              <button
                key={card.key}
                type="button"
                onClick={() => {
                  setDisputePage(1)
                  updateSearch({ state: active ? 'all' : card.key })
                }}
                className={cn(
                  'rounded-[var(--radius-card)] border p-3.5 text-left transition-all',
                  card.tone,
                  active ? 'ring-2 ring-ring' : 'hover:opacity-90',
                )}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium">
                  <span>{card.label}</span>
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                </div>
                <div className="mt-1 font-display text-2xl font-semibold text-foreground tabular-nums">
                  {card.value}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">{card.hint}</div>
              </button>
            )
          })}
        </div>
      ) : null}

      {activeTab === 'disputes' ? (
        <DataTable
          columns={disputeColumns}
          rows={disputesQuery.data?.items ?? []}
          getRowId={d => `${d.provider}:${d.disputeRef}`}
          total={disputesQuery.data?.total ?? 0}
          page={disputePage}
          pageSize={25}
          onPageChange={setDisputePage}
          isLoading={disputesQuery.isLoading}
          isFetching={disputesQuery.isFetching}
          emptyTitle={zh ? '暂无拒付争议记录' : 'No chargeback disputes'}
          emptyDescription={zh ? '当前筛选条件下没有银行拒付或早期预警。' : 'No payment disputes or early fraud warnings match this filter.'}
          toolbarExtra={
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                aria-label={zh ? '筛选争议状态' : 'Filter dispute state'}
                wrapperClassName="w-auto min-w-[9.5rem]"
                value={disputeStateFilter}
                onChange={e => {
                  setDisputePage(1)
                  updateSearch({ state: e.target.value as DisputeStateFilter })
                }}
                size="sm"
              >
                <option value="all">{zh ? '全部状态' : 'All states'}</option>
                <option value="open">{zh ? '争议冻结中' : 'Disputed · Frozen'}</option>
                <option value="won">{zh ? '申诉胜诉 · 已恢复' : 'Won · Restored'}</option>
                <option value="lost">{zh ? '拒付败诉 · 已回收' : 'Lost · Reclaimed'}</option>
              </NativeSelect>
              <NativeSelect
                aria-label={zh ? '筛选支付渠道' : 'Filter provider'}
                wrapperClassName="w-auto min-w-[9.5rem]"
                value={disputeProviderFilter}
                onChange={e => {
                  setDisputePage(1)
                  updateSearch({ provider: e.target.value })
                }}
                size="sm"
              >
                <option value="">{zh ? '全部渠道' : 'All providers'}</option>
                <option value="waffo">Waffo Pancake</option>
                <option value="dodo">Dodo Payments</option>
                <option value="stripe">Stripe</option>
              </NativeSelect>
            </div>
          }
        />
      ) : activeTab === 'legacy' ? (
        <DataTable
          columns={legacyColumns}
          rows={reviewsQuery.data?.items ?? []}
          getRowId={r => `${r.reviewKind}:${r.provider}:${r.ref}`}
          total={reviewsQuery.data?.total ?? 0}
          page={legacyPage}
          pageSize={25}
          onPageChange={setLegacyPage}
          isLoading={reviewsQuery.isLoading}
          isFetching={reviewsQuery.isFetching}
          emptyTitle={zh ? '暂无待复核异常' : 'No reviews in queue'}
          emptyDescription={zh ? '所有账务异常与退款争议均已清空。' : 'All billing exceptions and refund reviews are clear.'}
          toolbarExtra={
            <NativeSelect
              aria-label={zh ? '筛选复核状态' : 'Filter review status'}
              value={statusFilter}
              onChange={e => {
                setStatusFilter(e.target.value as 'unresolved' | 'resolved' | 'all')
                setLegacyPage(1)
              }}
              size="sm"
            >
              <option value="unresolved">{zh ? '待处理' : 'Unresolved'}</option>
              <option value="resolved">{zh ? '已解决' : 'Resolved'}</option>
              <option value="all">{zh ? '全部' : 'All'}</option>
            </NativeSelect>
          }
        />
      ) : (
        <DataTable
          columns={allColumns}
          rows={unifiedRows}
          getRowId={r => r.rowKey}
          total={unifiedRows.length}
          page={1}
          pageSize={Math.max(25, unifiedRows.length)}
          onPageChange={() => {}}
          isLoading={disputesQuery.isLoading || reviewsQuery.isLoading}
          isFetching={disputesQuery.isFetching || reviewsQuery.isFetching}
          emptyTitle={zh ? '暂无复核与拒付记录' : 'No disputes or billing reviews'}
          emptyDescription={zh ? '当前队列一切正常。' : 'Everything is clear.'}
        />
      )}

      {/* Dispute Detail Drawer (Sheet) */}
      <Sheet open={Boolean(activeDisputeRef)} onOpenChange={open => { if (!open) closeDisputeDrawer() }}>
        <SheetContent side="right" className="w-[min(38rem,94vw)] max-w-none overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="flex flex-wrap items-center gap-2 pr-6">
              <span>{zh ? '拒付争议详情' : 'Dispute Case Detail'}</span>
              {activeDispute ? (
                <DisputeStateBadge status={activeDispute.status} stage={activeDispute.stage} zh={zh} />
              ) : null}
            </SheetTitle>
            <SheetDescription>
              {zh
                ? '上游争议状态严格以支付渠道 Webhook 为准，不可人工覆盖；仅可记录内部审计备注。'
                : 'Upstream status is webhook-authoritative and read-only. You may record audited internal case notes below.'}
            </SheetDescription>
          </SheetHeader>

          {disputeDetailQuery.isLoading && !activeDispute ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              {zh ? '正在加载拒付详情…' : 'Loading dispute detail…'}
            </div>
          ) : !activeDispute ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              {zh ? '未找到该拒付记录。' : 'Dispute record not found.'}
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {/* Shortfall manual review warning (NEVER auto-ban) */}
              {activeDispute.shortfallCredits > 0 ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-[var(--radius-card)] border border-destructive/35 bg-destructive/10 p-3.5 text-xs"
                >
                  <div className="flex items-center gap-2 font-semibold text-destructive-ink">
                    <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                    <span>
                      {zh
                        ? `存在 ${activeDispute.shortfallCredits.toLocaleString()} 积分回收缺口（争议前已消耗）`
                        : `${activeDispute.shortfallCredits.toLocaleString()} credit shortfall (spent before dispute)`}
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {zh
                      ? '系统不会自动封号以防误杀真实客户。请人工前往用户 360° 档案核查消费行为并决定是否限制账号。'
                      : 'Accounts are never auto-banned on dispute shortfalls. Please review the user profile manually before taking action.'}
                  </p>
                  {activeDispute.userId ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 text-xs"
                      onClick={() =>
                        void navigate({
                          to: '/admin/users/$id',
                          params: { id: activeDispute.userId! },
                        })
                      }
                    >
                      {zh ? '前往用户 360° 档案人工复核' : 'Open User 360° Profile for Manual Review'}
                      <ArrowUpRight className="size-3" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {/* Financial summary card */}
              <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-card)] border border-border bg-muted/25 p-3.5 text-xs">
                <div>
                  <div className="text-muted-foreground">{zh ? '争议金额' : 'Dispute Amount'}</div>
                  <div className="mt-0.5 font-display text-lg font-semibold tabular-nums text-foreground">
                    {activeDispute.disputeAmount !== null
                      ? formatMoney(activeDispute.disputeAmount, activeDispute.currency ?? 'USD', locale)
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">{zh ? '支付渠道' : 'Provider'}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                    <span>{providerDisplayName(activeDispute.provider)}</span>
                    <Badge variant="outline" className="text-[10px]">{activeDispute.environment}</Badge>
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">{zh ? '原因码' : 'Reason'}</div>
                  <div className="mt-0.5 font-medium text-foreground">
                    {reasonLabel(activeDispute.reason, activeDispute.upstreamStatus, zh)}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">{zh ? '上游状态（只读）' : 'Upstream Status (Read-Only)'}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-foreground">
                    {activeDispute.upstreamStatus || activeDispute.status}
                  </div>
                </div>
                <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                  <div className="min-w-0 font-mono text-[11px] text-muted-foreground">
                    <span className="text-foreground">Ref:</span> {activeDispute.disputeRef}
                  </div>
                  <CopyButton value={activeDispute.disputeRef} />
                </div>
                <div className="col-span-2 flex flex-wrap items-center gap-3 text-[11px]">
                  <span className="text-muted-foreground">
                    {zh ? '举证截止：' : 'Evidence due: '}
                    <EvidenceDueBadge dueAt={activeDispute.evidenceDueAt} status={activeDispute.status} zh={zh} />
                  </span>
                  {activeDispute.orderId ? (
                    <button
                      type="button"
                      onClick={() => void navigate({ to: '/admin/orders', search: { order: activeDispute.orderId! } })}
                      className="inline-flex items-center gap-0.5 font-medium text-primary-ink hover:underline"
                    >
                      {zh ? '查看关联订单' : 'View order'}
                      <ArrowUpRight className="size-3" aria-hidden="true" />
                    </button>
                  ) : null}
                  {activeDispute.userId ? (
                    <button
                      type="button"
                      onClick={() =>
                        void navigate({
                          to: '/admin/users/$id',
                          params: { id: activeDispute.userId! },
                        })
                      }
                      className="inline-flex items-center gap-0.5 font-medium text-primary-ink hover:underline"
                    >
                      {zh ? '查看用户' : 'View user'}
                      <ArrowUpRight className="size-3" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>

              {/* Credit batch freeze & reclaim accounting */}
              <div className="space-y-2 rounded-[var(--radius-card)] border border-border bg-card p-3.5 text-xs">
                <div className="font-semibold text-foreground">
                  {zh ? '积分批次冻结与回收账务' : 'Credit Batch Freeze & Reclaim Accounting'}
                </div>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 tabular-nums">
                  <div>
                    <div className="text-[11px] text-muted-foreground">{zh ? '批次总积分' : 'Batch Units'}</div>
                    <div className="font-semibold text-foreground">{(activeDispute.batchUnits ?? 0).toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{zh ? '争议前已耗' : 'Spent'}</div>
                    <div className="font-semibold text-foreground">{(activeDispute.batchSpent ?? 0).toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{zh ? '当前冻结' : 'Frozen Now'}</div>
                    <div className="font-semibold text-warning-ink">{(activeDispute.frozenCredits ?? 0).toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{zh ? '已回收 / 缺口' : 'Reclaimed / Shortfall'}</div>
                    <div className="font-semibold text-destructive-ink">
                      {activeDispute.reclaimedCredits.toLocaleString()} / {activeDispute.shortfallCredits.toLocaleString()}
                    </div>
                  </div>
                </div>
                {activeDispute.windowStatus ? (
                  <div className="text-[11px] text-muted-foreground">
                    {zh ? '关联服务窗口状态：' : 'Service window status: '}
                    <code className="font-mono text-foreground">{activeDispute.windowStatus}</code>
                  </div>
                ) : null}
              </div>

              {/* Whitelisted provider dashboard link */}
              {safeExternalUrl ? (
                <a
                  href={safeExternalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-[var(--radius-button)] border border-border bg-card px-4 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  <span>
                    {zh
                      ? `前往 ${providerDisplayName(activeDispute.provider)} 控制台提交证据`
                      : `Open in ${providerDisplayName(activeDispute.provider)} Dashboard`}
                  </span>
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              ) : null}

              {/* Editable internal Case Note (never mutates upstream status) */}
              <div className="space-y-2 rounded-[var(--radius-card)] border border-border bg-card p-3.5">
                <label htmlFor="dispute-internal-note" className="block text-xs font-semibold text-foreground">
                  {zh ? '内部申诉备注（写入不可变审计日志）' : 'Internal Case Note (Audited)'}
                </label>
                <Textarea
                  id="dispute-internal-note"
                  rows={4}
                  maxLength={2000}
                  disabled={!canResolve || disputeNoteMutation.isPending}
                  value={disputeNoteDraft}
                  onChange={e => setDisputeNoteDraft(e.target.value)}
                  placeholder={
                    zh
                      ? '记录证据提交编号、发卡行沟通记录或人工风控核查结论…'
                      : 'Record evidence submission ID, card issuer correspondence, or manual risk notes…'
                  }
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {disputeNoteDraft.length}/2000
                  </span>
                  {canResolve ? (
                    <Button
                      type="button"
                      size="sm"
                      className="gap-1.5"
                      disabled={!disputeNoteDraft.trim() || disputeNoteMutation.isPending}
                      onClick={() => disputeNoteMutation.mutate()}
                    >
                      <Save className="size-3.5" aria-hidden="true" />
                      {disputeNoteMutation.isPending ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存内部备注' : 'Save Note')}
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* Legacy refund & CAS conflict resolution dialog */}
      <Dialog open={Boolean(selected)} onOpenChange={open => { if (!open) setSelected(null) }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{zh ? '裁决账务复核' : 'Resolve Billing Review'}</DialogTitle>
            <DialogDescription>
              {selected?.periodConflict
                ? zh
                  ? '请显式选择一个权威服务时间窗口（默认不预选任何候选，避免误覆盖周期），再填写裁决依据。'
                  : 'Explicitly choose the authoritative service window interval (nothing is preselected) and record your reasoning.'
                : zh
                  ? '请填写可审计的裁决备注以关闭该账务复核项。'
                  : 'Record an audited resolution note for this billing item.'}
            </DialogDescription>
          </DialogHeader>
          {selected ? (
            <div className="space-y-3">
              {selected.periodConflict ? (
                <div className="space-y-2">
                  {[
                    ...selected.periodConflict.candidates,
                    ...(selected.periodConflict.newerCandidate
                      ? [
                          {
                            role: 'newer' as const,
                            starts: selected.periodConflict.newerCandidate.starts,
                            expires: selected.periodConflict.newerCandidate.expires,
                            observedAt: selected.periodConflict.newerCandidate.observedAt,
                            eventRef: selected.periodConflict.newerCandidate.eventRef,
                          },
                        ]
                      : []),
                  ].map(cand => {
                    const isPicked =
                      pickedCandidate?.role === cand.role &&
                      pickedCandidate.starts === cand.starts &&
                      pickedCandidate.expires === cand.expires
                    return (
                      <button
                        key={`${cand.role}:${cand.starts}:${cand.expires}`}
                        type="button"
                        aria-pressed={isPicked}
                        onClick={() => setPickedCandidate(isPicked ? null : cand)}
                        className={
                          isPicked
                            ? 'w-full rounded-xl bg-primary/8 p-3 text-left text-xs ring-2 ring-ring'
                            : 'w-full rounded-xl bg-card p-3 text-left text-xs ring-1 ring-foreground/10 hover:bg-muted/30'
                        }
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{candidateRoleLabel(cand.role, zh)}</span>
                          {cand.eventRef ? (
                            <span className="font-mono text-[10px] text-muted-foreground">{cand.eventRef.slice(0, 16)}…</span>
                          ) : null}
                        </div>
                        <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                          <div>
                            {zh ? '有效期' : 'Window'}: <span className="text-foreground">{formatEpochPrecise(cand.starts, locale)}</span>
                            {' → '}
                            <span className="text-foreground">{formatEpochPrecise(cand.expires, locale)}</span>
                          </div>
                          <div>
                            {zh ? '观测时间' : 'Observed'}: {formatEpochPrecise(cand.observedAt, locale)}
                          </div>
                        </div>
                      </button>
                    )
                  })}

                  {pickedCandidate ? (
                    <div className="flex items-center justify-between rounded-lg bg-accent/35 px-3 py-2 text-[11px] text-foreground">
                      <span>
                        {zh ? '当前已选：' : 'Selected: '}
                        {candidateRoleLabel(pickedCandidate.role, zh)}
                      </span>
                      <Button type="button" variant="ghost" size="sm" className="h-6 text-[11px]" onClick={() => setPickedCandidate(null)}>
                        {zh ? '取消选择' : 'Clear selection'}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-[11px] font-medium text-warning-ink">
                      {zh ? '请至少点击选择一个候选周期后才能提交裁决。' : 'Select one candidate window to enable confirmation.'}
                    </p>
                  )}

                  {selected.periodConflict.queuedEventsCount > 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      {zh
                        ? `该周期另有 ${selected.periodConflict.queuedEventsCount} 条延期事件排队，将在选定权威窗口后按序重放结算。`
                        : `${selected.periodConflict.queuedEventsCount} additional deferred event(s) recorded for this cycle.`}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {selected.reviewKind === 'refund' ? (
                <div className="space-y-1.5 rounded-[var(--radius-card)] bg-muted/40 p-3 ring-1 ring-border/70">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">
                      {zh ? '积分与权益处置方式' : 'Credit & entitlement action'}
                    </span>
                    {typeof selected.cumulativeRefundedAmount === 'number' && selected.chargeMinorAmount ? (
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {zh ? '累计已退：' : 'Cumulative: '}
                        {formatMoney(selected.cumulativeRefundedAmount, selected.currency ?? 'USD', locale)} /{' '}
                        {formatMoney(selected.chargeMinorAmount, selected.currency ?? 'USD', locale)}
                      </span>
                    ) : null}
                  </div>
                  <NativeSelect
                    aria-label={zh ? '选择退款积分处置方式' : 'Select refund credit action'}
                    value={creditAction}
                    onChange={e => setCreditAction(e.target.value as 'none' | 'reclaim_unspent')}
                    size="sm"
                    className="w-full"
                  >
                    <option value="none">
                      {zh ? '仅记录已人工核销（不回收剩余积分）' : 'Record manual acknowledgement only (keep credits)'}
                    </option>
                    <option value="reclaim_unspent" disabled={Boolean(selected.chargeRefunded)}>
                      {selected.chargeRefunded
                        ? zh
                          ? '该笔扣款已完成积分回收'
                          : 'Unspent credits already reclaimed for this charge'
                        : zh
                          ? `回收该笔扣款剩余未用积分（当前 ${selected.unspentCredits ?? 0} 积分）并关闭关联服务窗口`
                          : `Reclaim remaining unspent credits (${selected.unspentCredits ?? 0} credits) and revoke charge window`}
                    </option>
                  </NativeSelect>
                </div>
              ) : null}
              <div className="space-y-1">
                <label htmlFor="review-resolution-note" className="text-xs font-medium text-foreground">
                  {zh ? '裁决备注（必填，2–200 字符）' : 'Resolution note (required, 2–200 characters)'}
                </label>
                <Textarea
                  id="review-resolution-note"
                  value={note}
                  maxLength={200}
                  rows={3}
                  onChange={e => setNote(e.target.value)}
                  placeholder={zh ? '说明采用该窗口的依据（如 Webhook 签名事件 ID、订单号、客户沟通结论）…' : 'Explain why this window or resolution is correct (event ID, ticket reference, customer confirmation)…'}
                />
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSelected(null)}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button
              type="button"
              disabled={
                note.trim().length < 2 ||
                Boolean(selected?.periodConflict && !pickedCandidate) ||
                resolveMutation.isPending
              }
              onClick={() => resolveMutation.mutate()}
            >
              {zh ? '确认裁决' : 'Confirm Resolution'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
