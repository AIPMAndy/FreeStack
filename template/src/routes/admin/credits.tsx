import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { formatEpoch, adminFetch } from '../../admin/ui/api'
import { useAdminLocale } from '../../admin/ui/i18n'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { UserCell } from '../../components/patterns/UserCell'
import { Badge } from '../../components/ui/badge'
import { NativeSelect } from '../../components/ui/native-select'

export const Route = createFileRoute('/admin/credits')({
  component: AdminCreditsPage,
})

interface LedgerItem {
  readonly id: string
  readonly batchId: string
  readonly accountId: string
  readonly userId: string
  readonly taskId: string | null
  readonly action: string
  readonly units: number
  readonly signedUnits?: number
  readonly adjustReason?: string | null
  readonly balanceBefore?: number | null
  readonly balanceAfter?: number | null
  readonly created: number
  readonly sku: string
  readonly provider: string
}

function actionLabel(action: string, zh: boolean): string {
  const map: Record<string, { zh: string; en: string }> = {
    grant: { zh: '发放', en: 'Grant' },
    hold: { zh: '冻结预扣', en: 'Hold' },
    spend: { zh: '消费扣减', en: 'Spend' },
    release: { zh: '解冻释放', en: 'Release' },
    reclaim: { zh: '回收冲销', en: 'Reclaim' },
    admin_adjust: { zh: '管理员调整', en: 'Admin Adjust' },
  }
  const item = map[action]
  return item ? (zh ? item.zh : item.en) : action
}

function actionBadgeVariant(action: string, signedUnits: number): 'secondary' | 'outline' | 'warning' | 'info' | 'success' | 'destructive' {
  // Neutral accounting posture for holds/releases (temporary reservation, not income/expense).
  if (action === 'hold' || action === 'release') return 'outline'
  if (action === 'admin_adjust') return signedUnits < 0 ? 'warning' : 'info'
  if (action === 'grant') return 'success'
  if (action === 'reclaim') return 'warning'
  return 'secondary'
}

function AdminCreditsPage() {
  const navigate = useNavigate()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const urlParams = new URLSearchParams(searchStr)
  const urlAccountId = urlParams.get('accountId') ?? ''
  const urlAction = urlParams.get('action') ?? ''

  const [page, setPage] = useState(1)
  const [accountId, setAccountId] = useState(urlAccountId)
  const [action, setAction] = useState(urlAction)

  useEffect(() => {
    setAccountId(urlAccountId)
    setAction(urlAction)
    setPage(1)
  }, [urlAccountId, urlAction])

  const ledgerQuery = useQuery({
    queryKey: ['admin-credit-ledger', page, accountId, action],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: LedgerItem[]; total: number }>('/api/admin/credits/ledger', {
        query: { page, pageSize: 25, accountId: accountId || undefined, action: action || undefined },
      }),
  })

  const columns: readonly DataTableColumn<LedgerItem>[] = [
    {
      id: 'user',
      header: zh ? '账户 / 归属用户' : 'Account / Owner',
      cell: row => (
        <UserCell
          userId={row.userId}
          subtitle={row.accountId}
          onOpen={uid => void navigate({ to: '/admin/users/$id', params: { id: uid } })}
        />
      ),
    },
    {
      id: 'action',
      header: zh ? '流水动作' : 'Action',
      cell: row => {
        const signed = typeof row.signedUnits === 'number' ? row.signedUnits : row.units
        return (
          <div className="space-y-0.5">
            <Badge variant={actionBadgeVariant(row.action, signed)}>{actionLabel(row.action, zh)}</Badge>
            <div className="font-mono text-[10px] text-muted-foreground">{row.action}</div>
          </div>
        )
      },
    },
    {
      id: 'units',
      header: zh ? '积分变动（带方向）' : 'Signed Delta',
      className: 'text-right font-mono font-medium tabular-nums',
      headerClassName: 'text-right',
      cell: row => {
        const signed = typeof row.signedUnits === 'number' ? row.signedUnits : row.units
        const isNeutral = row.action === 'hold' || row.action === 'release'
        const text = isNeutral ? String(row.units) : signed > 0 ? `+${signed.toLocaleString()}` : signed < 0 ? `−${Math.abs(signed).toLocaleString()}` : '0'
        const tone = isNeutral || signed === 0
          ? 'text-muted-foreground'
          : signed > 0
            ? 'text-success-ink'
            : 'text-destructive-ink'
        return (
          <div className="space-y-0.5">
            <div className={tone}>{text}</div>
            {row.adjustReason ? (
              <div className="max-w-64 truncate font-sans text-[11px] font-normal text-muted-foreground" title={row.adjustReason}>
                {row.adjustReason}
                {typeof row.balanceBefore === 'number' && typeof row.balanceAfter === 'number'
                  ? ` · ${row.balanceBefore} → ${row.balanceAfter}`
                  : ''}
              </div>
            ) : null}
          </div>
        )
      },
    },
    {
      id: 'source',
      header: zh ? '批次来源' : 'Batch Source',
      cell: row => (
        <span className="text-xs text-muted-foreground">
          {row.sku} · <span className="font-mono text-[11px]">{row.provider}</span>
        </span>
      ),
    },
    {
      id: 'created',
      header: zh ? '发生时间' : 'Timestamp',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.created, locale),
    },
  ]

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
          {zh ? '积分流水账本' : 'Credits Ledger'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {zh
            ? '不可篡改的批次级发放、冻结、扣减、释放与退款回收流水；冻结/解冻为中性预占动作，不计入收支。'
            : 'Immutable batch-level ledger. Holds and releases are neutral reservations, not income or expense.'}
        </p>
      </div>

      <DataTable
        columns={columns}
        rows={ledgerQuery.data?.items ?? []}
        getRowId={r => String(r.id)}
        total={ledgerQuery.data?.total ?? 0}
        page={page}
        pageSize={25}
        onPageChange={setPage}
        searchValue={accountId}
        onSearchChange={next => {
          setAccountId(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '按精确账户 ID 筛选…' : 'Filter by exact account ID…'}
        isLoading={ledgerQuery.isLoading}
        isFetching={ledgerQuery.isFetching}
        toolbarExtra={
          <NativeSelect
            aria-label={zh ? '筛选流水动作' : 'Filter ledger action'}
            value={action}
            onChange={e => {
              setAction(e.target.value)
              setPage(1)
            }}
            size="sm"
            wrapperClassName="w-40"
          >
            <option value="">{zh ? '全部动作' : 'All Actions'}</option>
            <option value="grant">{zh ? '发放 (grant)' : 'Grant'}</option>
            <option value="hold">{zh ? '冻结 (hold)' : 'Hold'}</option>
            <option value="spend">{zh ? '扣减 (spend)' : 'Spend'}</option>
            <option value="release">{zh ? '释放 (release)' : 'Release'}</option>
            <option value="reclaim">{zh ? '回收 (reclaim)' : 'Reclaim'}</option>
            <option value="admin_adjust">{zh ? '人工调整 (admin_adjust)' : 'Admin Adjust'}</option>
          </NativeSelect>
        }
      />
    </div>
  )
}
