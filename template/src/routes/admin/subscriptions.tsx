import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { useAdminSession } from '../../admin/ui/context'
import { adminFetch, formatEpoch, formatMoney } from '../../admin/ui/api'
import { useAdminLocale } from '../../admin/ui/i18n'
import { translateStatus } from '../../admin/ui/labels'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { UserCell } from '../../components/patterns/UserCell'
import { Badge } from '../../components/ui/badge'
import { NativeSelect } from '../../components/ui/native-select'

export const Route = createFileRoute('/admin/subscriptions')({
  component: AdminSubscriptionsPage,
})

interface SubscriptionItem {
  id: string
  accountId: string
  buyerId: string
  buyerName: string | null
  provider: string
  sku: string
  units: number
  minorAmount: number
  currency: string
  subscriptionRef: string | null
  subscriptionStatus: string
  currentPeriodStart: number | null
  currentPeriodEnd: number | null
  periodConflicts: number
}

function subscriptionBadgeVariant(status: string) {
  if (status === 'active') return 'success' as const
  if (status === 'canceling' || status === 'past_due') return 'warning' as const
  if (status === 'paused') return 'info' as const
  return 'secondary' as const
}

function AdminSubscriptionsPage() {
  const navigate = useNavigate()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'

  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [sourceScope, setSourceScope] = useState<'all' | 'paid' | 'internal'>('all')

  const { session } = useAdminSession()

  const subsQuery = useQuery({
    queryKey: ['admin-subscriptions', page, search, status, sourceScope, session.principal.actorId],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: SubscriptionItem[]; total: number }>('/api/admin/subscriptions', {
        query: {
          page,
          pageSize: 20,
          search: search || undefined,
          status: status || undefined,
          provider: sourceScope === 'all' ? undefined : sourceScope,
        },
      }),
  })

  const columns: readonly DataTableColumn<SubscriptionItem>[] = [
    {
      id: 'buyer',
      header: zh ? '订阅用户' : 'Subscriber',
      cell: row => (
        <UserCell
          userId={row.buyerId}
          displayName={row.buyerName}
          onOpen={uid => void navigate({ to: '/admin/users/$id', params: { id: uid } })}
        />
      ),
    },
    {
      id: 'plan',
      header: zh ? '套餐方案' : 'Plan',
      cell: row => (
        <div>
          <div className="text-sm font-medium text-foreground">{row.sku}</div>
          <div className="font-mono text-[11px] text-muted-foreground">
            {row.provider} · {row.subscriptionRef || (zh ? '等待引用号' : 'pending ref')}
          </div>
        </div>
      ),
    },
    {
      id: 'status',
      header: zh ? '状态' : 'Status',
      cell: row => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={subscriptionBadgeVariant(row.subscriptionStatus)}>
            {translateStatus(row.subscriptionStatus, locale)}
          </Badge>
          {row.periodConflicts > 0 ? (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation()
                void navigate({ to: '/admin/reviews' })
              }}
              className="rounded-full transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={zh ? '前往异常复核处理 CAS 周期冲突' : 'Open Billing Reviews to adjudicate CAS period conflict'}
            >
              <Badge variant="destructive" className="cursor-pointer text-[10px]">
                {row.periodConflicts} {zh ? '冲突 · 去复核' : 'conflict'}
              </Badge>
            </button>
          ) : null}
        </div>
      ),
    },
    {
      id: 'price',
      header: zh ? '金额 / 积分' : 'Price / Credits',
      className: 'text-right tabular-nums text-xs',
      headerClassName: 'text-right',
      cell: row =>
        `${row.minorAmount > 0 ? formatMoney(row.minorAmount, row.currency, locale) : (zh ? '直授/兑换' : 'Direct Grant')} · ${row.units.toLocaleString()} ${zh ? '积分' : 'cr'}`,
    },
    {
      id: 'window',
      header: zh ? '服务期截止' : 'Active Window End',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.currentPeriodEnd, locale),
    },
  ]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {zh ? '订阅管理' : 'Subscriptions'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {zh
              ? '追踪支付网关订阅、后台直授与兑换码开通的生效周期。'
              : 'Monitor active recurring windows across payment gateways, direct grants, and redemptions.'}
          </p>
        </div>

        <div className="inline-flex rounded-full bg-muted/70 p-0.5 ring-1 ring-inset ring-foreground/8">
          {(
            [
              { id: 'all', label: zh ? '全部' : 'All' },
              { id: 'paid', label: zh ? '付费订阅' : 'Paid' },
              { id: 'internal', label: zh ? '直授与兑换' : 'Direct & Redeem' },
            ] as const
          ).map(tab => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={sourceScope === tab.id}
              onClick={() => {
                setSourceScope(tab.id)
                setPage(1)
              }}
              className={
                sourceScope === tab.id
                  ? 'rounded-full bg-background px-3 py-1 text-xs font-medium text-foreground shadow-xs'
                  : 'rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground'
              }
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={subsQuery.data?.items ?? []}
        getRowId={r => r.id}
        total={subsQuery.data?.total ?? 0}
        page={page}
        pageSize={20}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '搜索订阅号、SKU 或用户…' : 'Search subscription ref, SKU, user…'}
        isLoading={subsQuery.isLoading}
        isFetching={subsQuery.isFetching}
        toolbarExtra={
          <NativeSelect
            aria-label={zh ? '筛选订阅状态' : 'Filter subscription status'}
            value={status}
            onChange={e => {
              setStatus(e.target.value)
              setPage(1)
            }}
            size="sm"
          >
            <option value="">{zh ? '全部状态' : 'All Statuses'}</option>
            <option value="active">{zh ? '生效中' : 'Active'}</option>
            <option value="canceling">{zh ? '到期取消' : 'Canceling'}</option>
            <option value="past_due">{zh ? '扣款逾期' : 'Past Due'}</option>
            <option value="paused">{zh ? '已暂停' : 'Paused'}</option>
            <option value="ended">{zh ? '已结束' : 'Ended'}</option>
          </NativeSelect>
        }
      />
    </div>
  )
}
