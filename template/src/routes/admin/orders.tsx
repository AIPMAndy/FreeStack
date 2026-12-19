import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AlertTriangle, RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatMoney, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { translateStatus } from '../../admin/ui/labels'
import { ConfirmDialog } from '../../components/patterns/ConfirmDialog'
import { CopyButton } from '../../components/patterns/CopyButton'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { UserCell } from '../../components/patterns/UserCell'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { NativeSelect } from '../../components/ui/native-select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../../components/ui/sheet'
import { Skeleton } from '../../components/ui/skeleton'

export const Route = createFileRoute('/admin/orders')({
  validateSearch: (search: Record<string, unknown>): { order?: string; search?: string } => ({
    order: typeof search.order === 'string' && search.order ? search.order : undefined,
    search: typeof search.search === 'string' && search.search ? search.search : undefined,
  }),
  component: AdminOrdersPage,
})

interface OrderListItem {
  readonly id: string
  readonly accountId: string
  readonly buyerId: string
  readonly buyerName: string | null
  readonly provider: string
  readonly sku: string
  readonly kind: string
  readonly units: number
  readonly minorAmount: number
  readonly currency: string
  readonly status: string
  readonly created: number
  readonly refundableChargeId: string | null
  readonly refundClaimStatus: string | null
}

interface OrderDetailResponse {
  readonly order: Record<string, unknown>
  readonly charges: Array<{
    readonly id: string
    readonly paymentRef: string
    readonly minorAmount: number
    readonly currency: string
    readonly units: number
    readonly refunded: number
    readonly spentUnits: number
    readonly availableUnits: number
  }>
  readonly refunds: Array<{
    readonly refundRef: string
    readonly amount: number
    readonly currency: string
    readonly status: string
    readonly created: number
  }>
  readonly refundClaims: Array<{
    readonly chargeId: string
    readonly status: string
    readonly refundRef: string | null
    readonly actor: string
    readonly reason: string
    readonly errorCode: string | null
    readonly updatedAt: number
  }>
}

function AdminOrdersPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { session } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const canRefund = hasAdminCapability(session, 'admin.orders.refund')

  const { order: urlOrderId = '', search: urlSearch = '' } = Route.useSearch()

  const [page, setPage] = useState(1)
  const [kindFilter, setKindFilter] = useState<'' | 'subscription' | 'pack'>('')
  const [search, setSearch] = useState(urlSearch)
  const [provider, setProvider] = useState('')
  const [status, setStatus] = useState('')
  const [includeInternal, setIncludeInternal] = useState(false)

  useEffect(() => {
    setSearch(urlSearch)
  }, [urlSearch])

  const [refundTarget, setRefundTarget] = useState<OrderListItem | null>(null)
  const [refundChargeId, setRefundChargeId] = useState<string | null>(null)
  const [cancelSub, setCancelSub] = useState(false)

  const ordersQuery = useQuery({
    queryKey: ['admin-orders', page, kindFilter, search, provider, status, includeInternal, session.principal.actorId],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: OrderListItem[]; total: number; page: number; pageSize: number }>('/api/admin/orders', {
        query: {
          page,
          pageSize: 20,
          kind: kindFilter || undefined,
          search: search || undefined,
          provider: provider || undefined,
          status: status || undefined,
          includeInternal,
        },
      }),
  })

  const listRowForUrl = ordersQuery.data?.items.find(r => r.id === urlOrderId)
  const deepLinkQuery = useQuery({
    queryKey: ['admin-order-deeplink', urlOrderId, session.principal.actorId],
    enabled: Boolean(urlOrderId && !listRowForUrl && !refundTarget),
    queryFn: async () => {
      const res = await adminFetch<{ items: OrderListItem[] }>('/api/admin/orders', {
        query: { search: urlOrderId, page: 1, pageSize: 5, includeInternal: true },
      })
      return res.items.find(r => r.id === urlOrderId) ?? null
    },
  })

  const inspectOrder = urlOrderId
    ? (listRowForUrl ?? deepLinkQuery.data ?? null)
    : null

  function openOrder(orderId: string) {
    void navigate({
      to: '/admin/orders',
      search: prev => ({ ...prev, order: orderId }),
      resetScroll: false,
    })
  }

  function closeOrder() {
    void navigate({
      to: '/admin/orders',
      search: prev => {
        const next = { ...prev, order: undefined }
        return next
      },
      replace: true,
      resetScroll: false,
    })
  }

  const detailTargetId = refundTarget?.id ?? inspectOrder?.id ?? null
  const orderDetailQuery = useQuery({
    queryKey: ['admin-order-detail', detailTargetId, session.principal.actorId],
    enabled: Boolean(detailTargetId),
    queryFn: () => adminFetch<OrderDetailResponse>(`/api/admin/orders/${encodeURIComponent(detailTargetId!)}`),
  })

  function startRefund(row: OrderListItem, specificChargeId?: string | null) {
    setRefundTarget(row)
    setRefundChargeId(specificChargeId ?? row.refundableChargeId ?? null)
    setCancelSub(row.kind === 'subscription')
  }

  // Exact charge resolution: never silently fall back to a different order's or refunded batch.
  const targetCharge = refundChargeId
    ? orderDetailQuery.data?.charges.find(c => c.id === refundChargeId)
    : undefined

  const refundMutation = useMutation({
    mutationFn: (variables: { reason: string }) => {
      if (!refundTarget) return Promise.reject(new Error(zh ? '未选择订单' : 'No order selected'))
      return adminFetch<{
        status: 'succeeded' | 'pending'
        refundRef: string
        reclaimedUnits: number
        partialReclaimWarning: string | null
      }>(`/api/admin/orders/${encodeURIComponent(refundTarget.id)}/refund`, {
        method: 'POST',
        body: {
          chargeId: refundChargeId ?? undefined,
          reason: variables.reason.trim(),
          cancelSubscription: cancelSub,
        },
      })
    },
    onSuccess: async res => {
      if (res.partialReclaimWarning) {
        toast.warning(
          zh
            ? `退款请求已受理（${res.refundRef}）。提示：${res.partialReclaimWarning}`
            : `Refund ${res.status} (${res.refundRef}). ${res.partialReclaimWarning}`,
        )
      } else if (res.status === 'pending') {
        toast.info(
          zh
            ? `退款已提交至网关（${res.refundRef}），等待 Webhook 结算确认。`
            : `Refund submitted (${res.refundRef}). Waiting for gateway webhook settlement.`,
        )
      } else {
        toast.success(
          zh
            ? `全额退款成功（${res.refundRef}），已自动回收 ${res.reclaimedUnits} 未消费积分。`
            : `Refunded (${res.refundRef}). Reclaimed ${res.reclaimedUnits} unspent credits.`,
        )
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-orders'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-order-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-credit-ledger'] }),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const kindLabel = (kind: string) => (kind === 'subscription' ? (zh ? '订阅' : 'Subscription') : kind === 'pack' ? (zh ? '积分包' : 'Credit Pack') : kind)

  const columns: readonly DataTableColumn<OrderListItem>[] = [
    {
      id: 'id',
      header: zh ? '订单' : 'Order',
      cell: row => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1 font-mono text-xs text-foreground">
            <span title={row.id}>{row.id.slice(0, 14)}…</span>
            <CopyButton value={row.id} />
          </div>
          <div className="text-xs text-muted-foreground">
            {row.sku} · {kindLabel(row.kind)}
          </div>
        </div>
      ),
    },
    {
      id: 'buyer',
      header: zh ? '客户' : 'Customer',
      cell: row => (
        <UserCell
          userId={row.buyerId}
          displayName={row.buyerName}
          onOpen={uid => void navigate({ to: '/admin/users/$id', params: { id: uid } })}
        />
      ),
    },
    {
      id: 'provider',
      header: zh ? '支付网关' : 'Gateway',
      cell: row => <Badge variant="outline">{row.provider}</Badge>,
    },
    {
      id: 'amount',
      header: zh ? '金额' : 'Amount',
      className: 'text-right tabular-nums font-medium',
      headerClassName: 'text-right',
      cell: row => (row.minorAmount > 0 ? formatMoney(row.minorAmount, row.currency, locale) : `${row.units} ${zh ? '积分' : 'credits'}`),
    },
    {
      id: 'status',
      header: zh ? '状态' : 'Status',
      cell: row => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            variant={
              row.status === 'paid'
                ? 'success'
                : row.status === 'refunded' || row.status === 'failed'
                  ? 'destructive'
                  : row.status === 'open'
                    ? 'warning'
                    : 'secondary'
            }
          >
            {translateStatus(row.status, locale)}
          </Badge>
          {row.refundClaimStatus === 'pending' || row.refundClaimStatus === 'in_progress' ? (
            <Badge variant="warning" className="text-[10px]">
              {zh
                ? row.refundClaimStatus === 'in_progress'
                  ? '退款处理中'
                  : '退款待处理'
                : `Refund ${row.refundClaimStatus === 'in_progress' ? 'In Progress' : 'Pending'}`}
            </Badge>
          ) : null}
        </div>
      ),
    },
    {
      id: 'created',
      header: zh ? '下单时间' : 'Created',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatDateTime(row.created),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row =>
        canRefund && row.refundableChargeId && row.provider !== 'admin' && row.provider !== 'redeem' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-xs"
            onClick={e => {
              e.stopPropagation()
              startRefund(row)
            }}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            {zh ? '退款' : 'Refund'}
          </Button>
        ) : null,
    },
  ]

  function formatDateTime(sec: number) {
    if (!sec) return '—'
    const ms = sec < 1e11 ? sec * 1000 : sec
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: !zh,
    }).format(new Date(ms))
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('orders.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('orders.subtitle')}</p>
        </div>
        <div className="inline-flex rounded-[var(--radius-button)] bg-muted p-0.5 ring-1 ring-foreground/8">
          {(
            [
              { id: '', label: zh ? '全部' : 'All' },
              { id: 'subscription', label: zh ? '订阅单' : 'Subscriptions' },
              { id: 'pack', label: zh ? '积分包' : 'One-time Packs' },
            ] as const
          ).map(tab => (
            <button
              key={tab.id || 'all'}
              type="button"
              aria-pressed={kindFilter === tab.id}
              onClick={() => {
                setKindFilter(tab.id)
                setPage(1)
              }}
              className={
                kindFilter === tab.id
                  ? 'rounded-[calc(var(--radius-button)-2px)] bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground shadow-2xs'
                  : 'rounded-[calc(var(--radius-button)-2px)] px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground'
              }
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={ordersQuery.data?.items ?? []}
        getRowId={r => r.id}
        total={ordersQuery.data?.total ?? 0}
        page={page}
        pageSize={20}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '搜索订单 ID、账户、SKU…' : 'Search order ID, account, SKU…'}
        isLoading={ordersQuery.isLoading}
        isFetching={ordersQuery.isFetching}
        onRowClick={row => openOrder(row.id)}
        toolbarExtra={
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              aria-label={zh ? '按支付网关筛选' : 'Filter provider'}
              wrapperClassName="w-32"
              value={provider}
              onChange={e => {
                setProvider(e.target.value)
                setPage(1)
              }}
            >
              <option value="">{zh ? '全部网关' : 'All Gateways'}</option>
              <option value="waffo">Waffo</option>
              <option value="dodo">Dodo</option>
              <option value="stripe">Stripe</option>
              <option value="redeem">{zh ? '兑换码' : 'Redeem'}</option>
            </NativeSelect>
            <NativeSelect
              size="sm"
              aria-label={zh ? '按订单状态筛选' : 'Filter status'}
              wrapperClassName="w-32"
              value={status}
              onChange={e => {
                setStatus(e.target.value)
                setPage(1)
              }}
            >
              <option value="">{zh ? '全部状态' : 'All Statuses'}</option>
              <option value="paid">{zh ? '已支付' : 'Paid'}</option>
              <option value="open">{zh ? '待支付' : 'Open'}</option>
              <option value="failed">{zh ? '支付失败' : 'Failed'}</option>
              <option value="refunded">{zh ? '已退款' : 'Refunded'}</option>
            </NativeSelect>
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={includeInternal}
                onChange={e => {
                  setIncludeInternal(e.target.checked)
                  setPage(1)
                }}
                className="size-3.5 rounded accent-primary"
              />
              {zh ? '包含后台直发/兑换订单' : 'Include direct grants'}
            </label>
          </div>
        }
      />

      {/* Order Detail Inspection Sheet (URL-synced via ?order=<id>) */}
      <Sheet open={Boolean(urlOrderId)} onOpenChange={open => { if (!open) closeOrder() }}>
        <SheetContent side="right" className="w-[min(32rem,94vw)] overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{zh ? '订单详情' : 'Order Details'}</SheetTitle>
            <SheetDescription className="font-mono text-xs">{urlOrderId || '—'}</SheetDescription>
          </SheetHeader>
          {urlOrderId && !inspectOrder && !deepLinkQuery.isLoading && ordersQuery.data ? (
            <div className="rounded-xl bg-warning/12 p-4 text-xs text-warning-ink ring-1 ring-warning/30">
              {zh ? '未找到该订单（可能不属于当前环境或已被归档）。' : 'Order not found in the current environment.'}
            </div>
          ) : null}
          {urlOrderId && (deepLinkQuery.isLoading || (urlOrderId && !inspectOrder)) ? (
            <Skeleton className="mt-2 h-40 rounded-xl" />
          ) : null}
          {inspectOrder ? (
            <div className="space-y-4">
              <div className="rounded-[var(--radius-card)] bg-muted/40 p-3.5 ring-1 ring-foreground/8">
                <UserCell
                  userId={inspectOrder.buyerId}
                  displayName={inspectOrder.buyerName}
                  onOpen={uid => {
                    closeOrder()
                    void navigate({ to: '/admin/users/$id', params: { id: uid } })
                  }}
                />
                <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="text-muted-foreground">{zh ? 'SKU / 订单类型' : 'SKU / Kind'}</div>
                    <div className="font-medium text-foreground">{inspectOrder.sku} · {kindLabel(inspectOrder.kind)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{zh ? '网关 / 实付金额' : 'Gateway / Amount'}</div>
                    <div className="font-medium tabular-nums text-foreground">
                      {inspectOrder.provider} · {inspectOrder.minorAmount > 0 ? formatMoney(inspectOrder.minorAmount, inspectOrder.currency, locale) : `${inspectOrder.units} ${zh ? '积分' : 'credits'}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{zh ? '订单状态' : 'Status'}</div>
                    <Badge variant={inspectOrder.status === 'paid' ? 'success' : 'secondary'} className="mt-0.5 text-[10px]">
                      {translateStatus(inspectOrder.status, locale)}
                    </Badge>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{zh ? '创建时间' : 'Created'}</div>
                    <div className="font-medium tabular-nums text-foreground">{formatDateTime(inspectOrder.created)}</div>
                  </div>
                </div>
              </div>

              {orderDetailQuery.isLoading ? (
                <Skeleton className="h-32 rounded-xl" />
              ) : orderDetailQuery.data ? (
                <>
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-foreground">
                      {zh
                        ? `扣款与积分批次（${orderDetailQuery.data.charges.length}）`
                        : `Charges & Credit Batches (${orderDetailQuery.data.charges.length})`}
                    </div>
                    {orderDetailQuery.data.charges.map(ch => {
                      const refundable = ch.refunded === 0 && ch.minorAmount > 0 && inspectOrder.provider !== 'admin' && inspectOrder.provider !== 'redeem'
                      return (
                        <div key={ch.id} className="space-y-2 rounded-xl bg-card p-3 text-xs ring-1 ring-foreground/8">
                          <div className="flex items-center justify-between gap-2">
                            <code className="truncate font-mono text-[11px]">{ch.paymentRef || ch.id}</code>
                            <Badge variant={ch.refunded ? 'destructive' : 'success'} className="text-[10px]">
                              {ch.refunded ? (zh ? '已退款' : 'Refunded') : (zh ? '已结算' : 'Settled')}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground tabular-nums">
                            <div className="flex flex-wrap gap-3">
                              <span>{zh ? '发放' : 'Granted'}: <strong className="text-foreground">{ch.units}</strong></span>
                              <span>{zh ? '已消费' : 'Spent'}: <strong className={ch.spentUnits > 0 ? 'text-warning-ink' : 'text-foreground'}>{ch.spentUnits}</strong></span>
                              <span>{zh ? '可回收' : 'Reclaimable'}: <strong className="text-foreground">{ch.availableUnits}</strong></span>
                            </div>
                            {canRefund && refundable ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 text-[11px]"
                                onClick={() => startRefund(inspectOrder, ch.id)}
                              >
                                <RotateCcw className="mr-1 size-3" aria-hidden="true" />
                                {zh ? '退此笔' : 'Refund this charge'}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {orderDetailQuery.data.refunds.length > 0 ? (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-foreground">{zh ? '退款记录' : 'Recorded Refunds'}</div>
                      {orderDetailQuery.data.refunds.map(ref => (
                        <div key={ref.refundRef} className="rounded-xl bg-destructive/8 p-3 text-xs ring-1 ring-destructive/20">
                          <div className="flex items-center justify-between gap-2">
                            <code className="font-mono text-[11px]">{ref.refundRef}</code>
                            <Badge variant="outline" className="text-[10px]">{translateStatus(ref.status, locale)}</Badge>
                          </div>
                          <div className="mt-1 text-muted-foreground tabular-nums">
                            {formatMoney(ref.amount, ref.currency, locale)} · {formatDateTime(ref.created)}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {orderDetailQuery.data.refundClaims?.length > 0 ? (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-foreground">{zh ? '退款执行与风控记录' : 'Refund Attempt History'}</div>
                      {orderDetailQuery.data.refundClaims.map(claim => (
                        <div key={`${claim.chargeId}-${claim.updatedAt}-${claim.refundRef ?? claim.status}`} className="space-y-1 rounded-xl bg-muted/40 p-3 text-xs ring-1 ring-foreground/8">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Badge variant={claim.status === 'succeeded' ? 'success' : claim.status === 'failed' ? 'destructive' : 'warning'} className="text-[10px]">
                              {translateStatus(claim.status, locale)}
                            </Badge>
                            <span className="text-[11px] text-muted-foreground">{formatDateTime(claim.updatedAt)}</span>
                          </div>
                          <div className="text-muted-foreground">
                            {zh ? '操作人' : 'Actor'}: <span className="font-mono">{claim.actor}</span> · {zh ? '原因' : 'Reason'}: {claim.reason || '—'}
                          </div>
                          {claim.errorCode ? (
                            <div className="font-mono text-[11px] text-destructive-ink">error: {claim.errorCode}</div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* Refund ConfirmDialog — gated on exact targetCharge readiness */}
      <ConfirmDialog
        open={Boolean(refundTarget)}
        onOpenChange={open => {
          if (!open) {
            setRefundTarget(null)
            setRefundChargeId(null)
          }
        }}
        title={zh ? '发起全额网关退款' : 'Issue Full Gateway Refund'}
        description={
          zh
            ? `将向 ${refundTarget?.provider.toUpperCase() ?? ''} 发送带确定性幂等键的退款请求，且仅回收目标扣款批次中尚未消费的积分。`
            : `Calls ${refundTarget?.provider.toUpperCase() ?? ''} with a deterministic idempotency key and reclaims only unspent credits from that exact charge batch.`
        }
        confirmLabel={zh ? '确认全额退款' : 'Confirm Full Refund'}
        destructive
        requireReason
        confirmPhrase="REFUND"
        reasonPlaceholder={zh ? '填写退款原因（至少 2 个字符，将写入审计日志）' : 'Refund reason (2–200 chars, recorded in audit log)'}
        busy={refundMutation.isPending}
        confirmDisabled={!targetCharge || targetCharge.refunded > 0 || orderDetailQuery.isLoading}
        onConfirm={async ({ reason }) => {
          await refundMutation.mutateAsync({ reason })
        }}
      >
        {refundTarget ? (
          <div className="space-y-3">
            <div className="space-y-1 rounded-xl bg-muted/50 p-3 text-xs ring-1 ring-foreground/8">
              <div>{zh ? '订单号' : 'Order'}: <code className="font-mono">{refundTarget.id}</code></div>
              <div>
                {zh ? '退款金额' : 'Amount'}:{' '}
                <strong>{formatMoney(refundTarget.minorAmount, refundTarget.currency, locale)}</strong>
              </div>
              {targetCharge ? (
                <div className="flex flex-wrap gap-3 pt-1 text-muted-foreground tabular-nums">
                  <span>{zh ? '发放' : 'Granted'}: <strong className="text-foreground">{targetCharge.units}</strong></span>
                  <span>{zh ? '已消费' : 'Spent'}: <strong className="text-foreground">{targetCharge.spentUnits}</strong></span>
                  <span>{zh ? '将自动回收' : 'Auto-reclaim'}: <strong className="text-foreground">{targetCharge.availableUnits}</strong></span>
                </div>
              ) : (
                <div role="status" className="pt-1 text-warning-ink">
                  {orderDetailQuery.isLoading
                    ? (zh ? '正在读取目标扣款批次与可回收积分，请稍候…' : 'Loading target charge batch…')
                    : (zh ? '未找到该笔指定扣款批次记录，为防止误退款已锁定退款按钮。' : 'Target charge batch not found — refund is locked to prevent wrong-batch refunds.')}
                </div>
              )}
            </div>

            {targetCharge && targetCharge.spentUnits > 0 ? (
              <div className="flex items-start gap-2 rounded-xl bg-warning/14 p-3 text-xs text-foreground ring-1 ring-warning/35">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-ink" aria-hidden="true" />
                <span>
                  {zh ? (
                    <>
                      客户已消费该批次中的 <strong>{targetCharge.spentUnits}</strong> 积分。系统仅自动回收{' '}
                      <strong>{targetCharge.availableUnits}</strong> 未消费积分，该笔退款将标记进入账务风控复核。
                    </>
                  ) : (
                    <>
                      Customer already consumed <strong>{targetCharge.spentUnits} credits</strong> from this batch. Only{' '}
                      <strong>{targetCharge.availableUnits} unspent credits</strong> will be auto-reclaimed; this refund will be flagged for Billing Review.
                    </>
                  )}
                </span>
              </div>
            ) : null}

            {refundTarget.kind === 'subscription' ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={cancelSub}
                  onChange={e => setCancelSub(e.target.checked)}
                  className="size-3.5 rounded accent-primary"
                />
                {zh ? '同时在上游支付商取消该订阅后续续费' : 'Also schedule upstream subscription cancellation'}
              </label>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  )
}
