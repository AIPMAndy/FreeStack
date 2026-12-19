import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Check, Copy, Download, Plus, RotateCcw, Ban, CheckCircle2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatEpoch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { translateStatus } from '../../admin/ui/labels'
import { ConfirmDialog } from '../../components/patterns/ConfirmDialog'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { UserCell } from '../../components/patterns/UserCell'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { NativeSelect } from '../../components/ui/native-select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'

export const Route = createFileRoute('/admin/redeem')({
  validateSearch: (search: Record<string, unknown>): {
    tab?: 'batches' | 'codes' | 'records'
    search?: string
    batchNo?: string
    status?: string
  } => ({
    tab:
      search.tab === 'batches' || search.tab === 'codes' || search.tab === 'records'
        ? search.tab
        : undefined,
    search: typeof search.search === 'string' && search.search ? search.search : undefined,
    batchNo: typeof search.batchNo === 'string' && search.batchNo ? search.batchNo : undefined,
    status: typeof search.status === 'string' && search.status ? search.status : undefined,
  }),
  component: AdminRedeemPage,
})

interface RedeemBatchRow {
  batchNo: string
  name: string
  description: string
  kind: 'credits' | 'subscription'
  credits: number
  creditExpireDays: number | null
  planSku: string | null
  durationDays: number | null
  totalCodes: number
  availableCodes: number
  redeemedCodes: number
  disabledCodes: number
  revokedCodes: number
  prefix: string
  codeExpiresAt: number | null
  status: 'active' | 'disabled'
  createdBy: string
  createdAt: number
}

interface RedeemCodeRow {
  code: string
  batchNo: string
  batchName: string
  kind: 'credits' | 'subscription'
  credits: number
  planSku: string | null
  durationDays: number | null
  status: 'available' | 'redeemed' | 'disabled' | 'revoked'
  redeemedByUserId: string | null
  redeemedAccountId: string | null
  redeemedAt: number | null
  createdAt: number
}

interface RedeemRecordRow {
  id: string
  batchNo: string
  batchName: string
  code: string
  userId: string
  accountId: string
  accountKind: 'personal' | 'team'
  kind: 'credits' | 'subscription'
  creditsGranted: number
  planSku: string | null
  periodStarts: number | null
  periodExpires: number | null
  status: 'applied' | 'revoked'
  createdAt: number
  revokedAt: number | null
  revokeReason: string | null
  reclaimedCredits: number
}

function codeStatusBadge(status: RedeemCodeRow['status']) {
  if (status === 'available') return 'success' as const
  if (status === 'redeemed') return 'info' as const
  if (status === 'revoked') return 'destructive' as const
  return 'secondary' as const
}

function AdminRedeemPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { session } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'

  const canWrite = hasAdminCapability(session, 'admin.redeem.write')
  const canExport = hasAdminCapability(session, 'admin.redeem.export')
  const canRevoke = hasAdminCapability(session, 'admin.redeem.revoke')

  const urlSearch = Route.useSearch()
  const tab: 'batches' | 'codes' | 'records' = urlSearch.tab ?? 'batches'
  const selectedBatchNo = urlSearch.batchNo ?? ''
  const codeStatusFilter = tab === 'codes' ? (urlSearch.status ?? '') : ''
  const recordStatusFilter = tab === 'records' ? (urlSearch.status ?? '') : ''
  const searchTerm = urlSearch.search ?? ''

  const [localSearch, setLocalSearch] = useState(searchTerm)
  const [batchPage, setBatchPage] = useState(1)
  const [codePage, setCodePage] = useState(1)
  const [recordPage, setRecordPage] = useState(1)

  useEffect(() => {
    setLocalSearch(searchTerm)
  }, [searchTerm])

  useEffect(() => {
    if (localSearch === searchTerm) return
    const timer = window.setTimeout(() => {
      setBatchPage(1)
      setCodePage(1)
      setRecordPage(1)
      void navigate({
        to: '/admin/redeem',
        search: {
          tab: urlSearch.tab,
          batchNo: urlSearch.batchNo,
          status: urlSearch.status,
          search: localSearch.trim() || undefined,
        },
        replace: true,
        resetScroll: false,
      })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [localSearch, navigate, searchTerm, urlSearch.batchNo, urlSearch.status, urlSearch.tab])

  function updateSearchParams(patch: {
    tab?: 'batches' | 'codes' | 'records'
    batchNo?: string | undefined
    status?: string | undefined
  }) {
    const nextTab = Object.hasOwn(patch, 'tab') ? patch.tab : urlSearch.tab
    const nextBatchNo = Object.hasOwn(patch, 'batchNo') ? patch.batchNo : urlSearch.batchNo
    const nextStatus = Object.hasOwn(patch, 'status') ? patch.status : urlSearch.status
    void navigate({
      to: '/admin/redeem',
      search: {
        tab: nextTab,
        batchNo: nextBatchNo,
        status: nextStatus,
        search: urlSearch.search,
      },
      replace: true,
      resetScroll: false,
    })
  }

  // Create batch dialog state
  const [createOpen, setCreateOpen] = useState(false)
  const [batchName, setBatchName] = useState('')
  const [batchKind, setBatchKind] = useState<'credits' | 'subscription'>('credits')
  const [creditsAmount, setCreditsAmount] = useState('100')
  const [creditExpireDays, setCreditExpireDays] = useState('')
  const [planSku, setPlanSku] = useState('')
  const [durationDays, setDurationDays] = useState('30')
  const [totalCodes, setTotalCodes] = useState('10')
  const [prefix, setPrefix] = useState('GIFT')
  const [createdResult, setCreatedResult] = useState<{ batchNo: string; codes: string[] } | null>(null)
  const [copiedCode, setCopiedCode] = useState<string | null>(null)

  // Revoke record confirmation dialog
  const [revokeTarget, setRevokeTarget] = useState<RedeemRecordRow | null>(null)

  const batchesQuery = useQuery({
    queryKey: ['admin-redeem-batches', batchPage, searchTerm],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: RedeemBatchRow[]; total: number }>('/api/admin/redeem/batches', {
        query: { page: batchPage, pageSize: 20, search: searchTerm || undefined },
      }),
  })

  const codesQuery = useQuery({
    queryKey: ['admin-redeem-codes', codePage, selectedBatchNo, codeStatusFilter, searchTerm],
    enabled: tab === 'codes',
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: RedeemCodeRow[]; total: number }>('/api/admin/redeem/codes', {
        query: {
          page: codePage,
          pageSize: 30,
          batchNo: selectedBatchNo || undefined,
          status: codeStatusFilter || undefined,
          search: searchTerm || undefined,
        },
      }),
  })

  const recordsQuery = useQuery({
    queryKey: ['admin-redeem-records', recordPage, selectedBatchNo, recordStatusFilter, searchTerm],
    enabled: tab === 'records',
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: RedeemRecordRow[]; total: number }>('/api/admin/redeem/records', {
        query: {
          page: recordPage,
          pageSize: 30,
          batchNo: selectedBatchNo || undefined,
          status: recordStatusFilter || undefined,
          search: searchTerm || undefined,
        },
      }),
  })

  const createBatchMut = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        name: batchName.trim(),
        kind: batchKind,
        totalCodes: Number(totalCodes),
        prefix: prefix.trim().toUpperCase() || undefined,
      }
      if (batchKind === 'credits') {
        payload.credits = Number(creditsAmount)
        if (creditExpireDays.trim()) payload.creditExpireDays = Number(creditExpireDays)
      } else {
        payload.planSku = planSku.trim()
        if (durationDays.trim()) payload.durationDays = Number(durationDays)
      }
      return adminFetch<{ batch: RedeemBatchRow; codes: string[] }>('/api/admin/redeem/batches', {
        method: 'POST',
        body: payload,
      })
    },
    onSuccess: data => {
      setCreatedResult({ batchNo: data.batch.batchNo, codes: data.codes })
      toast.success(
        zh ? `已生成批次 ${data.batch.batchNo}（共 ${data.codes.length} 枚）` : `Created batch ${data.batch.batchNo} (${data.codes.length} codes)`,
      )
      void qc.invalidateQueries({ queryKey: ['admin-redeem-batches'] })
      void qc.invalidateQueries({ queryKey: ['admin-redeem-codes'] })
    },
    onError: error => {
      toast.error(error instanceof Error ? error.message : zh ? '生成批次失败' : 'Failed to create batch')
    },
  })

  const toggleCodeMut = useMutation({
    mutationFn: ({ code, enabled }: { code: string; enabled: boolean }) =>
      adminFetch<{ ok: true }>(`/api/admin/redeem/codes/${encodeURIComponent(code)}/toggle`, {
        method: 'POST',
        body: { enabled },
      }),
    onSuccess: () => {
      toast.success(zh ? '兑换码状态已更新' : 'Redeem code status updated')
      void qc.invalidateQueries({ queryKey: ['admin-redeem-codes'] })
      void qc.invalidateQueries({ queryKey: ['admin-redeem-batches'] })
    },
    onError: error => toast.error(error instanceof Error ? error.message : 'Update failed'),
  })

  const revokeRecordMut = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      adminFetch<{ ok: true; reclaimedCredits: number; revokedWindows: number; stoppedOnInUseWindow: boolean }>(
        `/api/admin/redeem/records/${encodeURIComponent(id)}/revoke`,
        { method: 'POST', body: { reason } },
      ),
    onSuccess: data => {
      toast.success(
        zh
          ? `已撤销核销：回收 ${data.reclaimedCredits} 积分${data.revokedWindows > 0 ? `（已收敛 ${data.revokedWindows} 个订阅窗口）` : ''}`
          : `Revoked redemption: reclaimed ${data.reclaimedCredits} credits${data.revokedWindows > 0 ? ` (${data.revokedWindows} window(s) converged)` : ''}`,
      )
      void qc.invalidateQueries({ queryKey: ['admin-redeem-records'] })
      void qc.invalidateQueries({ queryKey: ['admin-redeem-codes'] })
      void qc.invalidateQueries({ queryKey: ['admin-redeem-batches'] })
    },
    onError: error => toast.error(error instanceof Error ? error.message : 'Revoke failed'),
  })

  async function handleExportCsv(batchNo?: string, statusOverride?: string) {
    try {
      const effectiveStatus = statusOverride ?? (tab === 'codes' ? codeStatusFilter : '')
      const data = await adminFetch<{ filename: string; csv: string; count: number }>('/api/admin/redeem/codes/export', {
        method: 'POST',
        body: {
          ...(batchNo ? { batchNo } : {}),
          ...(effectiveStatus ? { status: effectiveStatus } : {}),
        },
      })
      const blob = new Blob([data.csv], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = data.filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      toast.success(zh ? `已导出 ${data.count} 条兑换码 CSV` : `Exported ${data.count} codes to CSV`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Export failed')
    }
  }

  function copyText(text: string) {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedCode(text)
      setTimeout(() => setCopiedCode(current => (current === text ? null : current)), 1600)
    })
  }

  const batchColumns: readonly DataTableColumn<RedeemBatchRow>[] = [
    {
      id: 'batch',
      header: zh ? '批次与名称' : 'Batch',
      cell: row => (
        <div>
          <div className="font-medium text-foreground">{row.name}</div>
          <div className="font-mono text-xs text-muted-foreground">{row.batchNo}</div>
        </div>
      ),
    },
    {
      id: 'kind',
      header: zh ? '权益类型' : 'Reward',
      cell: row => (
        <div className="flex items-center gap-2">
          <Badge variant={row.kind === 'subscription' ? 'info' : 'secondary'}>
            {row.kind === 'subscription' ? (zh ? '套餐订阅' : 'Plan') : (zh ? '积分包' : 'Credits')}
          </Badge>
          <span className="text-xs text-foreground tabular-nums">
            {row.kind === 'subscription'
              ? `${row.planSku} · ${row.durationDays}d`
              : `${row.credits.toLocaleString()} ${zh ? '积分' : 'credits'}`}
          </span>
        </div>
      ),
    },
    {
      id: 'progress',
      header: zh ? '核销进度' : 'Redemption',
      className: 'tabular-nums text-xs',
      cell: row => (
        <span>
          <strong>{row.redeemedCodes}</strong> / {row.totalCodes}{' '}
          <span className="text-muted-foreground">
            ({zh ? '可用' : 'avail'} {row.availableCodes})
          </span>
        </span>
      ),
    },
    {
      id: 'created',
      header: zh ? '创建时间' : 'Created',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.createdAt, locale),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setCodePage(1)
              updateSearchParams({ tab: 'codes', batchNo: row.batchNo, status: undefined })
            }}
          >
            {zh ? '查看码' : 'Codes'}
          </Button>
          {canWrite ? (
            <Button size="sm" variant="outline" onClick={() => void handleExportCsv(row.batchNo, '')}>
              <Download className="mr-1.5 size-3.5" aria-hidden="true" />
              CSV
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const codeColumns: readonly DataTableColumn<RedeemCodeRow>[] = [
    {
      id: 'code',
      header: zh ? '兑换码' : 'Code',
      cell: row => (
        <div className="flex items-center gap-1.5">
          <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">{row.code}</code>
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={zh ? '复制兑换码' : 'Copy code'}
            onClick={() => copyText(row.code)}
          >
            {copiedCode === row.code ? <Check className="size-3 text-success-ink" /> : <Copy className="size-3" aria-hidden="true" />}
          </Button>
        </div>
      ),
    },
    {
      id: 'batch',
      header: zh ? '批次' : 'Batch',
      cell: row => (
        <div>
          <div className="text-xs font-medium text-foreground">{row.batchName}</div>
          <div className="font-mono text-[11px] text-muted-foreground">{row.batchNo}</div>
        </div>
      ),
    },
    {
      id: 'status',
      header: zh ? '状态' : 'Status',
      cell: row => <Badge variant={codeStatusBadge(row.status)}>{translateStatus(row.status, locale)}</Badge>,
    },
    {
      id: 'redeemed',
      header: zh ? '核销信息' : 'Redeemed',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => (row.redeemedAt ? formatEpoch(row.redeemedAt, locale) : '—'),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row => {
        if (!canWrite || (row.status !== 'available' && row.status !== 'disabled')) return null
        const enable = row.status === 'disabled'
        return (
          <Button
            size="sm"
            variant="ghost"
            disabled={toggleCodeMut.isPending}
            onClick={() => toggleCodeMut.mutate({ code: row.code, enabled: enable })}
          >
            {enable ? <CheckCircle2 className="mr-1.5 size-3.5" aria-hidden="true" /> : <Ban className="mr-1.5 size-3.5" aria-hidden="true" />}
            {enable ? (zh ? '启用' : 'Enable') : zh ? '停用' : 'Disable'}
          </Button>
        )
      },
    },
  ]

  const recordColumns: readonly DataTableColumn<RedeemRecordRow>[] = [
    {
      id: 'user',
      header: zh ? '核销账户' : 'Account',
      cell: row => (
        <UserCell
          userId={row.userId}
          subtitle={`${row.accountKind === 'personal' ? (zh ? '个人' : 'Personal') : (zh ? '团队' : 'Team')} · ${row.accountId}`}
          onOpen={uid => void navigate({ to: '/admin/users/$id', params: { id: uid } })}
        />
      ),
    },
    {
      id: 'code',
      header: zh ? '码与批次' : 'Code & Batch',
      cell: row => (
        <div>
          <code className="font-mono text-xs text-foreground">{row.code}</code>
          <div className="text-[11px] text-muted-foreground">{row.batchName}</div>
        </div>
      ),
    },
    {
      id: 'grant',
      header: zh ? '发放权益' : 'Granted',
      className: 'text-xs tabular-nums',
      cell: row =>
        row.kind === 'subscription'
          ? `${row.planSku} (${row.creditsGranted} cr)`
          : `+${row.creditsGranted.toLocaleString()} ${zh ? '积分' : 'credits'}`,
    },
    {
      id: 'status',
      header: zh ? '状态' : 'Status',
      cell: row => (
        <div className="flex flex-col gap-0.5">
          <Badge variant={row.status === 'applied' ? 'success' : 'destructive'}>{translateStatus(row.status, locale)}</Badge>
          {row.status === 'revoked' && (
            <span className="text-[11px] text-muted-foreground">
              {zh ? `已回收 ${row.reclaimedCredits}` : `Reclaimed ${row.reclaimedCredits}`}
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'created',
      header: zh ? '核销时间' : 'Redeemed At',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.createdAt, locale),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row =>
        canRevoke && row.status === 'applied' ? (
          <Button size="sm" variant="destructive" onClick={() => setRevokeTarget(row)}>
            <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
            {zh ? '撤销' : 'Revoke'}
          </Button>
        ) : null,
    },
  ]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {zh ? '兑换码管理' : 'Redeem Codes'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {zh
              ? '批量生成积分码与套餐订阅码，含直链 CSV 导出、按批次防重复领及精确撤销回收。前台核销由 COMMERCE_REDEEM_ENABLED 开关控制。'
              : 'Generate credit or subscription redeem code batches with direct-link CSV export, per-batch deduplication, and exact unused-credit revocation.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canExport ? (
            <Button variant="outline" onClick={() => void handleExportCsv(selectedBatchNo || undefined)}>
              <Download className="mr-1.5 size-4" />
              {zh ? '导出 CSV' : 'Export CSV'}
            </Button>
          ) : null}
          {canWrite ? (
            <Button
              onClick={() => {
                setCreatedResult(null)
                setCreateOpen(true)
              }}
            >
              <Plus className="mr-1.5 size-4" />
              {zh ? '新建批次' : 'New Batch'}
            </Button>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base">{zh ? '批次、兑换码与核销账本' : 'Batches, Codes & Redemptions'}</CardTitle>
              <CardDescription>
                {selectedBatchNo
                  ? zh
                    ? `当前已按批次 ${selectedBatchNo} 筛选`
                    : `Filtered to batch ${selectedBatchNo}`
                  : zh
                    ? '支持个人账户与团队账户核销，同批次每账户限领 1 次。'
                    : 'Works across personal and team accounts; capped at 1 redemption per batch per account.'}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={localSearch}
                onChange={event => setLocalSearch(event.target.value)}
                placeholder={zh ? '搜索批次号、兑换码或账户…' : 'Search batch, code, or account…'}
                className="w-56"
              />
              {selectedBatchNo && (
                <Button size="sm" variant="ghost" onClick={() => updateSearchParams({ batchNo: undefined })}>
                  {zh ? '清除批次筛选' : 'Clear batch'}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Tabs
            value={tab}
            onValueChange={v =>
              updateSearchParams({ tab: v as 'batches' | 'codes' | 'records', status: undefined })
            }
          >
            <TabsList className="mb-4">
              <TabsTrigger value="batches">{zh ? '批次总览' : 'Batches'}</TabsTrigger>
              <TabsTrigger value="codes">{zh ? '兑换码明细' : 'Codes'}</TabsTrigger>
              <TabsTrigger value="records">{zh ? '核销记录' : 'Redemptions'}</TabsTrigger>
            </TabsList>

            <TabsContent value="batches">
              <DataTable
                columns={batchColumns}
                rows={batchesQuery.data?.items ?? []}
                isLoading={batchesQuery.isLoading}
                error={batchesQuery.error}
                onRetry={() => void batchesQuery.refetch()}
                getRowId={row => row.batchNo}
                page={batchPage}
                pageSize={20}
                total={batchesQuery.data?.total ?? 0}
                onPageChange={setBatchPage}
                framed={false}
                emptyTitle={zh ? '暂无兑换码批次' : 'No redeem batches yet'}
                emptyDescription={zh ? '点击右上角「新建批次」生成第一批兑换码。' : 'Create your first batch to distribute promotional credits or plans.'}
              />
            </TabsContent>

            <TabsContent value="codes" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  aria-label={zh ? '筛选状态' : 'Filter status'}
                  value={codeStatusFilter}
                  onChange={event => {
                    setCodePage(1)
                    updateSearchParams({ status: event.target.value || undefined })
                  }}
                  className="w-40"
                >
                  <option value="">{zh ? '全部状态' : 'All statuses'}</option>
                  <option value="available">{zh ? '可用' : 'Available'}</option>
                  <option value="redeemed">{zh ? '已核销' : 'Redeemed'}</option>
                  <option value="disabled">{zh ? '已停用' : 'Disabled'}</option>
                  <option value="revoked">{zh ? '已撤销' : 'Revoked'}</option>
                </NativeSelect>
              </div>
              <DataTable
                columns={codeColumns}
                rows={codesQuery.data?.items ?? []}
                isLoading={codesQuery.isLoading}
                error={codesQuery.error}
                onRetry={() => void codesQuery.refetch()}
                getRowId={row => row.code}
                page={codePage}
                pageSize={30}
                total={codesQuery.data?.total ?? 0}
                onPageChange={setCodePage}
                framed={false}
                emptyTitle={zh ? '没有匹配的兑换码' : 'No matching codes'}
              />
            </TabsContent>

            <TabsContent value="records" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  aria-label={zh ? '筛选核销状态' : 'Filter redemption status'}
                  value={recordStatusFilter}
                  onChange={event => {
                    setRecordPage(1)
                    updateSearchParams({ status: event.target.value || undefined })
                  }}
                  className="w-40"
                >
                  <option value="">{zh ? '全部记录' : 'All records'}</option>
                  <option value="applied">{zh ? '已生效' : 'Applied'}</option>
                  <option value="revoked">{zh ? '已撤销' : 'Revoked'}</option>
                </NativeSelect>
              </div>
              <DataTable
                columns={recordColumns}
                rows={recordsQuery.data?.items ?? []}
                isLoading={recordsQuery.isLoading}
                error={recordsQuery.error}
                onRetry={() => void recordsQuery.refetch()}
                getRowId={row => row.id}
                page={recordPage}
                pageSize={30}
                total={recordsQuery.data?.total ?? 0}
                onPageChange={setRecordPage}
                framed={false}
                emptyTitle={zh ? '暂无核销记录' : 'No redemptions yet'}
              />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={open => { if (!open && createBatchMut.isPending) return; setCreateOpen(open) }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{zh ? '新建兑换码批次' : 'Create Redeem Batch'}</DialogTitle>
            <DialogDescription>
              {zh
                ? '单次最多生成 1000 枚防歧义兑换码，自动按 D1 安全分片写入。'
                : 'Generate up to 1,000 unambiguous redeem codes written safely in D1 parameter chunks.'}
            </DialogDescription>
          </DialogHeader>

          {createdResult ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <div className="mb-2 flex items-center justify-between text-xs font-medium">
                  <span>{createdResult.batchNo}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => copyText(createdResult.codes.join('\n'))}
                  >
                    <Copy className="mr-1.5 size-3.5" />
                    {zh ? '复制全部' : 'Copy all'}
                  </Button>
                </div>
                <pre className="max-h-56 overflow-auto rounded bg-background p-2.5 font-mono text-xs text-foreground">
                  {createdResult.codes.join('\n')}
                </pre>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => void handleExportCsv(createdResult.batchNo)}>
                  <Download className="mr-1.5 size-4" />
                  {zh ? '导出直链 CSV' : 'Export CSV'}
                </Button>
                <Button type="button" onClick={() => setCreateOpen(false)}>{zh ? '完成' : 'Done'}</Button>
              </DialogFooter>
            </div>
          ) : (
            <form
              className="space-y-4"
              onSubmit={event => {
                event.preventDefault()
                if (!batchName.trim() || (batchKind === 'subscription' && !planSku.trim()) || createBatchMut.isPending) return
                createBatchMut.mutate()
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <label className="block text-xs font-medium text-foreground" htmlFor="redeem-name">{zh ? '批次名称' : 'Batch name'}</label>
                  <Input
                    id="redeem-name"
                    value={batchName}
                    onChange={e => setBatchName(e.target.value)}
                    placeholder={zh ? '例如：2026 春季老客回馈' : 'e.g. Launch Partner Gift'}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-foreground" htmlFor="redeem-kind">{zh ? '兑换类型' : 'Reward type'}</label>
                  <NativeSelect
                    id="redeem-kind"
                    value={batchKind}
                    onChange={e => setBatchKind(e.target.value as 'credits' | 'subscription')}
                  >
                    <option value="credits">{zh ? '积分充值码' : 'Credits Pack'}</option>
                    <option value="subscription">{zh ? '套餐订阅码' : 'Subscription Plan'}</option>
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-foreground" htmlFor="redeem-qty">{zh ? '生成数量 (1-1000)' : 'Quantity (1-1000)'}</label>
                  <Input
                    id="redeem-qty"
                    type="number"
                    min={1}
                    max={1000}
                    value={totalCodes}
                    onChange={e => setTotalCodes(e.target.value)}
                  />
                </div>

                {batchKind === 'credits' ? (
                  <>
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-foreground" htmlFor="redeem-credits">{zh ? '单码积分数' : 'Credits per code'}</label>
                      <Input
                        id="redeem-credits"
                        type="number"
                        min={1}
                        value={creditsAmount}
                        onChange={e => setCreditsAmount(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-foreground" htmlFor="redeem-exp-days">{zh ? '积分有效天数（可选）' : 'Credit validity days (optional)'}</label>
                      <Input
                        id="redeem-exp-days"
                        type="number"
                        min={1}
                        max={3650}
                        placeholder={zh ? '留空为永久有效' : 'Empty = never expires'}
                        value={creditExpireDays}
                        onChange={e => setCreditExpireDays(e.target.value)}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-foreground" htmlFor="redeem-sku">{zh ? '订阅商品 SKU' : 'Subscription SKU'}</label>
                      <Input
                        id="redeem-sku"
                        value={planSku}
                        onChange={e => setPlanSku(e.target.value)}
                        placeholder="pro-monthly"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-foreground" htmlFor="redeem-days">{zh ? '顺延 / 生效天数' : 'Duration (days)'}</label>
                      <Input
                        id="redeem-days"
                        type="number"
                        min={1}
                        max={1825}
                        value={durationDays}
                        onChange={e => setDurationDays(e.target.value)}
                      />
                    </div>
                  </>
                )}

                <div className="space-y-1.5 sm:col-span-2">
                  <label className="block text-xs font-medium text-foreground" htmlFor="redeem-prefix">{zh ? '码前缀（可选，2-8位大写字母数字）' : 'Code prefix (optional, 2-8 chars)'}</label>
                  <Input
                    id="redeem-prefix"
                    maxLength={8}
                    value={prefix}
                    onChange={e => setPrefix(e.target.value.toUpperCase())}
                    placeholder="GIFT"
                  />
                </div>
              </div>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} disabled={createBatchMut.isPending}>
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button
                  type="submit"
                  disabled={!batchName.trim() || (batchKind === 'subscription' && !planSku.trim()) || createBatchMut.isPending}
                >
                  {createBatchMut.isPending ? (zh ? '生成中…' : 'Generating…') : zh ? '立即生成' : 'Generate Codes'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={open => {
          if (!open) setRevokeTarget(null)
        }}
        title={zh ? '撤销兑换记录' : 'Revoke Redemption Record'}
        description={
          revokeTarget
            ? zh
              ? `将精确回收兑换码 ${revokeTarget.code} 尚未消耗的积分与未用服务周期（已消费部分不倒扣负余额）。`
              : `Reclaims unused credits and unused subscription windows granted by code ${revokeTarget.code}. Already consumed usage is preserved.`
            : ''
        }
        confirmLabel={zh ? '确认撤销' : 'Revoke Redemption'}
        destructive
        requireReason
        reasonPlaceholder={zh ? '请填写撤销原因（写入不可篡改审计日志）…' : 'Reason for revocation (recorded in audit log)…'}
        busy={revokeRecordMut.isPending}
        onConfirm={async ({ reason }) => {
          if (!revokeTarget) return
          await revokeRecordMut.mutateAsync({ id: revokeTarget.id, reason })
        }}
      />
    </div>
  )
}
